#!/usr/bin/env node
// Local Stripe stand-in for Refund Desk trials only. It lives beside the bundle, never inside it.
// It is not a Stripe SDK and is not shipped: it answers the two documented endpoints the app calls,
// with the auth, form encoding, cursor paging and idempotency rules of Stripe's API reference.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_KEY = process.env.STANDIN_API_KEY || 'sk_test_refund_desk_standin_key'
const PORT = Number(process.env.STANDIN_PORT || 45191)
const LOG_PATH = process.env.STANDIN_LOG || path.join(os.tmpdir(), 'refund-desk.stand-in.log')
const RATE_LIMIT_FIRST_LIST = Number(process.env.STANDIN_RATE_LIMIT_FIRST || 0)
const RETRY_AFTER = process.env.STANDIN_RETRY_AFTER || '1'
const CHARGE_COUNT = Number(process.env.STANDIN_CHARGE_COUNT || 23)
const REFUND_PREFIX = Number(process.env.STANDIN_REFUND_PREFIX || 0)
const DROP_SPEC = (process.env.STANDIN_DROP_FIRST_REFUND || '').trim()
const DROP_ALL = DROP_SPEC === '*' || DROP_SPEC.toLowerCase() === 'all'
const DROP_IDS = new Set(DROP_SPEC.split(',').map(value => value.trim()).filter(value => value && !DROP_ALL))
// The evaluator drives every held-out journey with one shared settings object. In this mode only,
// the stand-in follows a schedule of fixtures per app opening, because each journey expects a
// particular account: `large` is the 23-charge account, `twelve-throttle` the 12-charge account
// whose first page is answered 429 once. The app never sees this mode or anything about a journey.
const EVALUATOR_MODE = process.env.STANDIN_EVALUATOR === '1'
const EVALUATOR_SCHEDULE = (process.env.STANDIN_EVALUATOR_SCHEDULE || 'large,large,large,twelve-throttle,twelve-throttle').split(',').map(value => value.trim())
// Self-trials repeat the same screen steps three times against one running stand-in. With this
// opt-in, every new opening (a first-page read with no starting_after) starts from a fresh account,
// so an example that refunds a charge finds it unrefunded again on the next run. Off by default;
// the evaluator's shared-mailbox mode above is unaffected.
const RESET_EACH_OPENING = process.env.STANDIN_RESET_EACH_OPENING === '1'
let evaluatorOpening = 0
let evaluatorOpeningActive = false
let activeFixture = ''

// Newest first. The second page carries ch_later at 4500 cents, as the agreed example describes.
const TEMPLATE = [
  { id: 'ch_001', amount: 2900, description: 'Pro plan, December', customer: 'cus_A1b2C3d4', refunded: true },
  { id: 'ch_002', amount: 1299, description: 'Starter plan, December', customer: 'cus_E5f6G7h8' },
  { id: 'ch_003', amount: 4500, description: 'Team plan, annual', customer: 'cus_J9k0L1m2' },
  { id: 'ch_004', amount: 499, description: 'Extra seat, December', customer: 'cus_N3p4Q5r6' },
  { id: 'ch_005', amount: 12500, description: 'Business plan, annual', customer: 'cus_S7t8U9v0' },
  { id: 'ch_006', amount: 750, description: 'Usage overage, November', customer: 'cus_W1x2Y3z4' },
  { id: 'ch_007', amount: 4900, description: 'Team plan, December', customer: 'cus_A5b6C7d8' },
  { id: 'ch_008', amount: 2300, description: 'Add-on: advanced reports', customer: 'cus_E9f0G1h2' },
  { id: 'ch_009', amount: 1500, description: 'Priority support, December', customer: 'cus_J3k4L5m6' },
  { id: 'ch_010', amount: 680, description: 'Usage overage, December', customer: 'cus_N7p8Q9r0' },
  { id: 'ch_011', amount: 3400, description: 'Pro plan, November', customer: 'cus_S1t2U3v4' },
  { id: 'ch_later', amount: 4500, description: 'Annual plan, renewal', customer: 'cus_Annual42' },
  { id: 'ch_013', amount: 2200, description: 'Starter plan, November', customer: 'cus_W5x6Y7z8' },
  { id: 'ch_014', amount: 1050, description: 'Extra storage, 100 GB', customer: 'cus_B2c3D4e5' },
  { id: 'ch_015', amount: 5600, description: 'Team plan, November', customer: 'cus_F6g7H8i9' },
  { id: 'ch_016', amount: 4900, description: 'Team plan, October', customer: 'cus_J0k1L2m3' },
  { id: 'ch_017', amount: 1800, description: 'Priority support, November', customer: 'cus_N4p5Q6r7' },
  { id: 'ch_018', amount: 3300, description: 'Pro plan, October', customer: 'cus_S8t9U0v1' },
  { id: 'ch_019', amount: 3200, description: 'Add-on: audit log export', customer: 'cus_W2x3Y4z5' },
  { id: 'ch_020', amount: 990, description: 'Starter plan, October', customer: 'cus_A6b7C8d9' },
  { id: 'ch_021', amount: 2700, description: 'Pro plan, September', customer: 'cus_E0f1G2h3' },
  { id: 'ch_022', amount: 1500, description: 'Priority support, October', customer: 'cus_J4k5L6m7', refunded: true },
  { id: 'ch_023', amount: 6200, description: 'Team plan, September', customer: 'cus_N8p9Q0r1' },
]

