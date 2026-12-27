/**
 * Receipt Filer: the unread Gmail messages that carry attachments, newest first, with the sender's
 * email address, the subject and when each message arrived.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the agent
 * calls the same `run` through the `receipt_filer` tool, so both see the same rows and count.
 *
 * Gmail's messages.list returns only ids (and thread ids), one page at a time, and only for the
 * search in `q`. We follow every nextPageToken, then fetch each listed id separately with
 * format=metadata and only the From and Subject headers. No request asks for a full message, raw
 * bytes, html or an attachment, and nothing from a message body is read or shown. Arrival time is
 * internalDate, never a Date header. Nothing is returned or shown unless the whole read succeeds.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'receipt-filer'
export const inject = ['tools']
export const ROUTE = '/receipt-filer/run'

export const DEFAULT_BASE_URL = 'https://gmail.googleapis.com/gmail/v1'
export const QUERY = 'is:unread has:attachment'
export const PAGE_SIZE = 500
export const MAX_RETRIES = 3
export const MAX_WAIT_MS = 60_000
export const RETRY_BASE_MS = 500
const MAX_PAGES = 10_000

/** The exact wording shown when Gmail refuses the token; it names the setting to fix. */
export const TOKEN_REFUSED = 'Gmail refused the access token (HTTP 401). Check that the `token` setting under Plugins holds a current OAuth access token with the gmail.readonly scope, then try again.'

/** Settings the Harness validates and passes to `apply`. No credential is written in the bundle. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('A current Gmail OAuth 2.0 access token with the gmail.readonly scope. It is sent only to the configured baseUrl as a Bearer token.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Gmail API. Keep https://gmail.googleapis.com/gmail/v1 for Gmail, or give the address of a compatible test server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The token from settings. A missing or unusable token is reported in words without calling Gmail. */
export function tokenOf(config = {}) {
  const token = textOf(config.token)
  if (!token) {
    throw new Error('No Gmail access token is set. Save a current OAuth access token with the gmail.readonly scope in the `token` setting under Plugins (select Receipt Filer), then try again. Nothing was listed.')
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new Error('The Gmail access token in the `token` setting under Plugins is not usable: it must be a single line with no spaces or control characters. Save a current OAuth access token with the gmail.readonly scope, then try again. Nothing was listed.')
  }
  return token
}

/**
 * The messages collection address(es) to try for this `baseUrl`, in order.
 * The real API base ends in /gmail/v1, so its collection is /gmail/v1/users/me/messages. A test
 * server may be given as that base, as a full .../messages address, as a prefix, or as a bare origin.
 */
export function receiptsEndpoints(config = {}) {
  const raw = textOf(config.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://gmail.googleapis.com/gmail/v1, or the address of your test server, then try again. Nothing was listed.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://gmail.googleapis.com/gmail/v1.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your access token in the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://gmail.googleapis.com/gmail/v1.')
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  let paths
  if (/\/users\/me\/messages$/i.test(path) || /\/messages$/i.test(path)) paths = [path]
  else if (/\/users\/me$/i.test(path)) paths = [`${path}/messages`]
  else if (/\/gmail\/v1$/i.test(path)) paths = [`${path}/users/me/messages`]
  else paths = [`${path}/users/me/messages`, `${path}/gmail/v1/users/me/messages`]
  return paths.map(ending => new URL(`${parsed.origin}${ending}`))
}

/** One messages.list page: the same search on every page, with the opaque page token when there is one. */
export function listUrl(endpoint, pageToken) {
  const url = new URL(endpoint.href)
  const params = url.searchParams
  params.set('q', QUERY)
  params.set('maxResults', String(PAGE_SIZE))
  if (pageToken) params.set('pageToken', pageToken)
  return url
}

/** One messages.get for headers only: metadata format, asking for exactly From and Subject. */
export function messageUrl(endpoint, id) {
  const url = new URL(`${endpoint.href.replace(/\/+$/, '')}/${encodeURIComponent(id)}`)
  url.searchParams.set('format', 'metadata')
  url.searchParams.append('metadataHeaders', 'From')
  url.searchParams.append('metadataHeaders', 'Subject')
  return url
}

const malformedList = detail => new Error(`Gmail sent an unexpected reply while listing messages (${detail}). Nothing was listed; try again.`)

/** Read a messages.list reply, which carries ids and a page token, never the message contents. */
export function listPageFrom(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw malformedList('not an object')
  const messages = body.messages === undefined ? [] : body.messages
  if (!Array.isArray(messages)) throw malformedList('expected a list of messages')
  const ids = messages.map(item => {
    if (item === null || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || item.id.trim() === '') {
      throw malformedList('a listed message has no readable id')
    }
    return item.id
  })
  const nextPageToken = body.nextPageToken
  if (nextPageToken !== undefined && nextPageToken !== null && typeof nextPageToken !== 'string') {
    throw malformedList('a next-page token was not text')
  }
  return { ids, nextPageToken: typeof nextPageToken === 'string' && nextPageToken !== '' ? nextPageToken : null }
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
})

