/**
 * Refund Desk: every charge in a Stripe account as a row, with a refund of the remaining amount
 * on any charge that has not been refunded yet — previewed read-only first, and written only after
 * the user explicitly confirms that exact charge, currency and remaining amount.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the
 * agent calls the same `run` through the `refund_desk_run` tool, so both always agree.
 *
 * Stripe is spoken to directly over its REST API:
 *   GET  {baseUrl}/v1/charges   (cursor pagination: has_more, then starting_after the last id)
 *   POST {baseUrl}/v1/refunds   (form-encoded body `charge=<id>`; no amount means the remaining amount)
 * Every call authenticates with HTTP Basic: the secret `apiKey` as username and an empty password.
 * A preview and the confirmation check that precedes every write read charges with GET only.
 *
 * A charge keeps one deterministic Idempotency-Key for its full refund. It is sent on the first
 * attempt and on every retry, whether the retry follows a dropped connection inside this process or
 * a second press later. Stripe therefore records at most one refund for that charge. A retry after
 * a lost response receives Stripe's saved reply; a charge already refunded elsewhere gives Stripe's
 * `charge_already_refunded` error, which is reported as the refunded outcome it is.
 */
import { randomUUID } from 'node:crypto'
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'refund-desk'
export const inject = ['tools']
export const ROUTE = '/refund-desk/run'

/** The button the plan gives the screen: the operation is told that it was pressed. */
export const ACTIONS = ['Refund']

export const DEFAULT_BASE_URL = 'https://api.stripe.com'
export const MAX_PAGES = 10_000
/** Fetch attempts for a dropped or refused connection: the first try plus four retries. */
export const MAX_NETWORK_RETRIES = 4
/** Retries for an HTTP 429; Stripe's Retry-After is honoured on each one. */
export const MAX_RATE_LIMIT_RETRIES = 8
export const NETWORK_BACKOFF_MS = 200
export const RATE_LIMIT_BACKOFF_MS = 500
export const MAX_BACKOFF_MS = 30_000
export const MAX_ERROR_DETAIL = 300
/** The route accepts a JSON request body of at most this many UTF-8 bytes. */
export const MAX_REQUEST_BYTES = 2_000_000

/**
 * A refund that was sent but whose outcome is not a completed refund: Stripe may still be working
 * on it (`pending`), it may have failed (`failed`), or the reply did not prove what happened
 * (`unknown`). `run` rejects with one of these rather than returning the confirmation shape, so a
 * pending or unknown outcome can never be mistaken for `Refunded`.
 */
export class RefundOutcomeError extends Error {
  constructor(outcome, message, details = {}) {
    super(message)
    this.name = 'RefundOutcomeError'
    this.outcome = outcome
    if (details.chargeId !== undefined) this.chargeId = details.chargeId
    if (details.refundId !== undefined) this.refundId = details.refundId
    if (details.status !== undefined) this.status = details.status
  }
}

