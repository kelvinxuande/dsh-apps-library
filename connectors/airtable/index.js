/**
 * Airtable: read every Stock record from one Airtable base through the Web API list-records
 * operation. Read-only: the connector only sends GET requests.
 *
 * The read follows each opaque `offset` until a reply has none, asks for 100 records per page,
 * serializes reads per connector instance, spaces request starts to stay within Airtable's five
 * requests per second per base, and waits out HTTP 429 by Retry-After before resending the same
 * page. Any failure rejects the whole read; no partial record list is returned.
 *
 * The personal access token lives in dsh's credential store under CREDENTIAL. A trial may pass
 * it as the `token` setting instead. It is never written in a bundle file or returned to a page.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'airtable'
export const inject = ['tools']

/** The name the personal access token is stored under in dsh's credential store. */
export const CREDENTIAL = 'AIRTABLE_PERSONAL_ACCESS_TOKEN'
export const ROUTE = '/airtable/credential'

/** Airtable's real API origin. A trial points baseUrl at a local stand-in instead. */
export const DEFAULT_BASE_URL = 'https://api.airtable.com'
export const TABLE = 'Stock'
export const PAGE_SIZE = 100

/** About 205 ms between request starts keeps a single reader under five requests a second. */
export const MIN_REQUEST_INTERVAL_MS = 205
/** Timer slack added on top of every Retry-After wait, so a retry never arrives early. */
export const RETRY_SLACK_MS = 25
/** Used when a 429 carries no readable Retry-After header. */
export const FALLBACK_RETRY_MS = 1000
/** At most this many 429 retries for one page in one call. */
export const MAX_RATE_LIMIT_RETRIES = 20

export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('For a trial only: a personal access token given here is used in place of the saved one. Leave it empty in use and save the token in the Airtable form on the Plugins page.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Airtable API origin. Leave the default unless you are pointing at a test server.'),
  baseId: Schema.string().default('').description('The Airtable base ID that holds the Stock table, such as appXXXXXXXXXXXXXX.'),
})

/** The credential for one call: the trial's setting when given, else what the user saved. Undefined when there is none. */
export async function keyOf(ctx, config) {
  const given = String(config?.token ?? '').trim()
  if (given) return given
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  return String(hit?.value ?? '').trim() || undefined
}

export const NO_TOKEN = 'No Airtable personal access token is saved. Open Plugins, choose Airtable, and save your token in the form on its page.'
export const REFUSED_TOKEN = 'Airtable refused the personal access token (HTTP 401). Check the token setting for the Airtable connector under Plugins.'
const DENIED_ACCESS = 'Airtable denied access (HTTP 403). Check that the token setting for the Airtable connector under Plugins has data.records:read access to this base.'

function redact(text, token) {
  let out = String(text ?? '')
  if (token) out = out.split(token).join('[redacted]')
  return out
}

function headerValue(headers, name) {
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : headers[key]
}

/**
 * Retry-After is either delta-seconds (whole or decimal) or an HTTP-date. Returns milliseconds
 * to wait, rounded up so the wait is never shorter than requested, or undefined when absent or
 * unreadable. A date in the past needs no wait beyond the timer slack the caller adds.
 */
export function retryAfterMs(value, now = Date.now()) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text)
    if (!Number.isFinite(seconds)) return undefined
    return Math.ceil(seconds * 1000)
  }
  // An HTTP-date, in the preferred IMF-fixdate form or either obsolete form. Requiring the
  // shape keeps arbitrary strings that Date.parse happens to accept from becoming a date.
  const months = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec'
  const days = 'Mon|Tue|Wed|Thu|Fri|Sat|Sun'
  const fullDays = 'Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday'
  const httpDate = new RegExp(
    `^(?:(?:${days}), \\d{1,2} (?:${months}) \\d{4} \\d{2}:\\d{2}:\\d{2} GMT|(?:${fullDays}), \\d{2}-(?:${months})-\\d{2} \\d{2}:\\d{2}:\\d{2} GMT|(?:${days}) (?:${months}) [ \\d]\\d \\d{2}:\\d{2}:\\d{2} \\d{4})$`,
    'i',
  )
  if (!httpDate.test(text)) return undefined
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return undefined
  return Math.max(0, at - now)
}

/**
 * The list-records address for one base and table. baseUrl is an origin (or a test address with
 * a path prefix); a trailing /v0 is accepted and not repeated. baseId is required.
 */