/** An arrival time from Gmail's internalDate (epoch milliseconds), or a clear failure. */
export function arrivalOf(value) {
  let ms
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) ms = Number(value.trim())
  else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ms = value
  if (ms === undefined || !Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
    throw new Error('Gmail sent a message without a readable arrival time. Nothing was listed; try again.')
  }
  return ms
}

/** A readable arrival date and time in UTC, such as "Dec 19, 2026, 9:41:07 PM UTC". */
export function formatArrival(ms) {
  return DATE_FORMAT.format(new Date(ms))
}

/** Decode RFC 2047 encoded words (B or Q) so a subject in a non-ASCII charset is shown as text. */
function decodeBytes(bytes, charset) {
  const raw = String(charset ?? '').toLowerCase().replace(/^\*.*$/, '')
  const aliases = { 'utf8': 'utf-8', 'utf-8': 'utf-8', 'us-ascii': 'utf-8', 'ascii': 'utf-8', 'iso-8859-1': 'windows-1252', 'latin1': 'windows-1252', 'windows-1252': 'windows-1252' }
  const label = aliases[raw] ?? raw
  try {
    return new TextDecoder(label).decode(Uint8Array.from(bytes))
  } catch {
    return null
  }
}

function qBytes(text) {
  const bytes = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '_') bytes.push(0x20)
    else if (ch === '=' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      const code = ch.codePointAt(0)
      if (code < 0x80) bytes.push(code)
      else for (const byte of new TextEncoder().encode(ch)) bytes.push(byte)
    }
  }
  return bytes
}

export function decodeHeaderWords(value) {
  const raw = String(value ?? '').replace(/\r?\n[ \t]+/g, ' ')
  // Whitespace between two adjacent encoded words is not part of the text (RFC 2047, section 6.2).
  const joined = raw.replace(/(\?=)[ \t]+(=\?)/g, '$1$2')
  return joined.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset, encoding, encoded) => {
    let bytes
    if (encoding.toUpperCase() === 'B') bytes = [...Buffer.from(encoded.replace(/\s+/g, ''), 'base64')]
    else bytes = qBytes(encoded)
    const decoded = decodeBytes(bytes, charset)
    return decoded === null ? whole : decoded
  })
}

/** The first header with this name, ignoring case. Other headers are never read. */
function headerValue(headers, wanted) {
  for (const header of headers) {
    if (header === null || typeof header !== 'object' || Array.isArray(header)) continue
    if (typeof header.name === 'string' && header.name.trim().toLowerCase() === wanted) {
      return typeof header.value === 'string' ? header.value : ''
    }
  }
  return ''
}

/**
 * The sender's email address. A From header such as `"Acme Billing" <billing@acme.test>` becomes
 * `billing@acme.test`; a bare address stays as it came. No readable address becomes Unknown sender.
 */
