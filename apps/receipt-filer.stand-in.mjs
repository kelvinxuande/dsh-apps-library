// Local Gmail-shaped stand-in for trialling Receipt Filer without a real Google credential.
// This file lives beside the bundle, never inside it. Start it with:
//   STANDIN_SCENARIO=<twelve|one|two|empty|evaluator> STANDIN_KEY=<test credential> STANDIN_LOG="$TMPDIR/receipt-filer.stand-in.log" PORT=<port> node receipt-filer.stand-in.mjs
// It accepts only STANDIN_KEY as Authorization: Bearer <key> and refuses every other credential
// (including none) with HTTP 401. Every request is appended to STANDIN_LOG as one JSON line with
// its method, address, decoded query, Authorization header, Accept header and parsed body. The
// credentials here are test-only values, never a real Google token.
//
// It serves only the two calls Receipt Filer makes:
//   GET .../users/me/messages?q=is:unread has:attachment[&pageToken=...]   -> {messages:[{id,threadId}],nextPageToken?}
//   GET .../users/me/messages/{id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject
// The list filters a mixed mailbox by the q predicates and pages it in a deliberately scrambled
// arrival order. The metadata reply carries extra headers (Date, Cc, Message-ID) even though they
// were not requested, so the app must ignore them; any request for a body, another format or a
// header other than From and Subject is refused with HTTP 403.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const host = '127.0.0.1'
const port = Number(process.env.PORT ?? 0)
const scenario = process.env.STANDIN_SCENARIO || 'twelve'
const expectedKey = process.env.STANDIN_KEY || 'valid-test-token'
const logFile = process.env.STANDIN_LOG || path.join(os.tmpdir(), 'receipt-filer.stand-in.log')
const pageSize = Number(process.env.STANDIN_PAGE_SIZE ?? 5)
if (!Number.isInteger(pageSize) || pageSize < 1) {
  console.error('STANDIN_PAGE_SIZE must be a positive whole number.')
  process.exit(2)
}

// The evaluator opens every journey under one shared settings object, while the plan's journeys
// cover different mailboxes: twelve matching messages across three pages, one, two in reverse
// arrival order, and none. In this trial-only mode the stand-in assigns the next fixture to each
// fresh app opening (a messages.list request without pageToken when no opening is in progress).
// Requests within one opening share its fixture and page tokens name it. The app never sees this.
const MAILBOXES = ['twelve', 'one', 'two', 'empty']
const evaluatorSchedule = (process.env.STANDIN_EVALUATOR_SCHEDULE || 'empty,twelve,one,two,twelve,twelve,twelve')
  .split(',').map(value => value.trim()).filter(Boolean)
if (scenario === 'evaluator') {
  if (!evaluatorSchedule.length || evaluatorSchedule.some(name => !MAILBOXES.includes(name))) {
    console.error('STANDIN_EVALUATOR_SCHEDULE must list twelve, one, two or empty, separated by commas.')
    process.exit(2)
  }
} else if (![...MAILBOXES, 'evaluator'].includes(scenario)) {
  console.error(`Unknown STANDIN_SCENARIO "${scenario}". Use twelve, one, two, empty or evaluator.`)
  process.exit(2)
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(body))
}

const googleError = (code, message, status, reason) => ({
  error: { code, message, status, errors: [{ message, domain: 'global', reason }] },
})

function logRequest(req, address, url, parsedBody) {
  const query = {}
  for (const [key, value] of url.searchParams) {
    if (Object.prototype.hasOwnProperty.call(query, key)) query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value]
    else query[key] = value
  }
  const line = JSON.stringify({
    at: new Date().toISOString(),
    scenario: scenario === 'evaluator' ? activeScenario : scenario,
    method: req.method,
    url: address,
    path: url.pathname,
    query,
    authorization: req.headers.authorization ?? null,
    accept: req.headers.accept ?? null,
    body: parsedBody ?? null,
  })
  fs.appendFileSync(logFile, line + '\n')
}

// ---------------------------------------------------------------- fixtures