/** Settings the Harness validates and passes to `apply`. The key is never written in the bundle. */
export const Config = Schema.object({
  apiKey: Schema.string().role('secret').default('').description('Stripe secret key. It is sent as the username of HTTP Basic authentication with an empty password: read charges and create refunds need access to both.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Stripe API. Keep https://api.stripe.com for Stripe, or point it at a test server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The key from settings. A missing or unusable key is reported in words before any request. */
export function apiKeyOf(config = {}) {
  const key = textOf(config?.apiKey)
  if (!key) {
    throw new Error('No Stripe API key is set. Add your secret key to the `apiKey` setting under Plugins, then reopen Refund Desk.')
  }
  if (/\s|[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error('The `apiKey` setting contains spaces or control characters. Paste only the Stripe secret key into the `apiKey` setting under Plugins, then reopen Refund Desk.')
  }
  return key
}

/**
 * The Stripe API root from the `baseUrl` setting, without a trailing slash and without `/v1`.
 * The default is Stripe itself. A test server may be plain http; credentials in the address and
 * query strings are refused, so the key cannot leak somewhere unintended.
 */
export function apiRoot(config = {}) {
  const raw = textOf(config?.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://api.stripe.com, or the address of your test server, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://api.stripe.com.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your Stripe key in the `apiKey` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://api.stripe.com.')
  }
  let path = parsed.pathname.replace(/\/+$/, '')
  // Accept both https://api.stripe.com and https://api.stripe.com/v1 as the root, also behind a path prefix.
  if (path.endsWith('/v1')) path = path.slice(0, -3)
  return `${parsed.origin}${path}`
}

/**
 * The charges list address. No `limit` is sent, so Stripe uses its default page of 10; every page
 * after the first is named by `starting_after`, the id of the last charge on the previous page.
 */
export function chargesEndpoint(root, startingAfter = null) {
  const url = new URL(`${root}/v1/charges`)
  if (startingAfter !== null && startingAfter !== undefined) url.searchParams.set('starting_after', String(startingAfter))
  return url
}

export function refundsEndpoint(root) {
  return new URL(`${root}/v1/refunds`)
}

/** One stable key per charge and purpose. Every attempt to refund that charge in full uses it. */
export function idempotencyKeyFor(chargeId) {
  return `refund-desk-full-${chargeId}`
}

const headerValue = (headers, wanted) => {
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(wanted)
  const key = Object.keys(headers).find(name => name.toLowerCase() === wanted.toLowerCase())
  return key === undefined ? null : headers[key]
}

/**
 * How long Stripe asked us to wait, in milliseconds, from `Retry-After`: either delay-seconds or an
 * HTTP-date. Returns null when the header is absent or not a usable value.
 */
export function retryDelayMs(headers, now = Date.now()) {
  const raw = headerValue(headers, 'retry-after')
  if (raw === null || raw === undefined) return null
  const value = String(raw).trim()
  if (!value) return null
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value)
    return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : null
  }
  const when = Date.parse(value)
  return Number.isFinite(when) ? Math.max(0, when - now()) : null
}

/** Backoff for a dropped connection. */
export function networkBackoffMs(retryNumber) {
  return Math.min(MAX_BACKOFF_MS, NETWORK_BACKOFF_MS * 2 ** Math.max(0, retryNumber))
}

/** Backoff for a 429 that names no usable Retry-After. */
export function rateLimitBackoffMs(retryNumber) {
  return Math.min(MAX_BACKOFF_MS, RATE_LIMIT_BACKOFF_MS * 2 ** Math.max(0, retryNumber))
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const discard = async response => {
  try {
    if (typeof response?.arrayBuffer === 'function') await response.arrayBuffer()
    else if (typeof response?.text === 'function') await response.text()
  } catch { /* the status is what matters */ }
}

const failureCode = cause => {
  const code = cause?.cause?.code ?? cause?.code ?? cause?.cause?.name ?? cause?.name
  return typeof code === 'string' && code ? ` (${code})` : ''
}

const networkFailure = (url, cause, purpose, chargeId) => {
  const where = `Could not reach Stripe at ${url.origin}${failureCode(cause)}.`
  if (purpose === 'refund') {
    return new RefundOutcomeError('unknown', `${where} Check your network connection and the \`baseUrl\` setting. The refund outcome${chargeId ? ` for ${chargeId}` : ''} is unknown: the refund was not confirmed; press Refund again to retry safely. The same Idempotency-Key is reused, so the charge cannot be refunded twice.`, { chargeId })
  }
  return new Error(`${where} Check your network connection and the \`baseUrl\` setting, then try again.`)
}

/**
 * One Stripe request with Basic auth from settings, retried safely:
 *  - a thrown fetch (connection reset, refused, dropped) is repeated with the identical method,
 *    headers and body, so a refund keeps its Idempotency-Key and Stripe cannot apply it twice;
 *  - HTTP 429 waits what Retry-After names, or backs off exponentially when it names nothing.
 * Any other HTTP reply is returned to the caller to interpret.
 */
export async function stripeRequest(url, options = {}) {
  const {
    method = 'GET',
    apiKey,
    body,
    idempotencyKey,
    purpose = 'list',
    chargeId = '',
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    now = () => Date.now(),
  } = options
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Stripe cannot be reached.')
  const address = url instanceof URL ? url : new URL(String(url))
  const headers = {
    Authorization: `Basic ${Buffer.from(`${apiKey}:`, 'utf8').toString('base64')}`,
    Accept: 'application/json',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded'
  if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey
  const init = { method, headers }
  if (body !== undefined) init.body = body

  let networkRetries = 0
  let rateRetries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(address.href, init)
    } catch (cause) {
      if (networkRetries >= MAX_NETWORK_RETRIES) throw networkFailure(address, cause, purpose, chargeId)
      const wait = networkBackoffMs(networkRetries)
      networkRetries += 1
      await sleep(wait)
      continue
    }
    if (response.status !== 429) return response
    if (rateRetries >= MAX_RATE_LIMIT_RETRIES) {
      await discard(response)
      const throttled = `Stripe is still rate-limiting requests (HTTP 429) after ${MAX_RATE_LIMIT_RETRIES} retries.`
      if (purpose === 'refund') {
        throw new RefundOutcomeError('unknown', `${throttled} The refund outcome${chargeId ? ` for ${chargeId}` : ''} is unknown: the refund was not confirmed; press Refund again to retry safely. The same Idempotency-Key is reused, so the charge cannot be refunded twice. Wait a moment before trying again.`, { chargeId })
      }
      throw new Error(`${throttled} Wait a moment, then try again.`)
    }
    const named = retryDelayMs(response.headers, now)
    const wait = named === null ? rateLimitBackoffMs(rateRetries) : named
    await discard(response)
    rateRetries += 1
    await sleep(wait)
  }
}

/** Read Stripe's error object (if any) from a refused reply without letting the body escape. */
async function failureOf(response) {
  let payload = null
  try {
    const text = await response.text()
    if (text) {
      try { payload = JSON.parse(text) } catch { payload = null }
    }
  } catch { payload = null }
  const error = payload !== null && typeof payload === 'object' ? payload.error : null
  return {
    status: response.status,
    type: textOf(error?.type),
    code: textOf(error?.code),
    message: textOf(error?.message).slice(0, MAX_ERROR_DETAIL),
    declineCode: textOf(error?.decline_code),
  }
}

const DETAILED = ['api_error', 'card_error', 'idempotency_error', 'invalid_request_error']

/** A non-successful Stripe reply as an error in the user's terms. The key is never echoed. */
export function stripeFailure(details, operation = 'list', chargeId = '') {
  const { status, code, message } = details
  if (status === 401) {
    return new Error('Stripe refused the API key (HTTP 401). Check the `apiKey` setting under Plugins, then reopen Refund Desk.')
  }
  if (status === 403) {
    if (operation === 'refund') {
      return new Error('Stripe refused permission to create this refund (HTTP 403). Check that the API key in the `apiKey` setting under Plugins can read charges and create refunds, then try again.')
    }
    return new Error('Stripe refused access to the charges (HTTP 403). Check that the API key in the `apiKey` setting under Plugins can read charges and create refunds, then try again.')
  }
  if (status === 429) {
    return new Error('Stripe is rate-limiting requests (HTTP 429). Wait a moment, then try again.')
  }
  const reason = [code, message].filter(Boolean).join(': ')
  if (operation === 'refund') {
    if (status === 409) {
      return new Error(`Stripe reported an idempotency conflict while refunding ${chargeId} (HTTP 409)${reason ? `: ${reason}` : ''}. The charge was not marked as refunded; reopen Refund Desk to check its status.`)
    }
    if (status >= 500) {
      return new RefundOutcomeError('unknown', `Stripe answered with an error while refunding ${chargeId} (HTTP ${status})${reason ? `: ${reason}` : ''}. The refund outcome is unknown, and the charge was not marked as refunded. Press Refund again to retry safely: the same Idempotency-Key is reused, so the refund cannot be applied twice.`, { chargeId, status: String(status) })
    }
    return new Error(`Stripe refused the refund for ${chargeId} (HTTP ${status})${reason ? `: ${reason}` : ''}. The charge was not marked as refunded; try again.`)
  }
  if (status === 404) {
    return new Error('Stripe could not find the charges list at the configured `baseUrl` (HTTP 404). Check the `baseUrl` setting under Plugins; it should usually be https://api.stripe.com.')
  }
  const phrase = message && !DETAILED.includes(details.type) ? message : reason
  return new Error(`Stripe answered with HTTP ${status} while reading charges${phrase ? ` (${phrase})` : ''}. No charges were listed; try again${status >= 500 ? ' in a little while' : ''}.`)
}

const chargeIdsIn = text => String(text).match(/\b(?:ch|py)_[A-Za-z0-9_]+/g) ?? []

/**
 * Stripe's `charge_already_refunded` error means the requested charge is already refunded in full.
 * Only the exact error code counts: prose in the message is never read as an outcome. If the
 * message names a charge, it must be the charge we asked about rather than a different one.
 */
const isAlreadyRefundedFor = (details, chargeId) => {
  if (details.code !== 'charge_already_refunded') return false
  const mentioned = chargeIdsIn(details.message)
  return mentioned.length === 0 || mentioned.includes(chargeId)
}

/**
 * Stripe's minor-unit rules, written out here instead of guessed from a locale table. Recent
 * ICU/CLDR data reports zero fraction digits for many currencies Stripe charges in hundredths
 * (COP, HUF, IDR and others), and sources disagree about ISK and UGX. A currency is formatted only
 * when its Stripe minor unit is known below; any other currency is refused rather than guessed.
 */
const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
/** Stripe treats these currencies as having three minor-unit digits. */
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])
/** Everything else Refund Desk can format uses Stripe's usual two minor-unit digits. */
const TWO_DECIMAL_CURRENCIES = new Set(`
  AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD
  CAD CDF CHF CNY COP CRC CUC CUP CVE CZK
  DKK DOP DZD
  EGP ERN ETB EUR
  FJD FKP
  GBP GEL GHS GIP GMD GTQ GYD
  HKD HNL HRK HTG HUF
  IDR ILS INR IRR
  JMD
  KES KGS KHR KPW KYD KZT
  LAK LBP LKR LRD LSL
  MAD MDL MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN
  NAD NGN NIO NOK NPR NZD
  PAB PEN PGK PHP PKR PLN
  QAR
  RON RSD RUB
  SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL
  THB TJS TMT TOP TRY TTD TWD TZS
  UAH USD UYU UZS
  VED VES
  WST
  XCD XCG
  YER
  ZAR ZMW ZWG ZWL
`.trim().split(/\s+/))
/**
 * Currencies whose minor unit Refund Desk does not handle: ISK and UGX disagree between the
 * locale data this runtime uses and Stripe's own minor-unit rules. They are refused everywhere,
 * including in a listing, so no amount is ever shown in the wrong unit.
 */
