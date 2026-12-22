// A local Xero-shaped stand-in for Invoice Watch trials. It is NOT part of the bundle and ships
// nothing: it lives beside the bundle, binds to localhost and appends every request to a log in
// the system temporary folder. Test credentials are only defaults and can be changed with env.
//
// What it models from Xero's documented OAuth 2.0 and Accounting API:
//   POST /connect/token      HTTP Basic client auth, grant_type=refresh_token, rotating refresh tokens.
//                            Every refresh returns a new refresh token; the previous one is refused.
//   GET  /connections        Bearer token; returns the connected organisation and its tenantId.
//   GET  /api.xro/2.0/Invoices
//                            Bearer token AND Xero-Tenant-Id (wrong/missing tenant is 403, not 401);
//                            JSON only when Accept asks for application/json, otherwise XML.
//                            12 invoices across 3 pages of 5. Each access token allows one successful
//                            invoice page with the default budget, so a full read meets 401 twice.
//                            The first request for page 2 is refused with 429 + Retry-After.
//
// Environment: PORT, STANDIN_CLIENT_ID, STANDIN_CLIENT_SECRET, STANDIN_SEED_REFRESH_TOKEN,
// STANDIN_TENANT_ID, STANDIN_INVOICE_CALLS_PER_TOKEN (default 1, 0 = never expire),
// STANDIN_RATE_LIMIT_PAGE (default 2, 0 = off), STANDIN_RETRY_AFTER_SECONDS (default 1),
// STANDIN_LOG (default <tmpdir>/invoice-watch.stand-in.log), STANDIN_SESSION_IDLE_MS (default 1000).
//
// Trial-runner convenience: a fresh app process starts again from the seed refresh token. To let
// repeated trial runs share one server without weakening rotation inside a run, an idle gap of
// STANDIN_SESSION_IDLE_MS since the previous request lets the seed open a brand-new token family
// (clearing old access tokens and re-arming the 429). Inside a run, offering a rotated or stale
// refresh token is always refused.
import http from 'node:http'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = Number(process.env.PORT ?? 43871)
const CLIENT_ID = process.env.STANDIN_CLIENT_ID ?? 'invoice-watch-client'
const CLIENT_SECRET = process.env.STANDIN_CLIENT_SECRET ?? 'invoice-watch-secret'
const SEED_REFRESH_TOKEN = process.env.STANDIN_SEED_REFRESH_TOKEN ?? 'seed-refresh-token'
const TENANT_ID = process.env.STANDIN_TENANT_ID ?? 'tenant-invoice-watch-0001'
const CALLS_PER_TOKEN = Number(process.env.STANDIN_INVOICE_CALLS_PER_TOKEN ?? 1)
const RATE_LIMIT_PAGE = Number(process.env.STANDIN_RATE_LIMIT_PAGE ?? 2)
const RETRY_AFTER_SECONDS = Number(process.env.STANDIN_RETRY_AFTER_SECONDS ?? 1)
const LOG = process.env.STANDIN_LOG ?? join(process.env.TMPDIR ?? tmpdir(), 'invoice-watch.stand-in.log')
const SESSION_IDLE_MS = Number(process.env.STANDIN_SESSION_IDLE_MS ?? 1000)

const INVOICES = [
  ['INV-1001', 'Harrow & Finch Ltd', 'AUTHORISED'],
  ['INV-1002', 'Bluebird Coffee Co', 'PAID'],
  ['INV-1003', 'Northwind Traders', 'AUTHORISED'],
  ['INV-1004', 'Cobalt Studio', 'DRAFT'],
  ['INV-1005', 'Meadowlark Gardens', 'AUTHORISED'],
  ['INV-1006', 'Juniper Logistics', 'PAID'],
  ['INV-1007', 'Silverline Marine', 'AUTHORISED'],
  ['INV-1008', 'Paper Kite Media', 'AUTHORISED'],
  ['INV-1009', 'Golden Hour Bakery', 'PAID'],
  ['INV-1010', 'Redwood Analytics', 'AUTHORISED'],
  ['INV-1011', 'Lumen Architecture', 'PAID'],
  ['INV-1012', 'Orchard Lane Florists', 'AUTHORISED'],
].map(([InvoiceNumber, Name, Status], index) => ({
  InvoiceID: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  InvoiceNumber,
  Type: 'ACCREC',
  Reference: `Order ${1001 + index}`,
  Contact: { ContactID: `contact-${index + 1}`, Name },
  Date: '2026-12-01',
  DueDate: '2026-12-31',
  Status,
  LineAmountTypes: 'Exclusive',
  CurrencyCode: 'AUD',
}))

