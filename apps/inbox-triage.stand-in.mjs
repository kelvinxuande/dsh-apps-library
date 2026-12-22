// Local Microsoft Graph-shaped stand-in for trialling Inbox Triage without an Outlook credential.
// It lives beside the bundle, never inside it, and is addressed only through the trial's `baseUrl`
// setting. It accepts only the test credential below. Every request (method, address, headers and
// body) is appended to a log under $TMPDIR; no real mailbox or credential is involved.
//
// Environment:
//   INBOX_TRIAGE_SCENARIO  twelve (default), single, throttle, or evaluator
//   INBOX_TRIAGE_PORT      0 (default) lets the system choose a free port; the chosen port is
//                          written to INBOX_TRIAGE_PORT_FILE
//   INBOX_TRIAGE_LOG       request log (default $TMPDIR/inbox-triage.stand-in.log)
//   INBOX_TRIAGE_PORT_FILE port file (default $TMPDIR/inbox-triage.stand-in.port)
import { createServer } from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TEMP = process.env.TMPDIR || tmpdir()
const LOG = process.env.INBOX_TRIAGE_LOG || join(TEMP, 'inbox-triage.stand-in.log')
const PORT_FILE = process.env.INBOX_TRIAGE_PORT_FILE || join(TEMP, 'inbox-triage.stand-in.port')
const SCENARIO = process.env.INBOX_TRIAGE_SCENARIO || 'twelve'
const TEST_TOKEN = 'inbox-triage-test-token-4c9e'
const PAGE_CAP = 10
const THROTTLE_BURST = 2
const RETRY_AFTER_SECONDS = 1

if (!['twelve', 'single', 'throttle', 'evaluator'].includes(SCENARIO)) {
  console.error(`unknown INBOX_TRIAGE_SCENARIO: ${SCENARIO}`)
  process.exit(1)
}

// Newest first in this table. Ids include characters that must be percent-encoded in a PATCH URL.
const UNREAD_CATALOGUE = [
  ['AAMkADQ2LTMx+Unread/001=', 'Priya Raman', 'priya.raman@northwind.example', 'Q4 launch checklist: final sign-off needed by 3 pm', '2026-12-20T07:42:00Z'],
  ['inbox-unread-02', 'Marcus Chen', 'marcus.chen@northwind.example', 'Re: Invoice 2048 missing PO number', '2026-12-20T06:15:00Z'],
  ['inbox-unread-03', 'Elena Vásquez', 'elena.vasquez@northwind.example', 'Design review notes for the onboarding flow', '2026-12-20T04:50:00Z'],
  ['inbox-unread-04', 'Daniel Okafor', 'daniel.okafor@northwind.example', "Can you cover Thursday's incident handover?", '2026-12-19T23:18:00Z'],
  ['inbox-unread-05', 'Sofía Lindqvist', 'sofia.lindqvist@northwind.example', 'Updated attendee list for the December offsite', '2026-12-19T21:05:00Z'],
  ['inbox-unread-06', 'Noah Williams', 'noah.williams@northwind.example', 'Your library hold is ready for pickup', '2026-12-19T18:40:00Z'],
  ['inbox-unread-07', 'Aisha Rahman', 'aisha.rahman@northwind.example', 'Contract renewal: redlines attached', '2026-12-19T15:22:00Z'],
  ['inbox-unread-08', 'Tomás Herrera', 'tomas.herrera@northwind.example', "Draft agenda for Monday's steering committee", '2026-12-19T12:10:00Z'],
  ['inbox-unread-09', 'Grace Kim', 'grace.kim@northwind.example', 'Please review the accessibility audit findings', '2026-12-19T09:30:00Z'],
  ['inbox-unread-10', "Liam O'Connor", 'liam.oconnor@northwind.example', 'Weekend on-call rota change', '2026-12-18T22:45:00Z'],
  ['inbox-unread-11', 'Zara Ahmed', 'zara.ahmed@northwind.example', 'Reminder: expenses close on Friday', '2026-12-18T17:05:00Z'],
  ['inbox-unread-12', 'Ben Carter', 'ben.carter@neighbors.example', 'Welcome to the neighborhood newsletter', '2026-12-17T08:00:00Z'],
]