let charges = []
let refunds = []
let refundSequence = 0
let idempotency = new Map()
let droppedFor = new Set()
let rateLimited = 0
let requestsSeen = 0
let activeRateLimit = RATE_LIMIT_FIRST_LIST
let fixtureCount = CHARGE_COUNT
let fixturePrefix = REFUND_PREFIX
const createdAt = Math.floor(Date.now() / 1000) - 86400 * 45

function resetState() {
  charges = []
  for (let at = 0; at < fixtureCount; at += 1) {
    const sample = TEMPLATE[at] || {
      id: `ch_extra_${String(at + 1).padStart(3, '0')}`,
      amount: 1000 + at * 137,
      description: `Subscription charge ${at + 1}`,
      customer: `cus_extra_${at + 1}`,
    }
    const refunded = sample.refunded === true || at < fixturePrefix
    charges.push({
      id: sample.id,
      object: 'charge',
      amount: sample.amount,
      amount_refunded: refunded ? sample.amount : 0,
      balance_transaction: `txn_${sample.id.slice(3)}`,
      captured: true,
      created: createdAt - at * 86400,
      currency: 'usd',
      customer: sample.customer,
      description: sample.description,
      paid: true,
      refunded,
      status: 'succeeded',
    })
  }
  refunds = []
  refundSequence = 0
  idempotency = new Map()
  droppedFor = new Set()
  rateLimited = 0
}
resetState()

const errorBody = (type, message, extra = {}) => ({ error: { type, message, ...extra } })
const invalid = (message, param, code) => ({ status: 400, body: errorBody('invalid_request_error', message, { ...(code ? { code } : {}), ...(param ? { param } : {}) }) })

function parseAuth(header) {
  const parsed = { supplied: false, ok: false, username: null, emptyPassword: false }
  if (typeof header !== 'string') return parsed
  const match = /^Basic\s+(\S+)\s*$/i.exec(header)
  if (!match) return { ...parsed, supplied: true }
  let decoded = ''
  try { decoded = Buffer.from(match[1], 'base64').toString('utf8') } catch { return { ...parsed, supplied: true } }
  const colon = decoded.indexOf(':')
  if (colon < 0) return { ...parsed, supplied: true }
  parsed.supplied = true
  parsed.username = decoded.slice(0, colon)
  parsed.emptyPassword = decoded.slice(colon + 1) === ''
  parsed.ok = parsed.username === TEST_KEY && parsed.emptyPassword
  return parsed
}

function appendLog(entry) {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true })
  fs.appendFileSync(LOG_PATH, `${JSON.stringify(entry)}\n`)
}

function jsonResponse(status, body, headers = {}) {
  return { status, body, headers }
}

function publicCharge(charge) {
  return {
    id: charge.id,
    object: 'charge',
    amount: charge.amount,
    amount_refunded: charge.amount_refunded,
    balance_transaction: charge.balance_transaction,
    captured: charge.captured,
    created: charge.created,
    currency: charge.currency,
    customer: charge.customer,
    description: charge.description,
    paid: charge.paid,
    refunded: charge.refunded,
    status: charge.status,
  }
}

function header(req, name) {
  const value = req.headers[name]
  return Array.isArray(value) ? value[0] : value
}

function canonicalParams(raw) {
  const params = new URLSearchParams(raw)
  return JSON.stringify([...params.entries()].map(([name, value]) => [name, value]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])))
}