export const UNSUPPORTED_CURRENCIES = new Set(['ISK', 'UGX'])
const SUPPORTED_CURRENCIES = new Set([...ZERO_DECIMAL_CURRENCIES, ...THREE_DECIMAL_CURRENCIES, ...TWO_DECIMAL_CURRENCIES])
const currencyFormats = new Map()

/** A Stripe currency code as lowercase ISO letters, or a TypeError naming what is wrong or refused. */
export function normalizeCurrency(currency) {
  if (typeof currency !== 'string') throw new TypeError('A currency must be a three-letter ISO currency code such as "usd" or "eur".')
  const code = currency.trim().toLowerCase()
  if (!/^[a-z]{3}$/.test(code)) throw new TypeError('A currency must be a three-letter ISO currency code such as "usd" or "eur".')
  const upper = code.toUpperCase()
  if (UNSUPPORTED_CURRENCIES.has(upper)) {
    throw new TypeError(`Currency "${code}" is not supported for amounts: its minor unit cannot be determined without guessing, so Refund Desk refuses it.`)
  }
  if (!SUPPORTED_CURRENCIES.has(upper)) throw new TypeError(`"${code}" is not a supported ISO currency code.`)
  return code
}

function currencyFormat(code) {
  let entry = currencyFormats.get(code)
  if (entry) return entry
  const upper = code.toUpperCase()
  const digits = ZERO_DECIMAL_CURRENCIES.has(upper) ? 0 : THREE_DECIMAL_CURRENCIES.has(upper) ? 3 : 2
  const formatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: upper,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  entry = { formatter, scale: 10 ** digits }
  currencyFormats.set(code, entry)
  return entry
}

/**
 * Stripe's integer minor units as money in the charge's own currency: 4500 USD is "$45.00",
 * 4500 EUR is "€45.00", and 4500 JPY (no minor unit) is "¥4,500". USD is only the default when no
 * currency is given; a charge's row always passes the currency Stripe sent with it. A currency
 * whose Stripe minor unit is not known here (ISK and UGX, or anything not listed above) is refused.
 */
export function formatAmount(cents, currency = 'usd') {
  if (!Number.isSafeInteger(cents)) throw new TypeError('A charge amount must be a whole, safe integer number of cents or other minor units.')
  const code = normalizeCurrency(currency)
  const { formatter, scale } = currencyFormat(code)
  return formatter.format(cents / scale)
}