export function senderAddress(from) {
  const raw = decodeHeaderWords(from).replace(/\s+/g, ' ').trim()
  if (!raw) return 'Unknown sender'
  const angled = [...raw.matchAll(/<([^<>]+)>/g)].map(match => match[1].trim()).filter(Boolean)
  if (angled.length) return angled[angled.length - 1]
  const address = raw.match(/[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/)
  return address ? address[0] : 'Unknown sender'
}

/** The subject as readable text, or "(No subject)" when the header is missing or empty. */
export function readableSubject(subject) {
  const text = decodeHeaderWords(subject).replace(/\s+/g, ' ').trim()
  return text || '(No subject)'
}

/**
 * One metadata message as an internal receipt. Only internalDate and the From and Subject headers
 * are read; extra headers, snippets and any other fields in the reply are ignored.
 */
export function receiptFrom(message) {
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('Gmail sent a message in an unexpected shape. Nothing was listed; try again.')
  }
  const payload = message.payload
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Gmail sent a message without its headers. Nothing was listed; try again.')
  }
  const headers = payload.headers === undefined ? [] : payload.headers
  if (!Array.isArray(headers)) {
    throw new Error('Gmail sent a message whose headers could not be read. Nothing was listed; try again.')
  }
  const arrivalMs = arrivalOf(message.internalDate)
  return {
    arrivalMs,
    Sender: senderAddress(headerValue(headers, 'from')),
    Subject: readableSubject(headerValue(headers, 'subject')),
    Arrived: formatArrival(arrivalMs),
  }
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} ${count === 1 ? 'receipt' : 'receipts'}`
}

/** The three columns the screen shows, headed by the plan's own words. */
export function toRow(receipt) {
  return {
    Sender: receipt.Sender,
    Subject: receipt.Subject,
    Arrived: receipt.Arrived,
  }
}

/** How long a Retry-After header asks us to wait, in milliseconds, or null when it gives no usable time. */
export function retryAfterMs(headers, now = Date.now()) {
  const raw = headers?.get?.('retry-after')
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const value = raw.trim()
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value)
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : null
  }
  const when = Date.parse(value)
  return Number.isFinite(when) ? Math.max(0, when - now) : null
}

/** True when Gmail's refusal is a rate or quota limit that is worth waiting out. */
export function isRateLimited(status, reasons = [], errorStatus = '') {
  if (status === 429) return true
  if (status !== 403) return false
  if (errorStatus === 'RESOURCE_EXHAUSTED') return true
  return reasons.some(reason => /^(?:rateLimitExceeded|userRateLimitExceeded|quotaExceeded)$/i.test(reason))
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Pull the reason codes and human message out of a Gmail error reply without trusting its shape. */
function errorInfoOf(text) {
  const empty = { reasons: [], message: '', status: '' }
  if (!text) return empty
  let body
  try { body = JSON.parse(text) } catch { return empty }
  const error = body?.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return empty
  const reasons = Array.isArray(error.errors)
    ? error.errors.map(item => typeof item?.reason === 'string' ? item.reason : '').filter(Boolean)
    : []
  return {
    reasons,
    message: typeof error.message === 'string' ? error.message : '',
    status: typeof error.status === 'string' ? error.status : '',
  }
}

function detailOf(info, token) {
  if (!info.message) return ''
  let message = info.message.replace(/\s+/g, ' ').trim().slice(0, 240)
  if (token) message = message.split(token).join('[redacted]')
  return message ? `: ${message}` : ''
}

const networkFailure = (url, cause) => {
  const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
  return new Error(`Could not reach Gmail at ${url.origin}. Check your network connection and the \`baseUrl\` setting (${detail}). Nothing was listed; try again.`)
}

/**
 * One GET against Gmail with the Bearer token. Rate limits and temporary server failures are
 * retried with Retry-After when Gmail gives one, otherwise with bounded exponential backoff and
 * jitter. A 404 is returned as a sentinel so the caller can try another address for a custom
 * baseUrl on the first list request. Anything else either returns the parsed JSON body or throws.
 */
async function requestJson(url, token, env) {
  const { fetchImpl, sleep, now, random } = env
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(url.href, { method: 'GET', headers })
    } catch (cause) {
      throw networkFailure(url, cause)
    }
    let text = ''
    try { text = await response.text() } catch { /* the status is what matters */ }
    const status = response.status
    const info = errorInfoOf(text)
    const detail = detailOf(info, token)
    const limited = isRateLimited(status, info.reasons, info.status)
    const temporary = limited || (status >= 500 && status <= 599)
    if (temporary) {
      if (retries >= MAX_RETRIES) {
        throw new Error(limited
          ? `Gmail is still limiting requests (HTTP ${status}) after ${MAX_RETRIES} retries. Nothing was listed; try again later.`
          : `Gmail is still unavailable (HTTP ${status}) after ${MAX_RETRIES} retries. Nothing was listed; try again later.`)
      }
      const asked = retryAfterMs(response.headers, now())
      if (asked !== null && asked > MAX_WAIT_MS) {
        throw new Error(`Gmail asked us to wait ${Math.ceil(asked / 1000)} seconds (HTTP ${status}). Nothing was listed; try again later.`)
      }
      // Retry-After is honored as given. Otherwise wait 500 ms, 1 s, then 2 s, each with jitter below its own step.
      const wait = asked !== null
        ? asked
        : Math.min(MAX_WAIT_MS, RETRY_BASE_MS * 2 ** retries + Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * RETRY_BASE_MS))
      retries += 1
      await sleep(wait)
      continue
    }
    if (status === 401) throw new Error(TOKEN_REFUSED)
    if (status === 403) {
      throw new Error(`Gmail refused this request (HTTP 403${detail}). Check that the access token in the \`token\` setting under Plugins has the gmail.readonly scope and that the Gmail API is enabled for your project, then try again. Nothing was listed.`)
    }
    if (status === 404) return { notFound: true }
    if (status === 400) {
      throw new Error(`Gmail rejected the request (HTTP 400${detail}). Check the \`baseUrl\` setting under Plugins, then try again. Nothing was listed.`)
    }
    if (!response.ok) {
      throw new Error(`Gmail answered with HTTP ${status}${detail}. Nothing was listed; try again.`)
    }
    try {
      return { body: JSON.parse(text) }
    } catch {
      throw new Error('Gmail sent a reply that could not be read as JSON. Nothing was listed; try again.')
    }
  }
}