export function recordsEndpoint(baseUrl = DEFAULT_BASE_URL, baseId, table = TABLE) {
  const raw = String(baseUrl ?? '').trim() || DEFAULT_BASE_URL
  const trimmed = raw.replace(/\/+$/, '')
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Airtable baseUrl is not a valid http(s) address: ' + raw.slice(0, 160))
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Airtable baseUrl must start with https:// (or http:// for a local test server).')
  }
  const id = String(baseId ?? '').trim()
  if (!id) {
    throw new Error('Airtable baseId is missing. Set baseId to the ID of your Airtable base that holds the Stock table.')
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  const prefix = /\/v0$/i.test(path) ? path : path + '/v0'
  return parsed.origin + prefix + '/' + encodeURIComponent(id) + '/' + encodeURIComponent(table)
}

const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * One connector instance's request pacing state. Whole reads run one at a time through run(), so
 * only one request is in flight for this instance. beforeRequest() spaces request starts,
 * including retries and the first request of a following read.
 */
export class RequestPacer {
  constructor({ now = () => Date.now(), sleep = sleepFor, minIntervalMs = MIN_REQUEST_INTERVAL_MS, slackMs = RETRY_SLACK_MS, fallbackRetryMs = FALLBACK_RETRY_MS, maxRateLimitRetries = MAX_RATE_LIMIT_RETRIES } = {}) {
    this.now = now
    this.sleep = sleep
    this.minIntervalMs = minIntervalMs
    this.slackMs = slackMs
    this.fallbackRetryMs = fallbackRetryMs
    this.maxRateLimitRetries = maxRateLimitRetries
    this.tail = Promise.resolve()
    this.lastStart = null
  }

  /** Queue one whole read behind every earlier call on this instance. */
  run(task) {
    const result = this.tail.then(task, task)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  /** Wait until this instance may start its next request, then record that start. */
  async beforeRequest() {
    if (this.lastStart !== null) {
      const elapsed = this.now() - this.lastStart
      const wait = this.minIntervalMs - elapsed
      if (wait > 0) await this.sleep(wait)
    }
    this.lastStart = this.now()
  }
}

function errorDetail(raw, token) {
  let text = ''
  try {
    const parsed = JSON.parse(raw)
    const error = parsed?.error
    if (typeof error === 'string') text = error
    else if (error && typeof error === 'object') {
      const type = typeof error.type === 'string' ? error.type : ''
      const message = typeof error.message === 'string' ? error.message : ''
      text = type && message ? type + ': ' + message : type || message
    }
  } catch { /* a non-JSON error body still has its status */ }
  if (!text) text = String(raw ?? '').trim()
  return redact(text, token).slice(0, 300)
}

function failureFor(status, raw, baseId, token) {
  if (status === 401) return REFUSED_TOKEN
  if (status === 403) return DENIED_ACCESS
  if (status === 404) return `Airtable could not find base "${baseId}" or its Stock table (HTTP 404). Check the baseId setting for the Airtable connector under Plugins.`
  const detail = errorDetail(raw, token)
  return `Airtable answered HTTP ${status}${detail ? ': ' + detail : ''}`
}

/**
 * List every record in the Stock table, following opaque offsets until the last page.
 * Any failure on any page rejects the whole read; no partial list is returned.
 */
export async function listStockRecords(options = {}) {
  const { token, baseUrl = DEFAULT_BASE_URL, baseId, fetch: doFetch = fetch } = options
  const accessToken = typeof token === 'string' ? token.trim() : ''
  if (!accessToken) throw new Error(NO_TOKEN)
  const endpoint = recordsEndpoint(baseUrl, baseId, TABLE)
  const pacer = options.pacer ?? new RequestPacer({ now: options.now, sleep: options.sleep })
  return pacer.run(() => readAllPages({ accessToken, endpoint, baseId, doFetch, pacer }))
}

async function readAllPages({ accessToken, endpoint, baseId, doFetch, pacer }) {
  const records = []
  const seenOffsets = new Set()
  let offset = null
  let pages = 0

  for (;;) {
    let page = null
    let rateLimitRetries = 0

    for (;;) {
      const url = new URL(endpoint)
      url.searchParams.set('pageSize', String(PAGE_SIZE))
      if (offset !== null) url.searchParams.set('offset', offset)

      await pacer.beforeRequest()
      let response
      try {
        response = await doFetch(url.toString(), {
          method: 'GET',
          headers: {
            Authorization: 'Bearer ' + accessToken,
            Accept: 'application/json',
          },
        })
      } catch (error) {
        throw new Error('Could not reach Airtable: ' + redact(error?.message ?? error, accessToken))
      }

      const status = Number(response?.status)
      if (status === 429) {
        if (rateLimitRetries >= pacer.maxRateLimitRetries) {
          throw new Error(`Airtable kept rate limiting the Stock read (HTTP 429) after ${rateLimitRetries} retries. Nothing was returned; try again later.`)
        }
        const retryAfter = retryAfterMs(headerValue(response?.headers, 'Retry-After'), pacer.now())
        await pacer.sleep((retryAfter ?? pacer.fallbackRetryMs) + pacer.slackMs)
        rateLimitRetries++
        continue
      }

      let raw
      try { raw = await response.text() } catch (error) {
        throw new Error('Could not read Airtable\'s reply: ' + redact(error?.message ?? error, accessToken))
      }
      if (!(status >= 200 && status < 300)) throw new Error(failureFor(status, raw, baseId, accessToken))

      let body
      try { body = JSON.parse(raw) } catch {
        throw new Error(`Airtable returned a malformed reply: the HTTP ${status} response was not JSON.`)
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.records)) {
        throw new Error('Airtable returned a malformed page: records is missing or not a list.')
      }
      for (const record of body.records) {
        if (!record || typeof record !== 'object' || Array.isArray(record) || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) {
          throw new Error('Airtable returned a malformed record: every record needs a fields object.')
        }
      }
      if (body.offset !== undefined && (typeof body.offset !== 'string' || body.offset.length === 0)) {
        throw new Error('Airtable returned a malformed page: offset must be a non-empty string when present.')
      }
      page = { records: body.records, offset: body.offset }
      break
    }

    records.push(...page.records)
    pages++

    if (page.offset !== undefined) {
      if (seenOffsets.has(page.offset)) {
        throw new Error('Airtable repeated an offset while reading Stock; stopped instead of reading the same page twice.')
      }
      seenOffsets.add(page.offset)
      offset = page.offset
      continue
    }
    break
  }