/** Stripe's `refunded` flag means refunded in full; amount_refunded catches a full refund without it. */
export function isRefunded(charge) {
  if (charge?.refunded === true) return true
  const amount = charge?.amount
  const refunded = charge?.amount_refunded
  return Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(refunded) && refunded >= amount
}

/**
 * How much of a validated charge is already refunded and how much remains, in Stripe's integer
 * minor units. A missing amount_refunded means nothing has been refunded yet; a malformed one is
 * refused rather than treated as zero.
 */
function refundFactsOf(charge, amount) {
  const raw = charge?.amount_refunded
  let refundedAmount = 0
  if (raw !== undefined && raw !== null) {
    if (!Number.isSafeInteger(raw) || raw < 0) throw malformedCharge('amount_refunded is not a whole, non-negative number of minor units')
    refundedAmount = raw
  }
  if (refundedAmount > amount) throw malformedCharge('amount_refunded is greater than the charge amount')
  const remaining = amount - refundedAmount
  const refunded = charge?.refunded === true || (amount > 0 && remaining <= 0)
  return { refundedAmount, remaining, refunded }
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} ${count === 1 ? 'charge' : 'charges'}`
}

const malformedCharge = detail => new Error(`Stripe sent a charge in an unexpected shape (${detail}). No charges were listed; try again.`)

/**
 * One Stripe charge as the row the screen draws and the tool reads, headed by the plan's words.
 * `customer` is already an id in Stripe's reply (we never expand it); an expanded object, if a
 * server sends one anyway, is reduced to its id. Nothing customer-specific is requested.
 */
function chargeDetails(charge) {
  if (charge === null || typeof charge !== 'object' || Array.isArray(charge)) throw malformedCharge('not an object')
  const id = textOf(charge.id)
  if (!id) throw malformedCharge('missing charge id')
  if (!Number.isSafeInteger(charge.amount)) throw malformedCharge('amount is not a whole number of cents')
  if (typeof charge.currency !== 'string' || !charge.currency.trim()) throw malformedCharge('missing currency')
  let currency
  try {
    currency = normalizeCurrency(charge.currency)
  } catch (error) {
    if (error?.message?.includes('is not supported for amounts')) throw malformedCharge(error.message)
    throw malformedCharge('currency is not a supported three-letter code')
  }
  let facts
  try {
    facts = refundFactsOf(charge, charge.amount)
  } catch (error) {
    if (error?.message?.startsWith('Stripe sent a charge')) throw error
    throw malformedCharge(error.message)
  }
  const description = textOf(charge.description) || 'No description'
  let customer = 'No customer'
  if (typeof charge.customer === 'string' && textOf(charge.customer)) customer = textOf(charge.customer)
  else if (charge.customer !== null && typeof charge.customer === 'object' && textOf(charge.customer?.id)) customer = textOf(charge.customer.id)
  const refunded = facts.refunded
  return {
    facts,
    row: {
    id,
    Description: description,
    'Customer ID': customer,
    Amount: formatAmount(charge.amount, currency),
    Status: refunded ? 'Refunded' : 'Not refunded',
    refunded,
    currency,
    },
  }
}

/**
 * One Stripe charge as the row the screen draws and the tool reads, headed by the plan's words.
 * The row keeps its original columns; remaining amounts for a refund are read through a preview.
 */
export function chargeToRow(charge) {
  return chargeDetails(charge).row
}

/**
 * Every charge in the account, newest first as Stripe lists them, following every page. A page
 * that fails or has an unexpected shape fails the whole reading: a partial list is never returned
 * as if it were the account. `deps` (fetch, sleep, now) lets tests supply stand-ins.
 */
async function fetchCharges(config = {}, deps = {}) {
  const apiKey = apiKeyOf(config)
  const root = apiRoot(config)
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Stripe cannot be reached.')
  const wire = { apiKey, fetchImpl, sleep: deps.sleep ?? defaultSleep, now: deps.now ?? (() => Date.now()), purpose: 'list' }

  const charges = []
  const seenCursors = new Set()
  let cursor = null
  let pages = 0
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error('Stripe kept reporting more pages of charges than expected. No charges were listed; try again later.')
    const candidate = chargesEndpoint(root, cursor)
    const response = await stripeRequest(candidate, { method: 'GET', ...wire })
    if (!response.ok) throw stripeFailure(await failureOf(response), 'list')
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error('Stripe sent a reply that could not be read as JSON while reading charges. No charges were listed; try again.')
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.data)) {
      throw new Error('Stripe sent an unexpected reply while listing charges (expected a list with a data array). No charges were listed; try again.')
    }
    charges.push(...payload.data)
    if (payload.has_more !== true) break
    const last = payload.data.at(-1)
    const next = textOf(last?.id)
    if (!next) throw new Error('Stripe said there are more charges but did not include the last charge id needed to read the next page. No charges were listed; try again.')
    if (seenCursors.has(next)) throw new Error('Stripe repeated a pagination cursor while listing charges. No charges were listed; try again later.')
    seenCursors.add(next)
    cursor = next
  }
  return charges
}

/** The public listing: the same rows as before, validated in full before any row is returned. */
export async function listCharges(config = {}, deps = {}) {
  return (await fetchCharges(config, deps)).map(chargeToRow)
}

// Two refund requests for the same charge arriving at once share one wire request and one reply.
const inFlightRefunds = new Map()

const pendingRefundError = (chargeId, refundId, status) => new RefundOutcomeError(
  'pending',
  `Refund for ${chargeId} is pending at Stripe (refund status: ${status}${refundId ? `, refund id: ${refundId}` : ''}). It has not succeeded, so the charge was not marked as refunded. Check again later; pressing Refund again reuses the same Idempotency-Key.`,
  { chargeId, refundId, status },
)

const unknownRefundError = (chargeId, reason, details = {}) => new RefundOutcomeError(
  'unknown',
  `Stripe's reply did not confirm the refund for ${chargeId} (${reason}). The refund outcome is unknown, and the charge was not marked as refunded. Press Refund again to check safely: the same Idempotency-Key is reused, so the refund cannot be applied twice.`,
  { chargeId, ...details },
)