const message = (id, name, address, subject, receivedDateTime, isRead, folder) => ({
  '@odata.etag': `W/"${id}"`,
  id,
  subject,
  receivedDateTime,
  isRead,
  hasAttachments: false,
  importance: 'normal',
  sender: { emailAddress: { name, address } },
  from: { emailAddress: { name, address } },
  toRecipients: [{ emailAddress: { name: 'Outlook user', address: 'me@northwind.example' } }],
  bodyPreview: subject,
  folder,
})

// Raw mailbox contents. Read messages sit between unread ones; other folders hold unread mail too,
// so reading /me/messages or ignoring isRead gives a visibly different count from 12 unread.
const READ_INBOX = [
  message('inbox-read-01', 'Hannah Lee', 'hannah.lee@northwind.example', 'Team lunch on Friday: dietary preferences', '2026-12-20T07:50:00Z', true, 'inbox'),
  message('inbox-read-02', 'Owen Brooks', 'owen.brooks@northwind.example', 'Your monthly statement is ready', '2026-12-19T16:30:00Z', true, 'inbox'),
  message('inbox-read-03', 'Mei Tanaka', 'mei.tanaka@northwind.example', 'Project kickoff notes and owners', '2026-12-18T10:15:00Z', true, 'inbox'),
]
const OTHER_FOLDERS = [
  message('archive-unread-01', 'Old Project Archive', 'archive@northwind.example', 'Unread: archived handover notes', '2026-12-20T07:58:00Z', false, 'archive'),
  message('junk-unread-01', 'Prize Department', 'offers@unexpected.example', 'You have won a mystery cruise', '2026-12-20T07:59:00Z', false, 'junkemail'),
]

const unreadInbox = (SCENARIO === 'single' ? UNREAD_CATALOGUE.slice(0, 1) : UNREAD_CATALOGUE)
  .map(([id, name, address, subject, received]) => message(id, name, address, subject, received, false, 'inbox'))

// The order a list comes back in is deliberately not chronological: some older messages sit on
// page 1 and some newer ones on page 2. The app must sort the complete mailbox itself.
const SHUFFLED = [4, 0, 7, 2, 10, 1, 8, 5, 11, 3, 6, 9]
const SHUFFLED_UNREAD = SHUFFLED.map(index => unreadInbox[index]).filter(Boolean)
const MAILBOX = (SCENARIO === 'single' ? unreadInbox : SHUFFLED_UNREAD)
  .flatMap((unread, at) => at === 0 ? [READ_INBOX[0], unread] : at === 4 ? [READ_INBOX[1], unread] : at === 9 ? [READ_INBOX[2], unread] : [unread])
const INBOX = [...MAILBOX].sort((a, b) => MAILBOX.indexOf(a) - MAILBOX.indexOf(b))
const EVERYTHING = [...READ_INBOX, ...OTHER_FOLDERS, ...unreadInbox]

// In throttle mode, each kind of call (reading mail, marking a message read) answers its first two
// properly spaced attempts with 429 and Retry-After: 1, then succeeds. Retrying before the named
// wait has passed earns another 429 with the remaining wait.
const throttle = {
  read: { remaining: SCENARIO === 'throttle' ? THROTTLE_BURST : 0, retryAt: 0 },
  patch: { remaining: SCENARIO === 'throttle' ? THROTTLE_BURST : 0, retryAt: 0 },
}

// The evaluator uses one set of settings for every journey, while its journeys cover different
// mailboxes from the plan. Its retry order put E1 first here, then the other failed journey E2,
// then the journeys that passed. E1 needs twelve messages; E2 is the only one needing a
// one-message mailbox. The other three openings get a freshly reset twelve-message mailbox that
// throttles its first two reads and first two writes. A next-link request belongs to the same
// opening, and a throttled retry does not begin another one. This is only trial tooling; the app
// never sees it.
let mount = 0
let awaitingFirstPage = false
let evalSingle = false
let evalThrottle = false

function resetMailbox() {
  for (const item of unreadInbox) item.isRead = false
  for (const item of READ_INBOX) item.isRead = true
}

function beginMountIfNeeded(url) {
  if (SCENARIO !== 'evaluator' || url.searchParams.get('$skip') !== null || awaitingFirstPage) return
  mount += 1
  awaitingFirstPage = true
  evalSingle = false
  evalThrottle = false
  resetMailbox()
  if (mount === 2) evalSingle = true
  else if (mount >= 3) {
    evalThrottle = true
    throttle.read.remaining = THROTTLE_BURST
    throttle.read.retryAt = 0
    throttle.patch.remaining = THROTTLE_BURST
    throttle.patch.retryAt = 0
  }
}

