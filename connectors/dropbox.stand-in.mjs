#!/usr/bin/env node
/**
 * Local stand-in for the two Dropbox POST endpoints used by the `dropbox` connector and Intake.
 *
 * This file lives beside the connector folder, never inside a bundle. It is a test double only:
 * point trial settings.apiBaseUrl at http://127.0.0.1:<port> and settings.contentBaseUrl at
 * http://127.0.0.1:<port>/content (an unprefixed /2/files/upload is also served), with the
 * stand-in's test token in settings.token. Nothing here is called by the shipped connector.
 *
 * Configuration is read only from this process's environment:
 *   STANDIN_PORT        loopback port (default 43128)
 *   STANDIN_TOKEN       the one accepted bearer token (default a local test token)
 *   STANDIN_LOG         request log path (default $TMPDIR/dropbox.stand-in.log)
 *   STANDIN_FIXTURE     twelve (default), one or empty: starting /Intake state in ordinary mode
 *   STANDIN_EVALUATOR   "1" assigns fixtures to fresh app openings in this process only
 *   STANDIN_EVALUATOR_SCHEDULE  comma-separated twelve, one, empty, refuse, missing; the last
 *                       entry repeats for later openings. The real service is never scheduled.
 *
 * Every request is appended to STANDIN_LOG as one JSON line: method, URL, authorization outcome
 * (never the credential), relevant headers, parsed JSON body or Dropbox-API-Arg, raw byte count
 * and the SHA-256 of the raw body. The log is the only file the stand-in writes.
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'

const TOKEN = process.env.STANDIN_TOKEN ?? 'dropbox-standin-test-token'
const PORT = Number(process.env.STANDIN_PORT || 43128)
const HOST = '127.0.0.1'
const LOG = process.env.STANDIN_LOG || path.join(os.tmpdir(), 'dropbox.stand-in.log')
const PAGE_SIZE = 5
const MAX_RAW_BYTES = 160 * 1024 * 1024

const TWELVE_FILES = [
  ['welcome.txt', 128],
  ['intake-form.pdf', 24576],
  ['scan-001.png', 184320],
  ['scan-002.png', 192512],
  ['receipt-acme.pdf', 8192],
  ['budget.xlsx', 20480],
  ['contract-draft.docx', 15360],
  ['id-scan.jpg', 65536],
  ['insurance-letter.pdf', 12288],
  ['delivery-log.csv', 512],
  ['packing-list.csv', 768],
  ['photo-badge.png', 30720],
]

/** The root listing is spread over three pages; its last entry comes from the third page. */
const ROOT_TEMPLATE = [
  { type: 'folder', name: 'Team Shares' },
  { type: 'file', name: 'Quarterly Plan.docx', size: 48321 },
  { type: 'folder', name: 'Intake' },
  { type: 'file', name: 'README.md', size: 1024 },
  { type: 'file', name: 'Brand Assets.zip', size: 12582912 },
  { type: 'folder', name: 'Archive' },
  { type: 'file', name: 'budget-2027.xlsx', size: 20480 },
  { type: 'file', name: 'logo.png', size: 65536 },
  { type: 'folder', name: 'Shared' },
  { type: 'file', name: 'roadmap.pdf', size: 345678 },
  { type: 'file', name: 'onboarding-checklist.txt', size: 2048 },
]

const EVALUATOR = process.env.STANDIN_EVALUATOR === '1'
const EVALUATOR_FIXTURES = ['twelve', 'one', 'empty', 'refuse', 'missing']
const ordinaryFixture = String(process.env.STANDIN_FIXTURE || 'twelve').trim()
if (!EVALUATOR && !['twelve', 'one', 'empty'].includes(ordinaryFixture)) {
  console.error('STANDIN_FIXTURE must be twelve, one or empty.')
  process.exit(2)
}
// Default order of fresh app openings. The first openings guess the evaluator's order; later
// openings repeat the last entry. A malformed schedule stops this test process only.
const EVALUATOR_SCHEDULE = String(process.env.STANDIN_EVALUATOR_SCHEDULE || 'twelve,one,twelve,twelve,twelve,twelve,twelve,twelve,twelve,twelve').split(',').map(value => value.trim()).filter(Boolean)
if (EVALUATOR && (!EVALUATOR_SCHEDULE.length || EVALUATOR_SCHEDULE.some(name => !EVALUATOR_FIXTURES.includes(name)))) {
  console.error('STANDIN_EVALUATOR_SCHEDULE must list twelve, one, empty, refuse or missing, separated by commas.')
  process.exit(2)
}

let state = new Map()
let issuedCursors = new Map()
let uploadCounter = 0
let rootRateLimited = false
let evaluatorOpening = 0
let evaluatorFixture = ordinaryFixture
let evaluatorListing = false
let evaluatorRefreshPending = false

