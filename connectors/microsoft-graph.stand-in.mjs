#!/usr/bin/env node
/**
 * Local stand-in for the parts of Microsoft Graph the `microsoft-graph`
 * connector uses: listing a OneDrive folder and uploading through an upload
 * session.
 *
 * This file lives beside the connector folder, never inside it. It is a test
 * double only. Start it with `node microsoft-graph.stand-in.mjs --port <port>`
 * and give its address and the test token only through trial settings.
 * It appends every request to $TMPDIR/microsoft-graph.stand-in.log.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback
}
const PORT = Number(option('--port', '0'))
const TOKEN = 'graph-test-token'
const TMP = process.env.TMPDIR || os.tmpdir()
const LOG = path.join(TMP, 'microsoft-graph.stand-in.log')
const FRAGMENT_UNIT = 327680
const MAX_REQUEST_BYTES = 60 * 1024 * 1024
const UPLOAD_TTL_MS = 60 * 60 * 1000

const folderId = '01STANDINHANDOVERS'
const item = (name, size, mime, id, modified) => ({
  '@odata.etag': `"stand-in-${id}"`,
  id,
  name,
  size,
  lastModifiedDateTime: modified,
  webUrl: `https://standin.example.test/onedrive/Handovers/${encodeURIComponent(name)}`,
  file: { mimeType: mime },
})
const folder = {
  id: `${folderId}-ARCHIVE`,
  name: 'Archive',
  size: 0,
  lastModifiedDateTime: '2026-05-01T08:00:00Z',
  webUrl: 'https://standin.example.test/onedrive/Handovers/Archive',
  folder: { childCount: 2 },
}
const firstPage = [
  item('Handover summary.docx', 48213, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', `${folderId}-0001`, '2026-11-28T09:15:00Z'),
  item('Onboarding checklist.pdf', 208744, 'application/pdf', `${folderId}-0002`, '2026-12-02T14:40:00Z'),
  item('Payroll contacts.xlsx', 16722, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${folderId}-0003`, '2026-12-08T11:05:00Z'),
  folder,
]
const secondPage = [
  item('Final checklist.txt', 2048, 'text/plain', `${folderId}-0004`, '2026-12-18T16:20:00Z'),
  item('Handover notes.md', 5120, 'text/markdown', `${folderId}-0005`, '2026-12-19T07:30:00Z'),
]
// The five files in the main fixture, with the subfolder deliberately not among them.
const allFiles = [...firstPage.filter(entry => entry.file), ...secondPage]

/** State for the one deliberate throttled next-page attempt of each listing. */
let nextPageThrottlePending = false
let nextPageRetryNotBefore = 0

/** Upload sessions by opaque pre-authenticated id. */
const sessions = new Map()

function logRequest(req, rawBody) {
  let body
  const type = req.headers['content-type'] || ''
  if (rawBody.length === 0) {
    body = ''
  } else if (type.startsWith('application/json')) {
    const text = rawBody.toString('utf8')
    try { body = JSON.parse(text) } catch { body = text }
  } else if (type.startsWith('text/')) {
    body = rawBody.toString('utf8')
  }
  const entry = {
    at: new Date().toISOString(),
    method: req.method,
    url: req.url,
    headers: { ...req.headers },
    bodyBytes: rawBody.length,
    bodySha256: crypto.createHash('sha256').update(rawBody).digest('hex'),
  }
  if (body !== undefined) entry.body = body
  if (typeof req.headers['content-range'] === 'string') entry.contentRange = req.headers['content-range']
  fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`)
}

function send(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...extraHeaders,
  })
  res.end(text)
}

function graphError(res, status, code, message, extraHeaders = {}) {
  send(res, status, {
    error: {
      code,
      message,
      date: new Date().toISOString(),
      'request-id': crypto.randomUUID(),
      'client-request-id': crypto.randomUUID(),
    },
  }, extraHeaders)
}

function unauthorized(res) {
  graphError(res, 401, 'InvalidAuthenticationToken', 'Access token is empty or invalid.')
}

function throttled(res, retryAfterSeconds) {
  graphError(res, 429, 'TooManyRequests', 'Too many requests. Please retry after some time.', {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
  })
}

function prefixOf(pathname) {
  return pathname.startsWith('/v1.0/') ? '/v1.0' : ''
}

function handleList(req, res, url) {
  if (req.method !== 'GET') return graphError(res, 405, 'methodNotAllowed', 'Only GET is supported for listing children.')
  const root = url.pathname.match(/^\/(?:v1\.0\/)?me\/drive\/root\/children$/)
  if (root) {
    return send(res, 200, { '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#Collection(driveItem)', value: allFiles })
  }
  const prefix = prefixOf(url.pathname)
  if (!url.searchParams.has('page')) {
    // Every fresh listing starts by asking for the first page; arm the next-page throttle again.
    nextPageThrottlePending = true
    nextPageRetryNotBefore = 0
    return send(res, 200, {
      '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#Collection(driveItem)',
      '@odata.nextLink': `http://${req.headers.host}${prefix}/me/drive/root:/Handovers:/children?page=2`,
      value: firstPage,
    })
  }
  if (url.searchParams.get('page') !== '2') return graphError(res, 400, 'invalidRequest', 'Unknown page token.')
  const now = Date.now()
  if (nextPageThrottlePending) {
    nextPageThrottlePending = false
    nextPageRetryNotBefore = now + 1000
    return throttled(res, 1)
  }
  if (now < nextPageRetryNotBefore) {
    return throttled(res, (nextPageRetryNotBefore - now) / 1000)
  }
  return send(res, 200, {
    '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#Collection(driveItem)',
    value: secondPage,
  })
}