writeFileSync(LOG, '')

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(body))
}

const graphError = (res, status, code, text, headers = {}) =>
  send(res, status, { error: { code, message: text } }, headers)

function throttleReply(kind, res) {
  if (SCENARIO === 'evaluator' && !evalThrottle) return false
  const state = throttle[kind]
  if (state.remaining <= 0) return false
  const now = Date.now()
  if (now < state.retryAt) {
    const seconds = Math.max(1, Math.ceil((state.retryAt - now) / 1000))
    graphError(res, 429, 'TooManyRequests', 'Too many requests. Retry after the time named in Retry-After.', { 'Retry-After': String(seconds) })
    return true
  }
  state.remaining -= 1
  state.retryAt = now + RETRY_AFTER_SECONDS * 1000
  graphError(res, 429, 'TooManyRequests', 'Too many requests. Retry after the time named in Retry-After.', { 'Retry-After': String(RETRY_AFTER_SECONDS) })
  return true
}

function project(item, select) {
  if (!select) return item
  const wanted = new Set(select)
  const out = {}
  for (const [key, value] of Object.entries(item)) if (wanted.has(key)) out[key] = value
  return out
}

function parseOrderby(text) {
  return text.split(',').map(part => {
    const bits = part.trim().split(/\s+/)
    return { property: bits[0], direction: (bits[1] || 'asc').toLowerCase() }
  })
}

function listMessages(url, rawPath, req, res) {
  if (rawPath !== '/me/mailFolders/inbox/messages' && rawPath !== '/me/messages') return false
  if (req.method !== 'GET') return false
  beginMountIfNeeded(url)
  if (throttleReply('read', res)) return true
  let source = INBOX
  if (rawPath === '/me/messages') source = EVERYTHING
  else if (SCENARIO === 'evaluator' && evalSingle) source = INBOX.filter(item => item.isRead || item.id === unreadInbox[0].id)

  const filter = url.searchParams.get('$filter')
  let rows = [...source]
  if (filter !== null) {
    const match = filter.trim().match(/^isRead\s+eq\s+(true|false)$/i)
    if (!match) return graphError(res, 400, 'ErrorInvalidFilter', `Unsupported filter: ${filter}`), true
    rows = rows.filter(item => item.isRead === (match[1].toLowerCase() === 'true'))
  }

  const orderby = url.searchParams.get('$orderby')
  if (orderby !== null) {
    // Microsoft Graph restricts what $orderby may name and, when $filter is also present, requires
    // the ordered properties to appear in the filter first and in the same order.
    const terms = parseOrderby(orderby)
    const orderable = new Set(['receivedDateTime', 'sentDateTime', 'isRead', 'importance'])
    if (!terms.length || terms.some(term => !orderable.has(term.property))) {
      return graphError(res, 400, 'InvalidOrderBy', 'The property is not supported for ordering messages.'), true
    }
    if (filter !== null) {
      const filtered = [...filter.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s+(?:eq|ne|gt|ge|lt|le|has|in)\b/g)].map(hit => hit[1])
      if (!terms.every((term, at) => filtered[at] === term.property)) {
        return graphError(res, 400, 'InefficientFilter', 'The restriction or sort order is too complex for this operation.'), true
      }
    }
    rows.sort((a, b) => {
      for (const { property, direction } of terms) {
        const left = a[property]
        const right = b[property]
        const order = typeof left === 'number' || typeof right === 'number'
          ? Number(left) - Number(right)
          : typeof left === 'boolean' ? Number(left) - Number(right) : String(left ?? '').localeCompare(String(right ?? ''))
        if (order !== 0) return direction === 'desc' ? -order : order
      }
      return 0
    })
  }

  const selectText = url.searchParams.get('$select')
  const select = selectText ? selectText.split(',').map(field => field.trim()).filter(Boolean) : null
  if (select && select.some(field => !['id', 'subject', 'receivedDateTime', 'isRead', 'sender', 'from'].includes(field))) {
    return graphError(res, 400, 'ErrorInvalidSelect', 'The select list contains an unsupported property.'), true
  }

  const askedTop = Number.parseInt(url.searchParams.get('$top') ?? '', 10)
  const askedSkip = Number.parseInt(url.searchParams.get('$skip') ?? '0', 10)
  const skip = Number.isInteger(askedSkip) && askedSkip > 0 ? askedSkip : 0
  // Server-driven paging: this server never puts more than PAGE_CAP messages on one page, even when
  // the app asks for more. A nextLink is returned while messages remain beyond this page.
  const pageSize = Math.min(PAGE_CAP, Number.isFinite(askedTop) && askedTop > 0 ? askedTop : PAGE_CAP)
  // The unread Inbox is intentionally not in arrival order until an accepted $orderby asks for it.
  const slice = rows.slice(skip, skip + pageSize).map(item => project(item, select))
  const body = { '@odata.context': `http://${req.headers.host}/v1.0/$metadata#users('me')/messages`, value: slice }
  if (skip + pageSize < rows.length) {
    const next = new URL(url.href)
    next.searchParams.set('$skip', String(skip + pageSize))
    next.host = req.headers.host
    next.protocol = 'http:'
    body['@odata.nextLink'] = next.href
  }
  send(res, 200, body)
  if (SCENARIO === 'evaluator') awaitingFirstPage = false
  return true
}