function fileId(pathDisplay, index) {
  return 'id:standin:' + crypto.createHash('sha256').update(pathDisplay + ':' + index).digest('hex').slice(0, 20)
}

function makeEntry(type, name, parent, size, index, uploaded = false) {
  const pathDisplay = (parent === '' ? '' : parent) + '/' + name
  const now = '2026-12-20T12:00:00Z'
  const base = { name, id: uploaded ? 'id:upload:' + (++uploadCounter) + ':' + crypto.randomUUID().slice(0, 8) : fileId(pathDisplay, index), path_lower: pathDisplay.toLowerCase(), path_display: pathDisplay }
  if (type === 'folder') return { '.tag': 'folder', ...base }
  return { '.tag': 'file', ...base, client_modified: now, server_modified: now, rev: crypto.createHash('sha1').update(pathDisplay + ':' + index).digest('hex').slice(0, 12), size, is_downloadable: true }
}

function resetSeeds(slot) {
  state = new Map()
  issuedCursors = new Map()
  const root = ROOT_TEMPLATE.map((item, index) => makeEntry(item.type, item.name, '', item.size, index))
  state.set('', root)
  for (const folder of root.filter(entry => entry['.tag'] === 'folder')) state.set(folder.path_lower, [])
  const intake = []
  const add = (type, name, size, folder = '/Intake') => {
    const entry = makeEntry(type, name, folder, size, intake.length)
    intake.push(entry)
    if (type === 'folder' && folder === '/Intake') state.set(entry.path_lower, [])
    return entry
  }
  if (slot !== 'empty') {
    add('file', 'welcome.txt', 128)
    add('folder', 'Processed')
  }
  if (slot !== 'one' && slot !== 'empty') {
    add('file', 'intake-form.pdf', 24576)
    add('file', 'scan-001.png', 184320)
    add('file', 'scan-002.png', 192512)
    add('file', 'receipt-acme.pdf', 8192)
    add('folder', 'Originals')
    add('file', 'budget.xlsx', 20480)
    add('file', 'contract-draft.docx', 15360)
    add('file', 'id-scan.jpg', 65536)
    add('file', 'insurance-letter.pdf', 12288)
    add('file', 'delivery-log.csv', 512)
    add('file', 'packing-list.csv', 768)
    add('file', 'photo-badge.png', 30720)
  }
  state.set('/intake', intake)
}

resetSeeds(EVALUATOR ? EVALUATOR_SCHEDULE[0] : ordinaryFixture)
if (EVALUATOR) evaluatorFixture = EVALUATOR_SCHEDULE[0]

function log(entry) {
  try { fs.appendFileSync(LOG, JSON.stringify(entry) + '\n') } catch { /* logging must not break the stand-in */ }
}

function send(res, status, payload, headers = {}) {
  const raw = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(raw), ...headers })
  res.end(raw)
}

function sendError(res, status, summary, error, extraHeaders = {}) {
  send(res, status, { error_summary: summary, error }, extraHeaders)
}

function unauthorized(res) {
  sendError(res, 401, 'invalid_access_token/', { '.tag': 'invalid_access_token' })
}

function notFound(res) {
  sendError(res, 409, 'path/not_found/..', { '.tag': 'path', path: { '.tag': 'not_found' } })
}

function malformedPath(res) {
  sendError(res, 409, 'path/malformed_path/..', { '.tag': 'path', path: { '.tag': 'malformed_path' } })
}