const PAGE_SIZE = 5

// OAuth state. One server run is one rotating token family.
let generation = 0
let currentRefreshToken = SEED_REFRESH_TOKEN
const issuedAccessTokens = new Map() // access token -> successful invoice pages used
let rateLimitPending = RATE_LIMIT_PAGE >= 1 && Number.isFinite(RETRY_AFTER_SECONDS) && RETRY_AFTER_SECONDS > 0
let retryNotBefore = 0
let rateLimitRefusals = 0
let lastRequestAt = null

function log(entry) {
  try { appendFileSync(LOG, `${JSON.stringify(entry)}\n`) } catch { /* logging must never break the stand-in */ }
}

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...headers })
  res.end(text)
}

const xmlEscape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

function xmlPage(invoices) {
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<ApiResponse Status="OK"><Invoices>'
    + invoices.map(inv => `<Invoice><InvoiceID>${xmlEscape(inv.InvoiceID)}</InvoiceID><InvoiceNumber>${xmlEscape(inv.InvoiceNumber)}</InvoiceNumber><Contact><Name>${xmlEscape(inv.Contact.Name)}</Name></Contact><Status>${xmlEscape(inv.Status)}</Status></Invoice>`).join('')
    + '</Invoices></ApiResponse>'
}

async function readBody(req) {
  let text = ''
  for await (const chunk of req) text += chunk
  return text
}