function patchMessage(pathname, req, res, bodyText) {
  const marker = '/me/messages/'
  if (!pathname.startsWith(marker)) return false
  if (req.method !== 'PATCH') return false
  const rawId = pathname.slice(marker.length)
  if (!rawId || rawId.includes('/')) return graphError(res, 404, 'ErrorItemNotFound', 'The requested message was not found.'), true
  if (throttleReply('patch', res)) return true
  let id
  try { id = decodeURIComponent(rawId) } catch { return graphError(res, 400, 'ErrorInvalidIdMalformed', 'A malformed message id was supplied.'), true }
  const item = EVERYTHING.find(candidate => candidate.id === id)
  if (!item) return graphError(res, 404, 'ErrorItemNotFound', 'The requested message was not found.'), true
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return graphError(res, 415, 'ErrorInvalidContentType', 'The Content-Type must be application/json.'), true
  }
  let update
  try { update = JSON.parse(bodyText || '{}') } catch { return graphError(res, 400, 'ErrorInvalidRequest', 'The request body was not valid JSON.'), true }
  if (update === null || typeof update !== 'object' || Array.isArray(update) || update.isRead !== true) {
    return graphError(res, 400, 'ErrorInvalidRequest', 'Only the JSON update {"isRead":true} is supported by this stand-in.'), true
  }
  item.isRead = true
  send(res, 200, item)
  return true
}

const server = createServer((req, res) => {
  let bodyText = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { bodyText += chunk; if (bodyText.length > 1_000_000) req.destroy() })
  req.on('end', () => {
    // Every request is written down before any check, so refused and throttled calls are visible too.
    appendFileSync(LOG, `${JSON.stringify({
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization ?? null,
      contentType: req.headers['content-type'] ?? null,
      body: bodyText,
    })}\n`)

    if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      return graphError(res, 401, 'InvalidAuthenticationToken', 'The access token is empty or invalid.')
    }
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch { return graphError(res, 400, 'BadRequest', 'The request address was not valid.') }
    const rawPath = url.pathname.startsWith('/v1.0/') ? url.pathname.slice('/v1.0'.length) : url.pathname
    if (rawPath.startsWith('/me/mailFolders/') && rawPath !== '/me/mailFolders/inbox/messages') {
      return graphError(res, 404, 'ErrorItemNotFound', 'This stand-in serves only the Inbox messages collection.')
    }
    if (listMessages(url, rawPath, req, res)) return
    if (patchMessage(rawPath, req, res, bodyText)) return
    graphError(res, 404, 'BadRequest', `No stand-in route for ${req.method} ${url.pathname}.`)
  })
})

server.on('error', error => {
  console.error(`Inbox Triage stand-in failed: ${error.message}`)
  process.exit(1)
})

const askedPort = Number.parseInt(process.env.INBOX_TRIAGE_PORT ?? '0', 10)
server.listen(Number.isInteger(askedPort) && askedPort >= 0 ? askedPort : 0, '127.0.0.1', () => {
  writeFileSync(PORT_FILE, String(server.address().port))
  console.log(`Inbox Triage stand-in (${SCENARIO}) listening on http://127.0.0.1:${server.address().port}/v1.0`)
})