async function requestRefund(chargeId, config, deps) {
  const apiKey = apiKeyOf(config)
  const url = refundsEndpoint(apiRoot(config))
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Stripe cannot be reached.')
  const body = new URLSearchParams({ charge: chargeId }).toString()
  const response = await stripeRequest(url, {
    method: 'POST',
    apiKey,
    body,
    idempotencyKey: idempotencyKeyFor(chargeId),
    purpose: 'refund',
    chargeId,
    fetchImpl,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? (() => Date.now()),
  })
  if (!response.ok) {
    const details = await failureOf(response)
    // Another route already refunded it in full (for example the key outlived Stripe's 24-hour
    // idempotency window): the money was returned once, and the row should say so.
    if (details.status === 400 && isAlreadyRefundedFor(details, chargeId)) {
      return { id: chargeId, refundId: '', alreadyRefunded: true }
    }
    throw stripeFailure(details, 'refund', chargeId)
  }
  // A 2xx only confirms the refund when its body proves it: a readable refund object with its own
  // id, for this exact charge, whose status is `succeeded`. Anything less is reported as unknown,
  // and a refund Stripe says is still pending is reported as pending, never as refunded.
  let text
  try {
    text = await response.text()
  } catch {
    throw unknownRefundError(chargeId, 'the reply body could not be read')
  }
  if (typeof text !== 'string' || !text.trim()) throw unknownRefundError(chargeId, 'the reply was empty')
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw unknownRefundError(chargeId, 'the reply was not valid JSON')
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw unknownRefundError(chargeId, 'the reply was not a refund object')
  if (payload.object === 'error') {
    const failed = payload.error ?? payload
    throw stripeFailure({ status: response.status, type: textOf(failed.type), code: textOf(failed.code), message: textOf(failed.message).slice(0, MAX_ERROR_DETAIL) }, 'refund', chargeId)
  }
  if (payload.object !== 'refund') throw unknownRefundError(chargeId, 'the reply was not a refund object')
  const refundId = typeof payload.id === 'string' ? payload.id.trim() : ''
  if (!refundId || !/^[A-Za-z0-9_]+$/.test(refundId) || refundId.includes(apiKey)) throw unknownRefundError(chargeId, 'the refund id was missing or unreadable')
  if (payload.charge !== chargeId) throw unknownRefundError(chargeId, 'the refund does not name the requested charge', { refundId })
  const rawStatus = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : ''
  if (rawStatus === 'succeeded') return { id: chargeId, refundId, alreadyRefunded: false }
  if (rawStatus === 'pending' || rawStatus === 'requires_action') throw pendingRefundError(chargeId, refundId, rawStatus)
  if (rawStatus === 'failed' || rawStatus === 'canceled' || rawStatus === 'cancelled') {
    throw new RefundOutcomeError('failed', `Stripe did not complete the refund for ${chargeId} (refund status: ${rawStatus}). The charge was not marked as refunded; try again.`, { chargeId, refundId, status: rawStatus })
  }
  const safeStatus = /^[a-z_]{1,32}$/.test(rawStatus) ? rawStatus : ''
  throw unknownRefundError(chargeId, safeStatus ? `unrecognized refund status "${safeStatus}"` : 'the refund status was missing or unreadable', { refundId, status: safeStatus })
}

const chargeIdError = 'The chargeId must be a single charge id string, such as "ch_123".'

/** Validate a charge id locally, before any request, with the wording the app has always used. */
function normalizedChargeId(chargeId) {
  if (typeof chargeId !== 'string') throw new Error('The chargeId must be a single charge id string, such as "ch_123".')
  const id = chargeId.trim()
  if (!id) throw new Error('No charge was chosen for a refund. Pass action "refund" with one chargeId from a listing, then try again.')
  if (/[\u0000-\u001f\u007f]/.test(id)) throw new Error('That charge id contains control characters, so it cannot be refunded.')
  if (/\s/.test(id)) throw new Error('That charge id contains whitespace, so it cannot be refunded.')
  return id
}

// A preview is scoped to the originating host surface and account. The code
// identifies the preview. Only the host can authorize a write against it.
const previews = new Map()
const previewLifetime = 5 * 60_000
const screen = Symbol('refund-desk screen')

function issuePreview(config, deps, chargeId, currency, remaining) {
  const now = Date.now()
  for (const [code, preview] of previews) {
    if (preview.expires <= now) previews.delete(code)
  }
  const code = randomUUID()
  previews.set(code, {
    chargeId, currency, remaining, root: apiRoot(config), apiKey: apiKeyOf(config),
    scope: deps.scope, expires: now + previewLifetime,
  })
  return code
}

const minorUnitsOf = (currency, amount) => `${amount} minor units of ${currency.toUpperCase()}`

async function accountDetails(config, deps) {
  return (await fetchCharges(config, deps)).map(chargeDetails)
}

function nothingToRefundError(details, action) {
  const { facts, row } = details
  const currency = row.currency
  const upper = currency.toUpperCase()
  if (facts.refunded) {
    const returned = formatAmount(facts.refundedAmount, currency)
    return new Error(`Charge ${row.id} has already been refunded in full (${returned} ${upper} refunded of ${row.Amount} ${upper}). There is nothing left to refund, so no refund was ${action}.`)
  }
  return new Error(`Charge ${row.id} has no remaining amount to refund (${formatAmount(0, currency)} ${upper}). No refund was ${action}.`)
}