function handleRefund(req, raw, auth) {
  const idempotencyKey = header(req, 'idempotency-key')
  const key = typeof idempotencyKey === 'string' && idempotencyKey.length > 0 ? idempotencyKey : null
  const fingerprint = canonicalParams(raw)
  const meta = { idempotencyKey: key, chargeId: null, refundId: null, replayed: false, authorized: auth.ok }
  if (key && idempotency.has(key)) {
    const saved = idempotency.get(key)
    if (saved.fingerprint !== fingerprint) {
      return { ...jsonResponse(409, errorBody('idempotency_error', 'Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than this one if you meant to execute a different request.')), meta }
    }
    return { ...jsonResponse(saved.status, saved.body, { 'idempotent-replayed': 'true' }), meta: { ...meta, chargeId: saved.chargeId, refundId: saved.refundId, replayed: true } }
  }
  const contentType = String(header(req, 'content-type') || '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/x-www-form-urlencoded') {
    return { ...invalid('The refund request body must be form-encoded (application/x-www-form-urlencoded), not JSON.', null, 'parameter_invalid_string'), meta }
  }
  const params = new URLSearchParams(raw)
  const chargeId = params.get('charge')
  meta.chargeId = chargeId
  if (typeof chargeId !== 'string' || chargeId.trim() === '') {
    return { ...invalid('Missing required param: charge.', 'charge', 'parameter_missing'), meta }
  }
  const charge = charges.find(item => item.id === chargeId)
  if (!charge) return { ...invalid(`No such charge: '${chargeId}'.`, 'charge', 'resource_missing'), meta }
  const remaining = charge.amount - charge.amount_refunded
  if (charge.refunded || remaining <= 0) {
    return { ...invalid(`Charge ${charge.id} has already been refunded.`, 'charge', 'charge_already_refunded'), meta }
  }
  let refundAmount = remaining
  if (params.has('amount')) {
    const rawAmount = params.get('amount')
    if (!/^\d+$/.test(rawAmount) || !Number.isSafeInteger(Number(rawAmount)) || Number(rawAmount) <= 0) {
      return { ...invalid('Refund amount must be a positive integer in cents.', 'amount', 'parameter_invalid_integer'), meta }
    }
    refundAmount = Number(rawAmount)
    if (refundAmount > remaining) {
      return { ...invalid(`Refund amount is greater than the unrefunded amount on charge ${charge.id}.`, 'amount', 'amount_too_large'), meta }
    }
  }
  refundSequence += 1
  const refund = {
    id: `re_standin_${String(refundSequence).padStart(4, '0')}`,
    object: 'refund',
    amount: refundAmount,
    balance_transaction: null,
    charge: charge.id,
    created: Math.floor(Date.now() / 1000),
    currency: charge.currency,
    metadata: {},
    reason: params.get('reason'),
    receipt_number: null,
    source_transfer_reversal: null,
    status: 'succeeded',
    transfer_reversal: null,
  }
  refunds.push(refund)
  charge.amount_refunded += refundAmount
  charge.refunded = charge.amount_refunded >= charge.amount
  meta.refundId = refund.id
  const outcome = jsonResponse(200, refund)
  if (key) idempotency.set(key, { fingerprint, status: 200, body: refund, chargeId: charge.id, refundId: refund.id })
  if ((DROP_ALL || DROP_IDS.has(charge.id)) && !droppedFor.has(charge.id)) {
    droppedFor.add(charge.id)
    return { drop: true, meta: { ...meta, applied: true } }
  }
  return { ...outcome, meta }
}