const server = http.createServer(async (req, res) => {
  const at = Date.now()
  const previousRequestAt = lastRequestAt
  lastRequestAt = at
  const url = new URL(req.url, `http://${req.headers.host ?? `127.0.0.1:${PORT}`}`)
  const path = url.pathname.replace(/\/+$/, '') || '/'
  let rawBody = ''
  if (req.method !== 'GET' && req.method !== 'HEAD') rawBody = await readBody(req)
  const record = status => log({
    at: new Date(at).toISOString(),
    atMs: at,
    method: req.method,
    path,
    search: url.search,
    headers: {
      accept: req.headers.accept ?? null,
      authorization: req.headers.authorization ?? null,
      'content-type': req.headers['content-type'] ?? null,
      'xero-tenant-id': req.headers['xero-tenant-id'] ?? null,
    },
    body: rawBody,
    status,
    note: res.locals?.note ?? undefined,
  })

  try {
    // ---- Token endpoint -------------------------------------------------------------------
    if (path === '/connect/token') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); record(405); return sendJson(res, 405, { error: 'invalid_request', error_description: 'Use POST.' }) }
      const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
      let clientOk = false
      if (/^Basic\s+/i.test(auth)) {
        const decoded = Buffer.from(auth.replace(/^Basic\s+/i, ''), 'base64').toString('utf8')
        const split = decoded.indexOf(':')
        if (split >= 0 && decoded.slice(0, split) === CLIENT_ID && decoded.slice(split + 1) === CLIENT_SECRET) clientOk = true
      }
      if (!clientOk) {
        res.locals = { note: 'client authentication refused' }
        record(401)
        return sendJson(res, 401, { error: 'invalid_client', error_description: 'Client authentication failed.' }, { 'WWW-Authenticate': 'Basic realm="Xero identity"' })
      }
      if (!/^application\/x-www-form-urlencoded\b/i.test(typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '')) {
        res.locals = { note: 'not a form body' }
        record(400)
        return sendJson(res, 400, { error: 'invalid_request', error_description: 'Expected an application/x-www-form-urlencoded body.' })
      }
      const form = new URLSearchParams(rawBody)
      if (form.get('grant_type') !== 'refresh_token') {
        res.locals = { note: 'unsupported grant' }
        record(400)
        return sendJson(res, 400, { error: 'unsupported_grant_type', error_description: 'Only refresh_token is supported by this stand-in.' })
      }
      const offered = form.get('refresh_token') ?? ''
      let newSession = false
      if (offered === SEED_REFRESH_TOKEN && previousRequestAt !== null && at - previousRequestAt >= SESSION_IDLE_MS) {
        // A fresh app process, not a stale reuse inside a running read: begin a clean token family.
        issuedAccessTokens.clear()
        rateLimitPending = RATE_LIMIT_PAGE >= 1 && Number.isFinite(RETRY_AFTER_SECONDS) && RETRY_AFTER_SECONDS > 0
        retryNotBefore = 0
        newSession = true
      }
      const known = generation === 0 && offered === SEED_REFRESH_TOKEN ? true : offered === currentRefreshToken
      if (!offered || (!known && !newSession)) {
        res.locals = { note: 'stale or unknown refresh token refused' }
        record(400)
        return sendJson(res, 400, { error: 'invalid_grant', error_description: 'Refresh token is invalid, revoked, or already used.' })
      }
      generation += 1
      const access = `access-token-${generation}`
      const rotated = `rotated-refresh-${generation}`
      issuedAccessTokens.set(access, 0)
      currentRefreshToken = rotated
      res.locals = { note: `${newSession ? `new session after ${at - previousRequestAt}ms idle; ` : ''}issued access-token-${generation} and rotated refresh token` }
      record(200)
      return sendJson(res, 200, {
        access_token: access,
        expires_in: 1800,
        refresh_token: rotated,
        token_type: 'Bearer',
        scope: 'offline_access accounting.invoices.read',
      })
    }

    // ---- Shared bearer check ----------------------------------------------------------------
    const bearer = typeof req.headers.authorization === 'string' && /^Bearer\s+/i.test(req.headers.authorization)
      ? req.headers.authorization.replace(/^Bearer\s+/i, '').trim()
      : ''
    const bearerValid = bearer !== '' && issuedAccessTokens.has(bearer)

    // ---- Connections ------------------------------------------------------------------------
    if (path === '/connections') {
      if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); record(405); return sendJson(res, 405, { Title: 'Method Not Allowed', Status: 405 }) }
      if (!bearerValid) {
        res.locals = { note: 'bearer token missing or not issued by this stand-in' }
        record(401)
        return sendJson(res, 401, { Title: 'Unauthorized', Status: 401, Detail: 'The bearer access token is invalid or expired.' }, { 'WWW-Authenticate': 'Bearer' })
      }
      res.locals = { note: 'organisation connection returned' }
      record(200)
      return sendJson(res, 200, [{
        id: TENANT_ID,
        tenantId: TENANT_ID,
        tenantType: 'ORGANISATION',
        tenantName: 'Invoice Watch Demo Org',
        createdDateUtc: '2026-01-15T00:00:00.000Z',
        updatedDateUtc: '2026-01-15T00:00:00.000Z',
      }])
    }

    // ---- Invoices ---------------------------------------------------------------------------
    if (path === '/api.xro/2.0/Invoices' || path === '/Invoices') {
      if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); record(405); return sendJson(res, 405, { Title: 'Method Not Allowed', Status: 405 }) }
      if (!bearerValid) {
        res.locals = { note: 'bearer token missing or expired' }
        record(401)
        return sendJson(res, 401, { Title: 'Unauthorized', Status: 401, Detail: 'The bearer access token is invalid or expired.' }, { 'WWW-Authenticate': 'Bearer' })
      }
      // The tenant header is checked after the token: a missing or wrong tenant is 403, never 401.
      if (req.headers['xero-tenant-id'] !== TENANT_ID) {
        res.locals = { note: 'tenant header missing or wrong: 403 without a token refresh challenge' }
        record(403)
        return sendJson(res, 403, { Title: 'Forbidden', Status: 403, Detail: 'The Xero-Tenant-Id header is missing or does not identify the connected organisation.' })
      }
      const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1)
      // Each access token has a small budget of successful invoice pages. A refused request does not spend it.
      const used = issuedAccessTokens.get(bearer)
      if (CALLS_PER_TOKEN > 0 && used >= CALLS_PER_TOKEN) {
        res.locals = { note: `access token ${bearer} expired after ${used} invoice page(s)` }
        record(401)
        return sendJson(res, 401, { Title: 'Unauthorized', Status: 401, Detail: 'The access token has expired.' }, { 'WWW-Authenticate': 'Bearer error="invalid_token"' })
      }
      // The first request for the configured page is rate-limited until Retry-After has passed.
      if (rateLimitPending && page === RATE_LIMIT_PAGE) {
        if (retryNotBefore === 0) {
          retryNotBefore = at + Math.round(RETRY_AFTER_SECONDS * 1000)
          rateLimitRefusals += 1
          res.locals = { note: `page ${page} rate limited for ${RETRY_AFTER_SECONDS}s; previous successful pages used ${used}/${CALLS_PER_TOKEN} of this token` }
          record(429)
          res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS))
          return sendJson(res, 429, { Title: 'Too Many Requests', Status: 429, Detail: 'Rate limit exceeded. Wait for Retry-After seconds and retry the same page.' })
        }
        if (at < retryNotBefore) {
          const remaining = Math.max(1, Math.ceil((retryNotBefore - at) / 1000))
          rateLimitRefusals += 1
          res.locals = { note: `retried too early; still rate limited for ${remaining}s` }
          record(429)
          res.setHeader('Retry-After', String(remaining))
          return sendJson(res, 429, { Title: 'Too Many Requests', Status: 429, Detail: 'Rate limit exceeded. Wait for Retry-After seconds and retry the same page.' })
        }
        // The wait has passed on a later request; the page is answered normally below.
        rateLimitPending = false
      }
      const start = (page - 1) * PAGE_SIZE
      const slice = INVOICES.slice(start, start + PAGE_SIZE)
      const pageCount = Math.ceil(INVOICES.length / PAGE_SIZE)
      issuedAccessTokens.set(bearer, used + 1)
      const accept = typeof req.headers.accept === 'string' ? req.headers.accept.toLowerCase() : ''
      if (!accept.includes('application/json')) {
        res.locals = { note: 'Accept did not ask for JSON, so XML was returned' }
        record(200)
        const xml = xmlPage(slice)
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(xml) })
        return res.end(xml)
      }
      res.locals = { note: `JSON page ${page} with ${slice.length} invoice(s); this token used ${used + 1}/${CALLS_PER_TOKEN === 0 ? 'unlimited' : CALLS_PER_TOKEN}` }
      record(200)
      return sendJson(res, 200, {
        Id: '00000000-0000-4000-8000-000000000000',
        Status: 'OK',
        ProviderName: 'Invoice Watch Demo Org',
        DateTimeUTC: new Date(at).toISOString(),
        Pagination: { page, pageSize: PAGE_SIZE, pageCount, itemCount: INVOICES.length },
        Invoices: slice,
      })
    }

    record(404)
    return sendJson(res, 404, { Title: 'Not Found', Status: 404, Detail: 'No such endpoint on this stand-in.' })
  } catch (error) {
    record(500)
    return sendJson(res, 500, { Title: 'Stand-in error', Status: 500, Detail: String(error?.message ?? error) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`invoice-watch stand-in listening on http://127.0.0.1:${PORT}`)
})