/**
 * Read the charge as it stands now and describe the exact refund it would get, without writing.
 * The answer carries the remaining amount in Stripe's integer minor units and formatted in the
 * charge's own currency, the currency code, the charge id and the confirmation code that a later
 * `refund` must present. An already refunded charge, a zero-remaining charge or a charge that is
 * not in the account gets no code: there is nothing safe to confirm.
 */
export async function previewRefund(chargeId, config = {}, deps = {}) {
  const id = normalizedChargeId(chargeId)
  apiKeyOf(config)
  apiRoot(config)
  const details = await accountDetails(config, deps)
  const found = details.find(item => item.row.id === id)
  if (!found) throw new Error(`Charge ${id} was not found in this Stripe account, so no refund was previewed or sent. Reload the charges and choose a charge from the list.`)
  const { facts, row } = found
  const currency = row.currency
  const upper = currency.toUpperCase()
  if (facts.refunded || facts.remaining <= 0) throw nothingToRefundError(found, 'previewed')
  const remainingAmount = formatAmount(facts.remaining, currency)
  const token = issuePreview(config, deps, id, currency, facts.remaining)
  const prior = facts.refundedAmount > 0
    ? ` The original charge was ${row.Amount} ${upper}; ${formatAmount(facts.refundedAmount, currency)} ${upper} has already been refunded, leaving ${remainingAmount} ${upper}.`
    : ''
  const summary = `Refund preview for charge ${id}: ${remainingAmount} ${upper} (currency ${currency}, ${minorUnitsOf(currency, facts.remaining)}) is the exact remaining amount a full refund would return.${prior} No refund has been sent. Show the user the charge id ${id}, the currency ${upper} and the remaining amount ${remainingAmount} ${upper}, then ask for their explicit confirmation. Only if the user confirms, call again with action "refund", chargeId "${id}" and confirmation "${token}" exactly as returned here.`
  return {
    summary,
    chargeId: id,
    currency,
    remaining: facts.remaining,
    remainingMinorUnits: facts.remaining,
    remainingAmount,
    confirmation: token,
    requiresConfirmation: true,
  }
}

const confirmationRequired = id => new Error(`Refund for ${id} was not attempted because it has not been confirmed. Preview the refund first (action "preview" with chargeId "${id}"), show the user the charge id, currency and exact remaining amount, and ask for their explicit confirmation. Only then pass action "refund", the same chargeId and the confirmation code the preview returned. No refund has been sent.`)

/**
 * Refund one charge in full with an idempotent POST, only after an explicit confirmation that
 * matches the charge as it stands now. The charge is read again first: its id, currency and exact
 * remaining amount must match the single-use preview held by the host. A missing,
 * invented, stale or mismatched confirmation is refused before any write request. No `amount` is
 * sent: Stripe then returns all of the charge that has not been refunded yet. Only a validated
 * `succeeded` refund for this charge resolves; pending, failed and unknown outcomes reject with a
 * RefundOutcomeError or Error.
 */
export async function refundCharge(chargeId, confirmation, config = {}, deps = {}) {
  const id = normalizedChargeId(chargeId)
  // Validate both settings before joining an in-flight request or touching the network.
  const apiKey = apiKeyOf(config)
  const root = apiRoot(config)
  if (confirmation === undefined || confirmation === null || (typeof confirmation === 'string' && confirmation.trim() === '')) {
    throw confirmationRequired(id)
  }
  if (typeof confirmation !== 'string') {
    throw new Error('The confirmation must be the exact confirmation code returned by a refund preview for this charge. No refund has been sent.')
  }
  const given = confirmation.trim()
  const preview = previews.get(given)
  if (!preview || preview.expires <= Date.now() || preview.scope !== deps.scope ||
      preview.chargeId !== id || preview.root !== root || preview.apiKey !== apiKey) {
    throw new Error(`The confirmation does not match charge ${id} as it stands now. No refund was sent. Request a fresh preview.`)
  }
  // Claim synchronously before any await. A retry, cancellation or failed read
  // requires a new preview and decision. Retries inside requestRefund share a key.
  previews.delete(given)
  const details = await accountDetails(config, deps)
  const found = details.find(item => item.row.id === id)
  if (!found) throw new Error(`Charge ${id} was not found in this Stripe account, so no refund was sent. Reload the charges and choose a charge from the list.`)
  const { facts, row } = found
  const currency = row.currency
  const upper = currency.toUpperCase()
  if (facts.refunded || facts.remaining <= 0) throw nothingToRefundError(found, 'sent')
  if (preview.currency !== currency || preview.remaining !== facts.remaining) {
    throw new Error(`The confirmation does not match charge ${id} as it stands now: the charge id, currency and exact remaining amount must match the refund preview the user confirmed (${formatAmount(facts.remaining, currency)} ${upper} remains). No refund was sent. Preview the refund again, show the user the current charge id, currency and remaining amount, and ask for their explicit confirmation.`)
  }
  const target = { chargeId: id, currency: upper, remaining: facts.remaining, remainingAmount: formatAmount(facts.remaining, currency) }
  if ((await deps.approve?.(target)) !== true) throw confirmationRequired(id)
  if (preview.expires <= Date.now()) throw confirmationRequired(id)
  const key = `${root}\u0000${apiKey}\u0000${id}`
  const running = inFlightRefunds.get(key)
  if (running) return running
  const work = requestRefund(id, config, deps).finally(() => { inFlightRefunds.delete(key) })
  inFlightRefunds.set(key, work)
  return work
}