  return { count: records.length, pages, records }
}

/** Plain digits, no thousands separator: 137 parts, 1 part, 0 parts. */
export function countLabel(count) {
  return String(count) + ' ' + (count === 1 ? 'part' : 'parts')
}

/** The readable text the connector tool returns: the count, pages, and every raw record's fields. */
export function formatStock(result) {
  const lines = [`${countLabel(result.count)} in ${result.pages} ${result.pages === 1 ? 'page' : 'pages'} of Stock`]
  for (const record of result.records) {
    const id = typeof record?.id === 'string' ? record.id + ' | ' : ''
    lines.push(id + JSON.stringify(record?.fields ?? {}))
  }
  return lines.join('\n')
}

/** The name an app of this build asks for: `ctx.inject(['airtable'], …)`. */
export const SERVICE = 'airtable'

export function apply(ctx, config) {
  const settings = config ?? {}
  const pacing = new RequestPacer()
  // Read the token at each call, so a token the user has just saved or changed is the one used.
  const read = async () => listStockRecords({
    token: await keyOf(ctx, settings),
    baseUrl: settings.baseUrl || DEFAULT_BASE_URL,
    baseId: settings.baseId,
    pacer: pacing,
  })

  // The same operation the tool uses, for the Inventory app through ctx.inject(['airtable'], …).
  ctx.provide(SERVICE, { listStockRecords: read })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'airtable_list_stock_records',
    description: 'Read every record in the Stock table of the connected Airtable base through the Airtable connector. Returns the number of records and pages plus each raw record (id, createdTime and fields such as Name, Quantity and Done). Reads every opaque-offset page and waits out rate limits. Airtable omits an unticked Done checkbox, so an absent Done means not done; Quantity 0 is kept as zero. Read-only; takes no arguments.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          pages: { type: 'integer' },
          records: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatStock(value) }],
    },
    async execute() {
      return read()
    },
  })), 'airtable.tool')

  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server and no page, so the route is optional: the tool still works there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'airtable.credential-route')
  })
}

/**
 * The route the form calls. GET says whether a token is saved (never the token); POST saves one;
 * DELETE removes it. A request must carry JSON, which a page of another origin cannot send
 * without the browser asking first.
 */
export function credentialRoute(ctx) {
  return async function handle(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      const store = ctx.get?.('credentials')
      if (!store) return reply(503, { error: 'This Harness has no credential store.' })
      if (req.method === 'GET') {
        const info = await store.describe(CREDENTIAL)
        return reply(200, { saved: Boolean(info?.configured) })
      }
      if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return reply(415, { error: 'send JSON' })
      if (req.method === 'DELETE') {
        await store.unset(CREDENTIAL)
        return reply(200, { saved: false })
      }
      if (req.method !== 'POST') return reply(405, { error: 'use GET, POST or DELETE' })
      // dsh-apps request reader v2
      const parts = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (received > 20_000) return reply(413, { error: 'the token is too long' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      const value = String(JSON.parse(body || '{}').value ?? '').trim()
      if (!value) return reply(400, { error: 'Enter the personal access token first.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}
