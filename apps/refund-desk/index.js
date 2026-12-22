/**
 * Refund Desk: every charge in a Stripe account as a row, with a full refund on any charge that
 * has not been refunded yet.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the
 * agent calls the same `run` through the `refund_desk_run` tool, so both always agree.
 *
 * Stripe is spoken to directly over its REST API:
 *   GET  {baseUrl}/v1/charges   (cursor pagination: has_more, then starting_after the last id)
 *   POST {baseUrl}/v1/refunds   (form-encoded body `charge=<id>`; no amount means the full refund)
 * Every call authenticates with HTTP Basic: the secret `apiKey` as username and an empty password.
 *
 * A charge keeps one deterministic Idempotency-Key for its full refund. It is sent on the first
 * attempt and on every retry, whether the retry follows a dropped connection inside this process or
 * a second press later. Stripe therefore records at most one refund for that charge. A retry after
 * a lost response receives Stripe's saved reply; a charge already refunded elsewhere gives Stripe's
 * `charge_already_refunded` error, which is reported as the refunded outcome it is.
 */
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

const networkFailure = (url, cause, purpose) => {
  const where = `Could not reach Stripe at ${url.origin}${failureCode(cause)}.`
  if (purpose === 'refund') {
    return new Error(`${where} Check your network connection and the \`baseUrl\` setting. The refund was not confirmed; press Refund again to retry safely. The same Idempotency-Key is reused, so the charge cannot be refunded twice.`)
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
      if (networkRetries >= MAX_NETWORK_RETRIES) throw networkFailure(address, cause, purpose)
      const wait = networkBackoffMs(networkRetries)
      networkRetries += 1
      await sleep(wait)
      continue
    }
    if (response.status !== 429) return response
    if (rateRetries >= MAX_RATE_LIMIT_RETRIES) {
      await discard(response)
      throw new Error(`Stripe is still rate-limiting requests (HTTP 429) after ${MAX_RATE_LIMIT_RETRIES} retries. Wait a moment, then try again.`)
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
    return new Error(`Stripe refused the refund for ${chargeId} (HTTP ${status})${reason ? `: ${reason}` : ''}. The charge was not marked as refunded; try again.`)
  }
  if (status === 404) {
    return new Error('Stripe could not find the charges list at the configured `baseUrl` (HTTP 404). Check the `baseUrl` setting under Plugins; it should usually be https://api.stripe.com.')
  }
  const phrase = message && !DETAILED.includes(details.type) ? message : reason
  return new Error(`Stripe answered with HTTP ${status} while reading charges${phrase ? ` (${phrase})` : ''}. No charges were listed; try again${status >= 500 ? ' in a little while' : ''}.`)
}

const isAlreadyRefundedError = details =>
  details.code === 'charge_already_refunded' || /already(?:\s+been)?\s+refunded/i.test(details.message)

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** Cents as dollars and cents for the screen: 4500 is "$45.00". Integer cents stay exact. */
export function formatAmount(cents) {
  if (!Number.isSafeInteger(cents)) throw new TypeError('A charge amount must be an integer number of cents.')
  return usd.format(cents / 100)
}