const ARRIVAL_BASE = Date.UTC(2026, 11, 19, 18, 45, 0)
/** Arrival epoch milliseconds for matching message n (1 = newest). Deliberately irregular spacing. */
function arrivalOf(n) {
  return ARRIVAL_BASE - (n - 1) * 47 * 60_000 - (n - 1) * 7_000
}

const VENDORS = [
  ['"Northwind Office Supply" <billing@northwind-office.example>', 'Invoice NW-1042: December stationery'],
  ['"Harbor Fuel Co." <statements@harbor-fuel.example>', 'Fuel statement for November'],
  ['billing@lumen-cloud.example', 'Cloud hosting invoice for December'],
  ['"Cedar & Pine Bookkeeping" <invoices@cedar-pine.example>', 'Bookkeeping receipt, December'],
  ['"Metro Water Utilities" <ebilling@metro-water.example>', 'Water service bill 2026-12'],
  ['"Atlas Couriers" <receipts@atlas-couriers.example>', 'Delivery receipt 88412'],
  ['"Sunrise Café" <orders@sunrise-cafe.example>', 'Receipt for catering order 731'],
  ['"Brightline Telecom" <billing@brightline-telecom.example>', 'Your December broadband bill'],
  ['"Paper Trail Ltd" <accounts@paper-trail.example>', 'Order PT-9081 receipt'],
  ['"Greenfield Insurance" <renewals@greenfield-insurance.example>', 'Premium notice for policy GI-2240'],
  ['"Studio Printworks" <hello@studio-printworks.example>', 'Print order 3192: paid'],
  ['accounts@quarterly-books.example', 'Quarterly filing receipt Q4'],
]

function matchingMessage(n, vendor = VENDORS[n - 1], arrival = arrivalOf(n)) {
  const id = `match-${String(n).padStart(2, '0')}`
  return {
    id,
    threadId: `thread-${id}`,
    unread: true,
    hasAttachment: true,
    labelIds: n === 12 ? ['UNREAD', 'CATEGORY_UPDATES'] : ['UNREAD', 'INBOX'],
    internalDate: String(arrival),
    from: vendor[0],
    subject: vendor[1],
    // A metadata reply from this stand-in carries these too; none was asked for and none should be read.
    extras: {
      Date: 'Mon, 01 Jan 2024 00:00:00 +0000',
      Cc: `audit+${n}@vendor-${n}.example`,
      'Message-ID': `<${id}@receipts.example>`,
    },
  }
}

const twelveMatching = Array.from({ length: 12 }, (_, i) => matchingMessage(i + 1))
const excluded = [
  {
    id: 'read-with-attachment', threadId: 'thread-read-with-attachment', unread: false, hasAttachment: true,
    labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'], internalDate: String(ARRIVAL_BASE + 3 * 3_600_000),
    from: '"Loyalty Rewards" <news@rewards.example>', subject: 'Already read: December rewards statement',
    extras: { Date: 'Mon, 01 Jan 2024 00:00:00 +0000', Cc: 'ignored@rewards.example', 'Message-ID': '<read-with-attachment@rewards.example>' },
  },
  {
    id: 'unread-without-attachment', threadId: 'thread-unread-without-attachment', unread: true, hasAttachment: false,
    labelIds: ['UNREAD', 'INBOX'], internalDate: String(ARRIVAL_BASE + 2 * 3_600_000),
    from: '"Portal Team" <welcome@portal.example>', subject: 'Unread but no attachment: welcome to the portal',
    extras: { Date: 'Mon, 01 Jan 2024 00:00:00 +0000', Cc: 'ignored@portal.example', 'Message-ID': '<unread-without-attachment@portal.example>' },
  },
  {
    id: 'read-without-attachment', threadId: 'thread-read-without-attachment', unread: false, hasAttachment: false,
    labelIds: ['INBOX'], internalDate: String(ARRIVAL_BASE + 4 * 3_600_000),
    from: '"Front Desk" <desk@portal.example>', subject: 'Already read and no attachment: office closed Friday',
    extras: { Date: 'Mon, 01 Jan 2024 00:00:00 +0000', Cc: 'ignored@portal.example', 'Message-ID': '<read-without-attachment@portal.example>' },
  },
]