const notAnAction = action => new Error(`"${String(action).slice(0, 80)}" is not one of ${ACTIONS.join(', ')}, nor listing the charges. Valid actions are "list" (or none), "preview" with one chargeId, and "refund" with a chargeId and its matching confirmation code.`)

/**
 * Read the input the screen, the tool and direct callers share. Listing is the default only when no
 * charge or confirmation is mentioned. A preview needs the explicit action `preview` plus exactly
 * one string `chargeId`; a refund needs the explicit action `refund`, that `chargeId` and the
 * matching string `confirmation` returned by a preview. A bare chargeId, a list with a chargeId or
 * confirmation, a preview with a confirmation, an alias such as `id`, any extra field (an `amount`,
 * say) and any non-string value are refused before a request could be sent.
 */
function actionOf(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Refund Desk expects an input object with an optional action and chargeId.')
  }
  const unexpected = Object.keys(input).filter(field => field !== 'action' && field !== 'chargeId' && field !== 'confirmation')
  if (unexpected.length) {
    throw new Error(`Unexpected input field${unexpected.length === 1 ? '' : 's'}: ${unexpected.map(name => `"${String(name).slice(0, 60)}"`).join(', ')}. Refund Desk accepts only "action", "chargeId" and, for a confirmed refund, "confirmation"; name the charge with "chargeId", not another field.`)
  }
  const rawAction = input.action
  const rawCharge = input.chargeId
  const rawConfirmation = input.confirmation
  const blankString = value => typeof value === 'string' && value.trim() === ''
  const actionGiven = rawAction !== undefined && rawAction !== null && !blankString(rawAction)
  const chargeGiven = rawCharge !== undefined && rawCharge !== null && !blankString(rawCharge)
  const confirmationGiven = rawConfirmation !== undefined && rawConfirmation !== null && !blankString(rawConfirmation)
  if (!actionGiven) {
    if (confirmationGiven && !chargeGiven) {
      throw new Error('A confirmation was given without an explicit action, so the request is ambiguous and no refund was attempted. Preview the refund with action "preview" and a chargeId, then confirm with action "refund", that chargeId and the confirmation code the preview returned.')
    }
    if (chargeGiven) {
      throw new Error('A chargeId was given without an explicit action, so the request is ambiguous and no refund was attempted. Pass action "preview" with that chargeId to preview a refund, pass action "refund" with it and the matching confirmation to refund it in full, or leave chargeId out to list charges.')
    }
    return { action: 'list' }
  }
  if (typeof rawAction !== 'string') throw notAnAction(rawAction)
  const requested = rawAction.trim().toLowerCase()
  if (requested === 'list') {
    if (chargeGiven) {
      throw new Error('Ambiguous input: action "list" cannot be combined with a chargeId. Leave chargeId out to list charges, or pass action "refund" with one chargeId to refund it in full.')
    }
    if (confirmationGiven) {
      throw new Error('Ambiguous input: action "list" cannot be combined with a confirmation. Leave confirmation out to list charges.')
    }
    return { action: 'list' }
  }
  if (requested === 'preview') {
    if (confirmationGiven) {
      throw new Error('Ambiguous input: action "preview" does not take a confirmation. A confirmation code is only passed with action "refund", after the preview.')
    }
    if (rawCharge === undefined || rawCharge === null) throw new Error('No charge was chosen for a refund preview. Pass action "preview" with one chargeId from a listing, then try again.')
    if (typeof rawCharge !== 'string') throw new Error(chargeIdError)
    const id = rawCharge.trim()
    if (!id) throw new Error('No charge was chosen for a refund preview. Pass action "preview" with one chargeId from a listing, then try again.')
    if (/[\u0000-\u001f\u007f]/.test(id)) throw new Error('That charge id contains control characters, so it cannot be refunded.')
    if (/\s/.test(id)) throw new Error('That charge id contains whitespace, so it cannot be refunded.')
    return { action: 'preview', chargeId: id }
  }
  if (requested !== 'refund') throw notAnAction(rawAction.trim())
  if (rawCharge === undefined || rawCharge === null) throw new Error('No charge was chosen for a refund. Pass action "refund" with one chargeId from a listing, then try again.')
  if (typeof rawCharge !== 'string') throw new Error(chargeIdError)
  const id = rawCharge.trim()
  if (!id) throw new Error('No charge was chosen for a refund. Pass action "refund" with one chargeId from a listing, then try again.')
  if (/[\u0000-\u001f\u007f]/.test(id)) throw new Error('That charge id contains control characters, so it cannot be refunded.')
  if (/\s/.test(id)) throw new Error('That charge id contains whitespace, so it cannot be refunded.')
  return { action: 'refund', chargeId: id, confirmation: rawConfirmation }
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const request = actionOf(input)
  if (request.action === 'preview') return previewRefund(request.chargeId, config, deps)
  if (request.action === 'refund') {
    const refunded = await refundCharge(request.chargeId, request.confirmation, config, deps)
    return {
      summary: `Refunded ${refunded.id} in full.${refunded.alreadyRefunded ? ' Stripe reported that it was already refunded, so no second refund was made.' : ''}`,
      refundedId: refunded.id,
      refundId: refunded.refundId,
      alreadyRefunded: refunded.alreadyRefunded,
    }
  }
  const rows = await listCharges(config, deps)
  return { summary: summaryFor(rows.length), rows }
}

/** The answer the agent reads: the count first, then one line per charge with its id and status. */
export function agentText(result) {
  if (result.refundedId) return result.summary
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`- ${row.id}: ${row.Description} — Customer ID: ${row['Customer ID']} — ${row.Amount} — ${row.Status}`)
  }
  return lines.join('\n')
}