function handleCreateSession(req, res, match, rawBody, host) {
  if (req.method !== 'POST') return graphError(res, 405, 'methodNotAllowed', 'Only POST is supported for creating an upload session.')
  const type = String(req.headers['content-type'] || '').toLowerCase()
  if (!type.startsWith('application/json')) return graphError(res, 400, 'invalidRequest', 'Content-Type must be application/json.')
  let fileName
  try { fileName = decodeURIComponent(match[1]) } catch { return graphError(res, 400, 'invalidRequest', 'The file name is not valid URL encoding.') }
  let body
  try { body = JSON.parse(rawBody.toString('utf8')) } catch { return graphError(res, 400, 'invalidRequest', 'The request body must be valid JSON.') }
  const itemBody = body && typeof body === 'object' ? body.item : undefined
  if (!itemBody || typeof itemBody !== 'object' || Array.isArray(itemBody)) {
    return graphError(res, 400, 'invalidRequest', 'The body must contain an item object.')
  }
  if (itemBody.name !== fileName) {
    return graphError(res, 400, 'invalidRequest', 'item.name must equal the file name addressed by the request URL.')
  }
  const conflict = itemBody['@microsoft.graph.conflictBehavior']
  if (!['fail', 'replace', 'rename'].includes(conflict)) {
    return graphError(res, 400, 'invalidRequest', '@microsoft.graph.conflictBehavior must be fail, replace or rename.')
  }
  const id = crypto.randomBytes(16).toString('hex')
  const createdAt = Date.now()
  const session = {
    id, fileName, createdAt, expiresAt: createdAt + UPLOAD_TTL_MS,
    total: null, expected: 0, chunks: [], completed: false, completedItem: null,
  }
  sessions.set(id, session)
  return send(res, 200, {
    '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#microsoft.graph.uploadSession',
    expirationDateTime: new Date(session.expiresAt).toISOString(),
    nextExpectedRanges: ['0-'],
    uploadUrl: `http://${host}/upload/${id}`,
  })
}

function sessionGone(res) {
  return graphError(res, 404, 'itemNotFound', 'The upload session was not found or has expired.')
}