// The mailbox's own order is neither arrival order nor grouped by the search: matching and
// excluded messages are mixed, and the matching ones appear on three pages of five.
const TWELVE_ORDER = [
  'read-with-attachment', 'match-07', 'match-03', 'unread-without-attachment', 'match-11', 'match-01',
  'match-09', 'read-without-attachment', 'match-05', 'match-12', 'match-02', 'match-08', 'match-04', 'match-10', 'match-06',
]

function scenarioMailbox(name) {
  if (name === 'twelve') {
    const all = new Map([...twelveMatching, ...excluded].map(message => [message.id, message]))
    return TWELVE_ORDER.map(id => all.get(id))
  }
  if (name === 'one') {
    return [matchingMessage(1, ['"Acme Office Supply" <billing@acme-office.example>', 'Receipt for order 55120'], Date.UTC(2026, 11, 18, 12, 34, 56))]
  }
  if (name === 'two') {
    const older = matchingMessage(2, ['payments@cloud-harbor.example', 'Payment received for cloud plan'], Date.UTC(2026, 11, 14, 16, 5, 45))
    older.id = 'two-older'
    older.threadId = 'thread-two-older'
    older.extras['Message-ID'] = '<two-older@cloud-harbor.example>'
    const newer = matchingMessage(4, ['"Cedar & Pine Bookkeeping" <invoices@cedar-pine.example>', 'December bookkeeping receipt'], Date.UTC(2026, 11, 15, 9, 12, 30))
    newer.id = 'two-newer'
    newer.threadId = 'thread-two-newer'
    newer.extras['Message-ID'] = '<two-newer@cedar-pine.example>'
    // Listed older first so the app, not the server order, has to put the newer receipt on top.
    return [older, newer]
  }
  if (name === 'empty') {
    // Nothing matches, though a wrong search would find one of these.
    return [excluded[0], excluded[1]]
  }
  throw new Error(`Unknown fixture "${name}".`)
}

let activeScenario = scenario === 'evaluator' ? evaluatorSchedule[0] : scenario
let mailbox = scenarioMailbox(activeScenario)
let evaluatorOpening = 0
let evaluatorOpeningActive = false

/** Gmail's search narrowed server-side. Only the predicates Receipt Filer is meant to send are modelled. */
function matchingFor(q) {
  const terms = String(q ?? '').split(/\s+/).filter(Boolean)
  return mailbox.filter(message => {
    if (terms.includes('is:unread') && !message.unread) return false
    if (terms.includes('is:read') && message.unread) return false
    if (terms.includes('has:attachment') && !message.hasAttachment) return false
    if (terms.includes('in:inbox') && !(message.labelIds ?? []).includes('INBOX')) return false
    return true
  })
}

function encodePage(offset) {
  return Buffer.from(`${activeScenario}:${offset}`, 'utf8').toString('base64url')
}

function decodePage(token) {
  try {
    const text = Buffer.from(String(token), 'base64url').toString('utf8')
    const [name, offsetText] = text.split(':')
    if (name !== activeScenario || !/^\d+$/.test(offsetText ?? '')) return null
    const offset = Number(offsetText)
    return Number.isSafeInteger(offset) ? offset : null
  } catch {
    return null
  }
}

/** A metadata-format message resource: internalDate, labels and headers, with no body or parts. */
function metadataOf(message) {
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds,
    internalDate: message.internalDate,
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: message.from },
        { name: 'Subject', value: message.subject },
        ...Object.entries(message.extras ?? {}).map(([name, value]) => ({ name, value })),
      ],
    },
    sizeEstimate: 128000 + Number(message.internalDate.slice(-4)),
  }
}

// ---------------------------------------------------------------- HTTP

const COLLECTION = /^(?:\/gmail\/v1)?\/users\/me\/messages$/
const MESSAGE = /^(?:\/gmail\/v1)?\/users\/me\/messages\/([^/]+)$/