/**
 * Read a request body as raw bytes. Chunks are never decoded one by one: a multi-byte UTF-8
 * character may be split across any two chunks, so decoding waits until every byte is in. The
 * limit is counted on bytes received, not on JavaScript string length, so multibyte text cannot
 * slip past it. Returns null when the body is larger than `limit`.
 */
async function readBodyBytes(req, limit) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    let buffer
    if (typeof chunk === 'string') buffer = Buffer.from(chunk, 'utf8')
    else if (Buffer.isBuffer(chunk)) buffer = chunk
    else if (chunk instanceof Uint8Array) buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    else if (chunk === undefined || chunk === null) continue
    else buffer = Buffer.from(String(chunk), 'utf8')
    bytes += buffer.byteLength
    if (bytes > limit) return null
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, bytes)
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, config = Config({}), deps = {}) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    const bytes = await readBodyBytes(req, MAX_REQUEST_BYTES)
    if (bytes === null) return reply(413, { error: 'the request is too large' })
    let body
    try {
      body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return reply(400, { error: 'The request was not readable as UTF-8 JSON.' })
    }
    let sent
    try {
      sent = JSON.parse(body || '{}')
    } catch {
      return reply(400, { error: 'The request was not readable as JSON.' })
    }
    if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) {
      return reply(400, { error: 'The request body must be a JSON object.' })
    }
    // The screen sends its decision separately from the preview. A normal
    // request carrying only the preview code cannot authorize a refund.
    const approve = () => req.headers?.['x-refund-decision'] === 'confirm' &&
      (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
    reply(200, await run(sent, config, { ...deps, scope: screen, approve }))
  } catch (error) {
    const body = { error: String(error?.message ?? error) }
    if (typeof error?.outcome === 'string') body.outcome = error.outcome
    reply(400, body)
  }
}

async function approveRefund(ctx, exec, target) {
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask || exec.signal?.aborted) return false
  const id = randomUUID()
  const label = 'Confirm refund'
  const { answers } = await questions.ask({
    agent: exec.agent, signal: exec.signal,
    questions: [{
      id, header: 'Refund Desk',
      question: `Refund ${target.remainingAmount} ${target.currency} (${target.remaining} minor units) for charge ${target.chargeId}?`,
      options: [{ label: 'Cancel' }, { label }],
    }],
  })
  const answer = answers?.find(item => item.id === id)
  return !exec.signal?.aborted && answer?.selected?.length === 1 && answer.selected[0] === label && !answer.custom?.trim()
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'refund_desk_run',
    description: 'Work with the Stripe account configured for Refund Desk. With no action, or action "list", it reads every page of charges and lists them as rows with each charge id, description, customer id, amount formatted in the charge\'s own currency, and whether it is already refunded; the summary is "N charges". Refunding is a write that requires the user\'s explicit confirmation. First call with action "preview" (any letter case) and one chargeId: a preview writes nothing, and returns the charge id, the currency code, the exact remaining amount in minor units and formatted in the charge\'s own currency, and a confirmation code. Show the user those exact details and ask the user to confirm before doing anything else. Only if the user explicitly confirms, call again with action "refund": to refund one unrefunded charge in full, you must pass both action "refund" (any letter case) and its chargeId explicitly, plus the matching confirmation code exactly as the preview returned it. Never invent a confirmation code or pass one the user did not confirm. The Harness asks the user directly before each write. A cancelled or unavailable approval stops the refund. A refund without a confirmation, with a code that does not match the charge as it stands now, or with a stale code for a different charge id, currency or remaining amount is refused before any write; a bare chargeId, action "list" with a chargeId or confirmation, action "preview" with a confirmation, an alias such as "id", extra fields or a non-string chargeId are refused before any request. The refund is idempotent and the answer says "Refunded <chargeId> in full." only when Stripe confirms a succeeded refund for that charge; pending and unknown outcomes are reported separately and never as refunded. Do not use for any other Stripe resource.',
    parameters: {
      action: { type: 'string', description: 'Optional. "list" (or leave out, with no chargeId or confirmation) to list every charge; "preview" (any letter case) with one chargeId to read the exact remaining amount, currency and charge id and get a confirmation code without writing; "refund" (any letter case) with that same chargeId and the matching confirmation code to refund the remaining amount in full. A chargeId without an explicit action is refused.' },
      chargeId: { type: 'string', description: 'Optional. The one Stripe charge id (ch_...) from a refund_desk_run listing, for action "preview" or "refund". Leave it out to list.' },
      confirmation: { type: 'string', description: 'Required for action "refund": the exact confirmation code returned by a "preview" of the same charge, passed only after showing the user the charge id, currency and exact remaining amount and receiving the user\'s explicit confirmation. Never invent it, reuse it for another charge, or send a refund without it.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` carries the
      // columns the screen draws and the charge id the tool can pass back.
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          refundedId: { type: 'string' },
          refundId: { type: 'string' },
          alreadyRefunded: { type: 'boolean' },
          outcome: { type: 'string' },
          // A refund preview: read-only, with the exact target the user is asked to confirm.
          chargeId: { type: 'string' },
          currency: { type: 'string' },
          remaining: { type: 'integer' },
          remainingMinorUnits: { type: 'integer' },
          remainingAmount: { type: 'string' },
          confirmation: { type: 'string' },
          requiresConfirmation: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args, exec = {}) {
      try {
        return await run(args ?? {}, config, {
          scope: exec.agent ?? ctx,
          approve: target => approveRefund(ctx, exec, target),
        })
      } catch (error) {
        // Return a refusal in words the model can act on, with the same output shape. A pending,
        // failed or unknown refund keeps its outcome so it is not read as a completed refund.
        const result = { summary: String(error?.message ?? error), rows: [] }
        if (typeof error?.outcome === 'string') result.outcome = error.outcome
        return result
      }
    },
  })), 'refund-desk.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'refund-desk.route')
  })
}
