// A local Airtable Web API stand-in for trials of the airtable connector and Inventory app.
// It lives beside the connector bundle, never inside it. Node built-ins only.
//
//   node airtable.stand-in.mjs                 normal fixture
//   AIRTABLE_STANDIN_MODE=throttle node airtable.stand-in.mjs
//
// Environment: PORT (default 43131), AIRTABLE_STANDIN_MODE (normal | throttle),
// AIRTABLE_STANDIN_THROTTLE_MS (default 1000: how long throttle mode refuses early retries).
// Every request is appended as one JSON line to $TMPDIR/airtable.stand-in.log. The bearer
// header is redacted; the test token never goes into the log.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_TOKEN = 'pat_inventory_standin_7f3a9c2e41b6'
const BASE_ID = 'appInventoryStandin1'
const TABLE = 'Stock'
const EXPECTED_PATH = `/v0/${BASE_ID}/${TABLE}`
const PORT = Number(process.env.PORT) || 43131
const MODE = process.env.AIRTABLE_STANDIN_MODE === 'throttle' ? 'throttle' : 'normal'
const THROTTLE_MS = Number(process.env.AIRTABLE_STANDIN_THROTTLE_MS) > 0 ? Number(process.env.AIRTABLE_STANDIN_THROTTLE_MS) : 1000
const LOG_FILE = path.join(process.env.TMPDIR || os.tmpdir(), 'airtable.stand-in.log')

/** The 137 deterministic Stock records. Done is absent, never false, on the one unfinished part. */
function makeRecords() {
  const zeroQuantities = new Set([2, 35, 64, 95, 137])
  const start = Date.UTC(2026, 0, 1, 9, 0, 0, 0)
  return Array.from({ length: 137 }, (_, index) => {
    const number = index + 1
    const fields = {
      Name: 'Part ' + String(number).padStart(3, '0'),
      Quantity: zeroQuantities.has(number) ? 0 : ((number * 7) % 23) + 1,
    }
    if (number !== 137) fields.Done = true
    return {
      id: 'recStock' + String(number).padStart(4, '0'),
      createdTime: new Date(start + index * 60000).toISOString(),
      fields,
    }
  })
}

const ALL_RECORDS = makeRecords()
const PAGE_SIZES = [30, 30, 30, 30, 17]

// Opaque offsets, deliberately containing characters that need URL encoding. Each token only
// names the next page; a numeric offset is not an accepted page number.
const NEXT_OFFSETS = [
  'itrStk_9Qm2+X/7b==',
  'itrStk_2Lp7//kQ+Z0=',
  'itrStk_5Vd8+Qx/4nA==',
  'itrStk_8Zr3+Ty/1wE=',
]
const OFFSET_TO_PAGE = new Map(NEXT_OFFSETS.map((token, index) => [token, index + 1]))

const PAGES = []
let start = 0
for (const size of PAGE_SIZES) {
  PAGES.push(ALL_RECORDS.slice(start, start + size))
  start += size
}
if (start !== ALL_RECORDS.length) throw new Error('fixture pages do not cover every record')

const throttle = { armed: true, notBefore: 0 }

function logRequest(entry) {
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n')
}

function redactedAuthorization(header) {
  if (header === undefined || header === null || String(header).length === 0) return '[missing]'
  return /^Bearer\s/i.test(String(header)) ? 'Bearer [redacted]' : '[redacted]'
}

function send(res, status, payload, headers = {}, log = {}) {
  const body = JSON.stringify(payload)
  const retryAfter = headers['Retry-After'] ?? null
  logRequest({
    at: new Date().toISOString(),
    time: Date.now(),
    method: log.method,
    path: log.path,
    query: log.query,
    authorization: log.authorization,
    status,
    retryAfter,
    ...(log.page === undefined ? {} : { page: log.page }),
  })
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  })
  res.end(body)
}