const server = http.createServer((req, res) => {
  const address = req.url || '/'
  const url = new URL(address, `http://${host}:${server.address().port}`)
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let parsedBody = null
    if (raw) {
      try { parsedBody = JSON.parse(raw) } catch { parsedBody = raw }
    }
    logRequest(req, address, url, parsedBody)

    const authorization = req.headers.authorization
    if (authorization !== `Bearer ${expectedKey}`) {
      return sendJson(res, 401, googleError(401, 'Request had invalid authentication credentials. Expected OAuth 2.0 access token, login cookie or other valid authentication credential.', 'UNAUTHENTICATED', 'authError'))
    }
    if (req.method !== 'GET') {
      return sendJson(res, 405, googleError(405, 'This stand-in serves GET only.', 'FAILED_PRECONDITION', 'methodNotAllowed'), { allow: 'GET' })
    }

    if (COLLECTION.test(url.pathname)) {
      if (scenario === 'evaluator' && !url.searchParams.has('pageToken') && !evaluatorOpeningActive) {
        const slot = evaluatorSchedule[Math.min(evaluatorOpening, evaluatorSchedule.length - 1)]
        evaluatorOpening += 1
        evaluatorOpeningActive = true
        activeScenario = slot
        mailbox = scenarioMailbox(slot)
      }
      const q = url.searchParams.get('q') ?? ''
      const selected = matchingFor(q)
      let offset = 0
      if (url.searchParams.has('pageToken')) {
        offset = decodePage(url.searchParams.get('pageToken'))
        if (offset === null || offset % pageSize !== 0) {
          return sendJson(res, 400, googleError(400, 'Invalid page token.', 'INVALID_ARGUMENT', 'badRequest'))
        }
      }
      const slice = selected.slice(offset, offset + pageSize)
      const nextOffset = offset + slice.length
      const body = { resultSizeEstimate: selected.length === 0 ? 0 : selected.length + 1000 }
      if (slice.length) body.messages = slice.map(message => ({ id: message.id, threadId: message.threadId }))
      if (nextOffset < selected.length) body.nextPageToken = encodePage(nextOffset)
      if (scenario === 'evaluator' && nextOffset >= selected.length) evaluatorOpeningActive = false
      return sendJson(res, 200, body)
    }

    const found = MESSAGE.exec(url.pathname)
    if (found) {
      // Everything except the metadata of From and Subject is forbidden here.
      const formats = url.searchParams.getAll('format')
      if (formats.length !== 1 || formats[0] !== 'metadata') {
        return sendJson(res, 403, googleError(403, 'This stand-in forbids reading whole messages or bodies; only format=metadata is served.', 'PERMISSION_DENIED', 'forbidden'))
      }
      if (url.searchParams.has('alt') || url.searchParams.has('raw') || url.searchParams.has('fields')) {
        return sendJson(res, 403, googleError(403, 'Body and attachment representations are forbidden.', 'PERMISSION_DENIED', 'forbidden'))
      }
      const headers = url.searchParams.getAll('metadataHeaders')
      const onlyWanted = headers.length === 2 && headers.includes('From') && headers.includes('Subject')
      if (!onlyWanted) {
        return sendJson(res, 403, googleError(403, 'Only the From and Subject metadata headers may be requested.', 'PERMISSION_DENIED', 'forbidden'))
      }
      let id
      try { id = decodeURIComponent(found[1]) } catch { id = found[1] }
      const message = mailbox.find(item => item.id === id)
      if (!message) return sendJson(res, 404, googleError(404, 'Requested entity was not found.', 'NOT_FOUND', 'notFound'))
      return sendJson(res, 200, metadataOf(message))
    }

    return sendJson(res, 404, googleError(404, 'Requested entity was not found.', 'NOT_FOUND', 'notFound'))
  })
})

server.on('error', error => {
  console.error(`receipt-filer stand-in could not listen: ${error.message}`)
  process.exit(1)
})

server.listen(port, host, () => {
  const actual = server.address().port
  console.log(`receipt-filer stand-in ready scenario=${scenario} http://${host}:${actual} log=${logFile}`)
})