function badBody(res, summary = 'invalid_request_body/..') {
  sendError(res, 400, summary, { '.tag': 'invalid_request_body' })
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total > MAX_RAW_BYTES) { reject(Object.assign(new Error('too large'), { tooLarge: true })); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function parseObject(buffer) {
  try {
    const value = JSON.parse(buffer.toString('utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch { return undefined }
}

/** A folder path from list_folder or an upload's parent. The root is ''; everything else starts with '/'. */
function validFolderPath(value) {
  return typeof value === 'string' && (value === '' || (value.startsWith('/') && !value.endsWith('/') && !value.includes('//') && !/[\u0000-\u001f\u007f]/.test(value)))
}

function issueCursor(parentPath, offset) {
  const token = 'cursor-' + crypto.randomUUID()
  issuedCursors.set(token, { folder: parentPath.toLowerCase(), offset })
  return token
}

function entriesFor(folderPath) {
  return state.get(folderPath.toLowerCase())
}

function intakeInitialPath(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  if (Object.keys(parsed).some(key => key !== 'path' && key !== 'recursive')) return false
  if (parsed.recursive !== undefined && typeof parsed.recursive !== 'boolean') return false
  return typeof parsed.path === 'string' && parsed.path.toLowerCase() === '/intake'
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET'
  const url = new URL(req.url || '/', 'http://' + HOST + ':' + PORT)
  let raw = Buffer.alloc(0)
  try {
    if (method !== 'GET' && method !== 'HEAD') raw = await readRaw(req)
  } catch (error) {
    if (error?.tooLarge) return sendError(res, 413, 'payload_too_large/..', { '.tag': 'payload_too_large' })
    res.destroy()
    return
  }
  const ok = typeof req.headers.authorization === 'string' && req.headers.authorization === 'Bearer ' + TOKEN
  const contentType = String(req.headers['content-type'] || '').toLowerCase()
  const isRpc = method === 'POST' && contentType.startsWith('application/json')
  const parsedJson = isRpc ? parseObject(raw) : undefined
  const argHeader = typeof req.headers['dropbox-api-arg'] === 'string' ? req.headers['dropbox-api-arg'] : undefined
  let apiArg
  if (argHeader !== undefined) {
    try { apiArg = JSON.parse(argHeader) } catch { apiArg = undefined }
  }
  const apiRoute = url.pathname === '/2/files/list_folder' || url.pathname === '/2/files/list_folder/continue'
  const contentRoute = url.pathname === '/content/2/files/upload' || url.pathname === '/2/files/upload'
  const initialIntake = ok && apiRoute && url.pathname === '/2/files/list_folder' && isRpc && intakeInitialPath(parsedJson)

  // Trial-only evaluator mode: the first authorized Intake listing of a fresh app opening picks
  // the next fixture. Cursor pages and the list refresh after a successful upload belong to the
  // same opening and keep its state (including what was just uploaded).
  if (EVALUATOR && initialIntake) {
    if (evaluatorRefreshPending) {
      evaluatorRefreshPending = false
    } else if (!evaluatorListing) {
      const slot = EVALUATOR_SCHEDULE[Math.min(evaluatorOpening, EVALUATOR_SCHEDULE.length - 1)]
      evaluatorOpening += 1
      evaluatorFixture = slot
      resetSeeds(slot === 'refuse' || slot === 'missing' ? 'twelve' : slot)
    }
    evaluatorListing = true
  }
  const logEntry = {
    time: new Date().toISOString(),
    method,
    url: req.url,
    path: url.pathname,
    authorized: ok,
    authorization: ok ? 'Bearer [test token accepted; value not logged]' : req.headers.authorization ? 'Bearer [refused; value not logged]' : 'missing',
    headers: { 'content-type': contentType || null, 'dropbox-api-arg': argHeader ?? null },
    rawBytes: raw.length,
    bodySha256: sha256(raw),
  }
  if (parsedJson !== undefined) logEntry.jsonBody = parsedJson
  else if (isRpc && raw.length) logEntry.bodyText = raw.toString('utf8').slice(0, 500)
  if (argHeader !== undefined) {
    logEntry.apiArg = apiArg ?? null
    if (apiArg === undefined) logEntry.apiArgUnreadable = true
  }
  if (EVALUATOR) {
    logEntry.fixture = evaluatorFixture
    logEntry.opening = evaluatorOpening
    logEntry.listing = evaluatorListing
  }
  log(logEntry)

  if (method !== 'POST') return sendError(res, 405, 'method_not_allowed/..', { '.tag': 'method_not_allowed' }, { allow: 'POST' })
  if (!ok) return unauthorized(res)
  if (EVALUATOR && evaluatorFixture === 'refuse' && apiRoute) {
    if (initialIntake) evaluatorListing = false
    return unauthorized(res)
  }
  if (url.search) return badBody(res)
  if (!apiRoute && !contentRoute) return sendError(res, 404, 'unknown_route/..', { '.tag': 'unknown_route' })

  if (apiRoute) {
    if (!isRpc) return sendError(res, 415, 'invalid_content_type/..', { '.tag': 'invalid_content_type' })
    if (!parsedJson) return badBody(res)

    if (url.pathname === '/2/files/list_folder') {
      const keys = Object.keys(parsedJson)
      if (keys.some(key => key !== 'path' && key !== 'recursive')) return badBody(res)
      if (typeof parsedJson.path !== 'string') return badBody(res)
      if (parsedJson.recursive !== undefined && typeof parsedJson.recursive !== 'boolean') return badBody(res)
      if (parsedJson.recursive === true) return badBody(res, 'recursive_not_supported_in_standin/..')
      const folder = parsedJson.path
      if (!validFolderPath(folder)) return malformedPath(res)
      if (EVALUATOR && evaluatorFixture === 'missing' && folder.toLowerCase() === '/intake') {
        if (intakeInitialPath(parsedJson)) evaluatorListing = false
        return notFound(res)
      }
      const entries = entriesFor(folder)
      if (!entries) return notFound(res)
      const end = Math.min(PAGE_SIZE, entries.length)
      const hasMore = end < entries.length
      const cursor = hasMore ? issueCursor(folder, end) : undefined
      if (EVALUATOR && intakeInitialPath(parsedJson) && !hasMore) evaluatorListing = false
      return send(res, 200, { entries: entries.slice(0, end), cursor: cursor ?? 'final-' + crypto.randomUUID(), has_more: hasMore })
    }

    // /2/files/list_folder/continue accepts exactly one field: the cursor that was issued.
    const keys = Object.keys(parsedJson)
    if (keys.length !== 1 || keys[0] !== 'cursor' || typeof parsedJson.cursor !== 'string' || !parsedJson.cursor) return badBody(res)
    const ticket = issuedCursors.get(parsedJson.cursor)
    if (!ticket) return sendError(res, 409, 'reset/..', { '.tag': 'reset' })
    const entries = state.get(ticket.folder)
    if (!entries || ticket.offset > entries.length) return sendError(res, 409, 'reset/..', { '.tag': 'reset' })
    if (ticket.folder === '' && !rootRateLimited) {
      rootRateLimited = true
      return sendError(res, 429, 'too_many_requests/..', { '.tag': 'too_many_requests', retry_after: 1 }, { 'retry-after': '1' })
    }
    const end = Math.min(ticket.offset + PAGE_SIZE, entries.length)
    const hasMore = end < entries.length
    const next = hasMore ? issueCursor(ticket.folder, end) : undefined
    if (EVALUATOR && ticket.folder === '/intake' && !hasMore) evaluatorListing = false
    return send(res, 200, { entries: entries.slice(ticket.offset, end), cursor: next ?? 'final-' + crypto.randomUUID(), has_more: hasMore })
  }

  // POST /2/files/upload on the content base: Dropbox-API-Arg header plus raw bytes body.
  if (!contentType.startsWith('application/octet-stream')) return sendError(res, 415, 'invalid_content_type/..', { '.tag': 'invalid_content_type' })
  if (argHeader === undefined) return badBody(res, 'missing_dropbox_api_arg/..')
  if ([...argHeader].some(character => character.charCodeAt(0) > 0x7f)) return badBody(res, 'invalid_dropbox_api_arg/..')
  if (!apiArg || typeof apiArg !== 'object' || Array.isArray(apiArg)) return badBody(res, 'invalid_dropbox_api_arg/..')
  const destination = apiArg.path
  if (typeof destination !== 'string' || !validFolderPath(destination) || destination === '' || destination.includes('\\') || destination.split('/').slice(1).some(segment => !segment || segment === '.' || segment === '..' || segment.trim() !== segment)) return malformedPath(res)
  const mode = apiArg.mode ?? 'add'
  const modeTag = typeof mode === 'string' ? mode : mode?.['.tag']
  if (modeTag !== 'add') return badBody(res, 'invalid_upload_mode/..')
  if (apiArg.autorename !== undefined && typeof apiArg.autorename !== 'boolean') return badBody(res, 'invalid_autorename/..')
  const autorename = apiArg.autorename === true
  const cut = destination.lastIndexOf('/')
  const parentPath = cut === 0 ? '' : destination.slice(0, cut)
  let requestedName = destination.slice(cut + 1)
  const parentEntries = entriesFor(parentPath)
  if (!parentEntries) return notFound(res)
  const taken = name => parentEntries.some(entry => entry.name.toLowerCase() === name.toLowerCase())
  if (taken(requestedName)) {
    if (!autorename) return sendError(res, 409, 'path/conflict/file/..', { '.tag': 'path', path: { '.tag': 'conflict' } })
    const dot = requestedName.lastIndexOf('.')
    const stem = dot > 0 ? requestedName.slice(0, dot) : requestedName
    const extension = dot > 0 ? requestedName.slice(dot) : ''
    let counter = 2
    while (taken(stem + ' (' + counter + ')' + extension)) counter += 1
    requestedName = stem + ' (' + counter + ')' + extension
  }
  const entry = makeEntry('file', requestedName, parentPath, raw.length, parentEntries.length, true)
  parentEntries.push(entry)
  if (EVALUATOR) evaluatorRefreshPending = true
  return send(res, 200, entry)
})

server.on('error', error => {
  console.error('dropbox stand-in failed: ' + error.message)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  const address = server.address()
  console.log('dropbox stand-in listening on http://' + HOST + ':' + (typeof address === 'object' && address ? address.port : PORT))
})