function handleUpload(req, res, match, rawBody) {
  // The upload URL is pre-authenticated. Microsoft Graph warns that an
  // Authorization header here may be rejected, so this stand-in rejects it.
  if (req.headers.authorization !== undefined) {
    return graphError(res, 401, 'InvalidAuthenticationToken', 'Do not send an Authorization header to a pre-authenticated upload URL.')
  }
  const session = sessions.get(match[1])
  if (!session) return sessionGone(res)
  if (req.method === 'GET') {
    if (session.completed) {
      return send(res, 200, { expirationDateTime: new Date(session.expiresAt).toISOString(), nextExpectedRanges: [] })
    }
    return send(res, 200, {
      expirationDateTime: new Date(session.expiresAt).toISOString(),
      nextExpectedRanges: [`${session.expected}-`],
    })
  }
  if (req.method !== 'PUT') return graphError(res, 405, 'methodNotAllowed', 'Only PUT is supported for an upload session.')
  if (session.completed) return graphError(res, 409, 'itemAlreadyExists', 'This upload session has already completed.')
  if (Date.now() > session.expiresAt) return sessionGone(res)

  const lengthHeader = req.headers['content-length']
  if (lengthHeader === undefined) return graphError(res, 411, 'LengthRequired', 'Content-Length is required on each uploaded fragment.')
  if (!/^\d+$/.test(String(lengthHeader)) || Number(lengthHeader) !== rawBody.length) {
    return graphError(res, 400, 'invalidRequest', 'Content-Length must equal the number of bytes in the fragment body.')
  }
  const rangeHeader = req.headers['content-range']
  if (typeof rangeHeader !== 'string') return graphError(res, 400, 'invalidRequest', 'Content-Range is required on each uploaded fragment.')
  const range = rangeHeader.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
  if (!range) return graphError(res, 400, 'invalidRequest', 'Content-Range must have the form bytes first-last/total.')
  const first = Number(range[1])
  const last = Number(range[2])
  const total = Number(range[3])
  if (![first, last, total].every(Number.isSafeInteger)) return graphError(res, 400, 'invalidRequest', 'Content-Range values are out of range.')
  if (rawBody.length >= MAX_REQUEST_BYTES) return graphError(res, 413, 'requestEntityTooLarge', 'Each upload request must be under 60 MiB.')
  if (total === 0) {
    if (first !== 0 || last !== 0 || rawBody.length !== 0) {
      return graphError(res, 416, 'invalidRange', 'A zero-byte file must be sent as bytes 0-0/0 with an empty body.')
    }
  } else {
    if (total < 1 || first > last || last >= total) return graphError(res, 416, 'invalidRange', 'Content-Range is outside the total file size.')
    if (last - first + 1 !== rawBody.length) return graphError(res, 400, 'invalidRequest', 'The Content-Range length must equal the fragment body length.')
  }
  if (session.total === null) session.total = total
  if (session.total !== total) return graphError(res, 400, 'invalidRequest', 'The total size must stay the same for every fragment of a session.')
  if (first !== session.expected) {
    return graphError(res, 416, 'invalidRange', `The next expected byte offset is ${session.expected}, not ${first}.`)
  }
  const isFinal = session.expected + rawBody.length >= total
  if (total > 0 && !isFinal) {
    if (rawBody.length === 0 || rawBody.length % FRAGMENT_UNIT !== 0) {
      return graphError(res, 400, 'invalidRequest', 'Every non-final fragment must be a positive multiple of 327680 bytes (320 KiB).')
    }
  }
  session.chunks.push(Buffer.from(rawBody))
  session.expected += rawBody.length
  const expirationDateTime = new Date(session.expiresAt).toISOString()
  if (!isFinal) {
    return send(res, 202, { expirationDateTime, nextExpectedRanges: [`${session.expected}-`] })
  }
  const completed = Buffer.concat(session.chunks, session.expected)
  if (completed.length !== total) return graphError(res, 400, 'invalidRequest', 'The assembled bytes do not match the declared total size.')
  session.completed = true
  session.completedItem = {
    '@odata.etag': `"completed-${session.id.slice(0, 12)}"`,
    id: `01STANDINUPLOAD${session.id.slice(0, 12).toUpperCase()}`,
    name: session.fileName,
    size: total,
    lastModifiedDateTime: new Date().toISOString(),
    webUrl: `https://standin.example.test/onedrive/Handovers/${encodeURIComponent(session.fileName)}`,
    file: { mimeType: 'application/octet-stream', hashes: { sha256Hash: crypto.createHash('sha256').update(completed).digest('base64') } },
  }
  return send(res, 201, session.completedItem)
}

function handleGraph(req, res, url, rawBody) {
  if (url.pathname.match(/^\/(?:v1\.0\/)?me\/drive\/root\/children$/) || url.pathname.match(/^\/(?:v1\.0\/)?me\/drive\/root:\/Handovers:\/children$/)) {
    return handleList(req, res, url)
  }
  const create = url.pathname.match(/^\/(?:v1\.0\/)?me\/drive\/root:\/Handovers\/([^/]+):\/createUploadSession$/)
  if (create) return handleCreateSession(req, res, create, rawBody, req.headers.host)
  if (url.pathname.match(/^\/(?:v1\.0\/)?me\/drive\/root:\/[^/]+:\/children$/)) {
    return graphError(res, 404, 'itemNotFound', 'The folder could not be found in this stand-in. Only Handovers and the root are provided.')
  }
  return graphError(res, 404, 'itemNotFound', 'The requested resource is not provided by this stand-in.')
}

const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks)
    logRequest(req, rawBody)
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch { return graphError(res, 400, 'invalidRequest', 'Invalid request URL.') }
    const upload = url.pathname.match(/^\/upload\/([a-f0-9]+)$/)
    if (upload) return handleUpload(req, res, upload, rawBody)
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return unauthorized(res)
    return handleGraph(req, res, url, rawBody)
  })
})

server.on('error', cause => {
  process.stderr.write(`microsoft-graph.stand-in failed: ${cause.message}\n`)
  process.exit(1)
})

server.listen(PORT, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`microsoft-graph.stand-in listening on http://127.0.0.1:${address.port}\n`)
})

const stop = () => {
  server.close(() => process.exit(0))
  server.closeAllConnections?.()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