const notFoundEndpoint = () => new Error(`Gmail could not find the messages endpoint (HTTP 404). Check the \`baseUrl\` setting under Plugins; the default is ${DEFAULT_BASE_URL}. Nothing was listed; try again.`)

/** One messages.list page at the already-resolved endpoint. */
async function fetchListPage(endpoint, pageToken, token, env) {
  const answer = await requestJson(listUrl(endpoint, pageToken), token, env)
  if (answer.notFound) return { notFound: true }
  return listPageFrom(answer.body)
}

/**
 * Every unread message carrying an attachment, read across all list pages, then fetched one by one
 * as metadata. `deps` (fetch, sleep, now, random) exists so tests can supply stand-ins; the app
 * uses the defaults. Any failure throws, so a caller never receives a partial list.
 */
export async function listReceipts(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Gmail cannot be read.')
  const env = {
    fetchImpl,
    sleep: deps.sleep ?? defaultSleep,
    now: deps.now ?? (() => Date.now()),
    random: deps.random ?? Math.random,
  }
  const token = tokenOf(config)
  const candidates = receiptsEndpoints(config)

  // Resolve the collection address from the first list page. Only a 404 moves to the next candidate.
  let endpoint = null
  let page = null
  for (const candidate of candidates) {
    const answer = await fetchListPage(candidate, null, token, env)
    if (answer.notFound) continue
    endpoint = candidate
    page = answer
    break
  }
  if (!endpoint) throw notFoundEndpoint()

  const ids = []
  const seenIds = new Set()
  const seenPageTokens = new Set()
  let pages = 0
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error('Gmail kept reporting more pages than expected. Nothing was listed; try again later.')
    for (const id of page.ids) {
      if (seenIds.has(id)) continue
      seenIds.add(id)
      ids.push(id)
    }
    const nextToken = page.nextPageToken
    if (!nextToken) break
    if (seenPageTokens.has(nextToken)) throw new Error('Gmail repeated a page token while listing messages. Nothing was listed; try again later.')
    seenPageTokens.add(nextToken)
    page = await fetchListPage(endpoint, nextToken, token, env)
    if (page.notFound) throw notFoundEndpoint()
  }

  const receipts = []
  for (const id of ids) {
    const answer = await requestJson(messageUrl(endpoint, id), token, env)
    if (answer.notFound) {
      throw new Error('Gmail could not find one of the messages it had just listed (HTTP 404). It may have been deleted or moved while the list was being read. Nothing was listed; try again.')
    }
    receipts.push(receiptFrom(answer.body))
  }
  receipts.sort((a, b) => b.arrivalMs - a.arrivalMs)
  return receipts
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const receipts = await listReceipts(config, deps)
  return { summary: summaryFor(receipts.length), rows: receipts.map(toRow) }
}

/** The answer the agent reads: the count first, then one line per receipt with its three fields. */
export function agentText(result) {
  const lines = [result.summary]
  if (!result.rows?.length) lines.push('No unread receipts with attachments.')
  for (const row of result.rows ?? []) {
    lines.push(`Sender: ${row.Sender} — Subject: ${row.Subject} — Arrived: ${row.Arrived}`)
  }
  return lines.join('\n')
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, config = Config({}), deps = {}) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    // dsh-apps request reader v2
    const parts = []
    let received = 0
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk)
      received += bytes.length
      if (received > 2_000_000) return reply(413, { error: 'the request is too large' })
      parts.push(bytes)
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
    let sent
    try { sent = JSON.parse(body || '{}') } catch { return reply(400, { error: 'Send a JSON object, or an empty body, to list unread receipts.' }) }
    if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Send a JSON object, or an empty body, to list unread receipts.' })
    reply(200, await run({}, config, deps))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'receipt_filer',
    description: 'List every unread Gmail message in the configured mailbox that carries an attachment, newest first by arrival time. Returns the count and, for each receipt, the sender\'s email address, the subject and the arrival date and time. Reads only the From and Subject headers with Gmail messages.list and messages.get in metadata format, following every list page. Use it when asked which unread receipts or attachment-carrying messages are in Gmail.',
    parameters: {},
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      return run({ ...(args ?? {}) }, config)
    },
  })), 'receipt-filer.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'receipt-filer.route')
  })
}