const authenticationRequired = { error: { type: 'AUTHENTICATION_REQUIRED', message: 'Authentication required.' } }
const notFound = { error: { type: 'NOT_FOUND', message: 'Could not find the requested base or table.' } }
const invalidQuery = message => ({ error: { type: 'INVALID_REQUEST_UNKNOWN', message } })
const rateLimited = { error: { type: 'RATE_LIMIT_REACHED', message: 'You have exceeded the rate limit. Wait for Retry-After seconds and try again.' } }

function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://stand-in.local')
  const log = {
    method: req.method,
    path: url.pathname,
    query: url.search ? url.search.slice(1) : '',
    authorization: redactedAuthorization(req.headers.authorization),
  }
  const authorized = req.headers.authorization === 'Bearer ' + TEST_TOKEN

  // Authentication is checked first on every request, including throttled retries.
  if (!authorized) return send(res, 401, authenticationRequired, {}, log)
  if (url.pathname !== EXPECTED_PATH) return send(res, 404, notFound, {}, log)
  if (req.method !== 'GET') {
    logRequest({ at: new Date().toISOString(), time: Date.now(), method: log.method, path: log.path, query: log.query, authorization: log.authorization, status: 405, retryAfter: null })
    const body = JSON.stringify({ error: { type: 'METHOD_NOT_ALLOWED', message: 'Only GET is accepted.' } })
    res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), Allow: 'GET' })
    res.end(body)
    return
  }

  for (const key of url.searchParams.keys()) {
    if (key !== 'pageSize' && key !== 'offset') return send(res, 422, invalidQuery(`Unknown query parameter: ${key}`), {}, log)
  }
  for (const key of ['pageSize', 'offset']) {
    if (url.searchParams.getAll(key).length > 1) return send(res, 422, invalidQuery(`Query parameter ${key} was given more than once.`), {}, log)
  }
  if (url.searchParams.has('pageSize')) {
    const text = url.searchParams.get('pageSize')
    if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 100) {
      return send(res, 422, invalidQuery('pageSize must be an integer from 1 to 100.'), {}, log)
    }
  }

  let pageIndex = 0
  if (url.searchParams.has('offset')) {
    const offset = url.searchParams.get('offset')
    if (!OFFSET_TO_PAGE.has(offset)) return send(res, 422, invalidQuery('Unknown offset. Offsets are opaque values returned by the previous page.'), {}, log)
    pageIndex = OFFSET_TO_PAGE.get(offset)
  }
  log.page = pageIndex + 1

  if (MODE === 'throttle') {
    // Every new full read starts at page one and arms the throttle. Page three's first request
    // gets Retry-After: 1; requests that arrive before that time has passed are refused too.
    if (pageIndex === 0) {
      throttle.armed = true
      throttle.notBefore = 0
    }
    if (pageIndex === 2 && throttle.armed) {
      const now = Date.now()
      if (throttle.notBefore === 0) {
        throttle.notBefore = now + THROTTLE_MS
        return send(res, 429, rateLimited, { 'Retry-After': String(Math.ceil(THROTTLE_MS / 1000)) }, log)
      }
      if (now < throttle.notBefore) {
        const remaining = Math.max(0.001, (throttle.notBefore - now) / 1000)
        return send(res, 429, rateLimited, { 'Retry-After': String(Math.ceil(remaining * 1000) / 1000) }, log)
      }
      throttle.armed = false
      throttle.notBefore = 0
    }
  }

  const payload = { records: PAGES[pageIndex] }
  if (pageIndex < NEXT_OFFSETS.length) payload.offset = NEXT_OFFSETS[pageIndex]
  return send(res, 200, payload, {}, log)
}

const server = http.createServer(handle)
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Airtable stand-in (${MODE}) on http://127.0.0.1:${PORT}; logging to ${LOG_FILE}`)
})

function stop() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 500).unref()
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

export { TEST_TOKEN, BASE_ID, MODE, LOG_FILE, EXPECTED_PATH }