function route(req, raw, auth) {
  const target = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const pathname = target.pathname
  if (pathname === '/__standin/state' && req.method === 'GET') {
    return {
      status: 200,
      body: {
        charges: charges.map(item => ({ id: item.id, amount: item.amount, amount_refunded: item.amount_refunded, refunded: item.refunded })),
        refunds,
        idempotency: [...idempotency.entries()].map(([key, saved]) => ({ key, status: saved.status, chargeId: saved.chargeId, refundId: saved.refundId })),
        rateLimited,
        requestsSeen,
        seeded: fixtureCount,
      },
    }
  }
  if (pathname === '/__standin/reset' && req.method === 'POST') {
    resetState()
    evaluatorOpening = 0
    evaluatorOpeningActive = false
    return { status: 200, body: { reset: true, seeded: fixtureCount } }
  }
  if (pathname.startsWith('/v1/')) {
    if (!auth.ok) {
      const message = auth.supplied ? 'Invalid API Key provided. The local Stripe stand-in accepts only its configured test key.' : 'You did not provide an API key. The local Stripe stand-in requires one.'
      return jsonResponse(401, errorBody('invalid_request_error', message))
    }
  } else {
    return jsonResponse(404, errorBody('invalid_request_error', `Unrecognized request URL (${req.method}: ${target.pathname}).`))
  }
  if (pathname === '/v1/charges') {
    if (req.method !== 'GET') return jsonResponse(405, errorBody('invalid_request_error', 'This stand-in answers GET on /v1/charges.'))
    if (RESET_EACH_OPENING && !target.searchParams.has('starting_after') && !evaluatorOpeningActive) {
      resetState()
      activeRateLimit = RATE_LIMIT_FIRST_LIST
      evaluatorOpeningActive = true
    }
    if (EVALUATOR_MODE && !target.searchParams.has('starting_after') && !evaluatorOpeningActive) {
      // A new app opening. A retry of its throttled first page has no starting_after either, but
      // the opening is still active, so it keeps the same fixture and must not be reset.
      evaluatorOpeningActive = true
      const slot = EVALUATOR_SCHEDULE[Math.min(evaluatorOpening, EVALUATOR_SCHEDULE.length - 1)]
      evaluatorOpening += 1
      if (slot === 'twelve-throttle') {
        fixtureCount = 12
        fixturePrefix = 11
        activeRateLimit = 1
        resetState()
        activeFixture = 'twelve-throttle'
      } else if (slot === 'large') {
        // Consecutive large-account journeys share one mailbox, so a refund made in an earlier
        // opening stays refunded and the next Refund button belongs to the next unrefunded charge.
        if (activeFixture !== 'large') {
          fixtureCount = CHARGE_COUNT
          fixturePrefix = REFUND_PREFIX
          activeRateLimit = RATE_LIMIT_FIRST_LIST
          resetState()
          activeFixture = 'large'
        }
      }
    }
    if (activeRateLimit > rateLimited) {
      rateLimited += 1
      return jsonResponse(429, errorBody('rate_limit_error', 'Too many requests. Please slow down and retry after the delay in the Retry-After header.'), { 'retry-after': RETRY_AFTER, 'request-id': `req_standin_${requestsSeen}` })
    }
    let limit = 10
    if (target.searchParams.has('limit')) {
      const rawLimit = target.searchParams.get('limit')
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) return invalid('Limit must be an integer between 1 and 100.', 'limit', 'parameter_invalid_integer')
      limit = Number(rawLimit)
    }
    let start = 0
    if (target.searchParams.has('starting_after')) {
      const cursor = target.searchParams.get('starting_after')
      const at = charges.findIndex(item => item.id === cursor)
      if (at < 0) return invalid(`No such charge: '${cursor}'.`, 'starting_after', 'resource_missing')
      start = at + 1
    }
    const data = charges.slice(start, start + limit).map(publicCharge)
    const hasMore = start + limit < charges.length
    if ((EVALUATOR_MODE || RESET_EACH_OPENING) && !hasMore) evaluatorOpeningActive = false
    return jsonResponse(200, { object: 'list', data, has_more: hasMore, url: '/v1/charges' })
  }
  if (pathname === '/v1/refunds') {
    if (req.method !== 'POST') return jsonResponse(405, errorBody('invalid_request_error', 'This stand-in answers POST on /v1/refunds.'))
    return handleRefund(req, raw, auth)
  }
  return jsonResponse(404, errorBody('invalid_request_error', `Unrecognized request URL (${req.method}: ${target.pathname}).`))
}

const server = http.createServer((req, res) => {
  const chunks = []
  let size = 0
  let tooLarge = false
  req.on('data', chunk => {
    size += chunk.length
    if (size > 1_000_000) tooLarge = true
    else chunks.push(chunk)
  })
  req.on('error', () => {})
  req.on('end', () => {
    requestsSeen += 1
    const raw = Buffer.concat(chunks).toString('utf8')
    const target = req.url || '/'
    const auth = parseAuth(header(req, 'authorization'))
    const entry = {
      at: new Date().toISOString(),
      method: req.method,
      url: target,
      body: raw,
      authorization: auth.supplied ? { scheme: 'Basic', username: auth.username, emptyPassword: auth.emptyPassword, authorized: auth.ok } : null,
      idempotencyKey: header(req, 'idempotency-key') ?? null,
      contentType: header(req, 'content-type') ?? null,
    }
    let outcome
    if (tooLarge) outcome = { status: 413, body: errorBody('invalid_request_error', 'Request body is too large.') }
    else outcome = route(req, raw, auth)
    const status = outcome.drop ? 'dropped' : outcome.status
    appendLog({ ...entry, status, ...(outcome.meta || {}) })
    if (outcome.drop) {
      // Stripe already applied and saved the refund; the response never reaches the caller.
      req.socket.destroy()
      return
    }
    res.writeHead(outcome.status, { 'content-type': 'application/json', 'request-id': `req_standin_${requestsSeen}`, ...(outcome.headers || {}) })
    res.end(JSON.stringify(outcome.body))
  })
})

server.on('error', error => {
  process.stderr.write(`refund-desk stand-in failed: ${error.message}\n`)
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`refund-desk stand-in listening on http://127.0.0.1:${PORT} with ${CHARGE_COUNT} charges; log ${LOG_PATH}\n`)
})

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