/** Stripe's `refunded` flag means refunded in full; amount_refunded catches a full refund without it. */
export function isRefunded(charge) {
  if (charge?.refunded === true) return true
  const amount = charge?.amount
  const refunded = charge?.amount_refunded
  return Number.isSafeInteger(amount) && amount > 0 && Number.isSafeInteger(refunded) && refunded >= amount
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
export function chargeToRow(charge) {
  if (charge === null || typeof charge !== 'object' || Array.isArray(charge)) throw malformedCharge('not an object')
  const id = textOf(charge.id)
  if (!id) throw malformedCharge('missing charge id')
  if (!Number.isSafeInteger(charge.amount)) throw malformedCharge('amount is not a whole number of cents')
  const description = textOf(charge.description) || 'No description'
  let customer = 'No customer'
  if (typeof charge.customer === 'string' && textOf(charge.customer)) customer = textOf(charge.customer)
  else if (charge.customer !== null && typeof charge.customer === 'object' && textOf(charge.customer?.id)) customer = textOf(charge.customer.id)
  const refunded = isRefunded(charge)
  return {
    id,
    Description: description,
    'Customer ID': customer,
    Amount: formatAmount(charge.amount),
    Status: refunded ? 'Refunded' : 'Not refunded',
    refunded,
  }
}

/**
 * Every charge in the account, newest first as Stripe lists them, following every page. A page
 * that fails or has an unexpected shape fails the whole reading: a partial list is never returned
 * as if it were the account. `deps` (fetch, sleep, now) lets tests supply stand-ins.
 */
export async function listCharges(config = {}, deps = {}) {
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
  return charges.map(chargeToRow)
}

// Two refund requests for the same charge arriving at once share one wire request and one reply.
const inFlightRefunds = new Map()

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
    fetchImpl,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? (() => Date.now()),
  })
  if (!response.ok) {
    const details = await failureOf(response)
    // Another route already refunded it in full (for example the key outlived Stripe's 24-hour
    // idempotency window): the money was returned once, and the row should say so.
    if (details.status === 400 && isAlreadyRefundedError(details)) {
      return { id: chargeId, refundId: '', alreadyRefunded: true }
    }
    throw stripeFailure(details, 'refund', chargeId)
  }
  let payload = null
  try {
    const text = await response.text()
    if (text) payload = JSON.parse(text)
  } catch { payload = null }
  if (payload !== null && typeof payload === 'object') {
    if (payload.object === 'error') {
      const failed = payload.error ?? payload
      throw stripeFailure({ status: response.status, type: textOf(failed.type), code: textOf(failed.code), message: textOf(failed.message).slice(0, MAX_ERROR_DETAIL) }, 'refund', chargeId)
    }
    if (['failed', 'canceled', 'cancelled'].includes(payload.status)) {
      throw new Error(`Stripe did not complete the refund for ${chargeId} (refund status: ${payload.status}). The charge was not marked as refunded; try again.`)
    }
  }
  return { id: chargeId, refundId: textOf(payload?.id), alreadyRefunded: false }
}

/**
 * Refund one charge in full with an idempotent POST. No `amount` is sent: Stripe then returns all
 * of the charge that has not been refunded yet. Only a successful reply resolves.
 */
export async function refundCharge(chargeId, config = {}, deps = {}) {
  const id = textOf(chargeId)
  if (!id) throw new Error('No charge was chosen for a refund. List the charges first, then press Refund on one of the rows.')
  if (/[\u0000-\u001f\u007f]/.test(id)) throw new Error('That charge id contains control characters, so it cannot be refunded.')
  // Validate both settings before joining an in-flight request or touching the network.
  const apiKey = apiKeyOf(config)
  const root = apiRoot(config)
  const key = `${root}\u0000${apiKey}\u0000${id}`
  const running = inFlightRefunds.get(key)
  if (running) return running
  const work = requestRefund(id, config, deps).finally(() => { inFlightRefunds.delete(key) })
  inFlightRefunds.set(key, work)
  return work
}

/** The one action the screen can send, or the listing that opening the screen asks for. */
function actionOf(input) {
  const action = input?.action
  const chargeId = textOf(input?.chargeId ?? input?.id)
  if (action === undefined || action === null || action === '') return chargeId ? 'Refund' : 'list'
  const requested = typeof action === 'string' ? action.trim().toLowerCase() : ''
  if (requested === 'list') return 'list'
  if (requested === 'refund') return 'Refund'
  throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}, nor listing the charges.`)
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const action = actionOf(input)
  if (action === 'Refund') {
    const refunded = await refundCharge(input?.chargeId ?? input?.id, config, deps)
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

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, config = Config({}), deps = {}) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    let body = ''
    for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) return reply(413, { error: 'the request is too large' }) }
    let sent
    try {
      sent = JSON.parse(body || '{}')
    } catch {
      return reply(400, { error: 'The request was not readable as JSON.' })
    }
    reply(200, await run({ ...sent }, config, deps))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'refund_desk_run',
    description: 'Work with the Stripe account configured for Refund Desk. With no action, or action "list", it reads every page of charges and lists them as rows with each charge id, description, customer id, amount in dollars and cents, and whether it is already refunded; the summary is "N charges". To refund one unrefunded charge in full, pass action "Refund" with its chargeId; the refund is idempotent and the answer says "Refunded <chargeId> in full." Do not use for any other Stripe resource.',
    parameters: {
      action: { type: 'string', description: 'Optional. "list" (or leave out, with no chargeId) to list every charge; "Refund" with a chargeId to refund that one charge in full.' },
      chargeId: { type: 'string', description: 'Optional. The Stripe charge id (ch_...) from a refund_desk_run listing, for action "Refund". Leave it out to list.' },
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
        },
      },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      try {
        return await run({ ...(args ?? {}) }, config)
      } catch (error) {
        // Return a refusal in words the model can act on, with the same output shape.
        return { summary: String(error?.message ?? error), rows: [] }
      }
    },
  })), 'refund-desk.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'refund-desk.route')
  })
}
