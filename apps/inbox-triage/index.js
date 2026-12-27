/**
 * Inbox Triage: the unread messages in the signed-in user's Outlook Inbox, newest first.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the
 * agent calls the same `run` through the `inbox_triage` tool.
 *
 * Microsoft Graph lists messages a page at a time (10 by default), with the next page named by
 * `@odata.nextLink`. We read every page, keep only unread messages from the Inbox, and sort them
 * here rather than asking `$orderby` to sort a filtered mailbox: Graph restricts which properties
 * may be ordered and requires an ordered property to be filtered first. Listing therefore sends
 * only `$filter`, `$select` and `$top`; it never sends an `$orderby` that could be refused.
 *
 * Graph answers bursts with HTTP 429 and a `Retry-After` header. Every request, including each
 * page and the mark-read PATCH, waits the time it names (or backs off when it names none) and
 * repeats the same request until it succeeds or the retry budget is spent.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'inbox-triage'
export const inject = ['tools']
export const ROUTE = '/inbox-triage/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Mark read']

export const DEFAULT_BASE_URL = 'https://graph.microsoft.com/v1.0'
export const PAGE_SIZE = 100
export const MAX_RETRIES = 12
export const MAX_PAGES = 10_000
export const DEFAULT_BACKOFF_MS = 500
export const MAX_BACKOFF_MS = 30_000
const SELECT_FIELDS = 'id,subject,receivedDateTime,isRead,sender,from'
const UNREAD_FILTER = 'isRead eq false'

/** Settings the Harness validates and passes to `apply`. The token is never written in the bundle. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('Delegated Microsoft Graph access token for the signed-in Outlook mailbox. It is sent as Authorization: Bearer <token>. Listing needs Mail.Read (or Mail.ReadBasic); marking a message read needs Mail.ReadWrite.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Microsoft Graph API root. Keep https://graph.microsoft.com/v1.0 for Outlook, or point it at a local test server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The token from settings. A missing or unusable token is reported in words without calling Graph. */
export function tokenOf(config = {}) {
  const token = textOf(config?.token)
  if (!token) {
    throw new Error('No Microsoft Graph access token is set. Add a delegated Outlook access token with Mail.ReadWrite permission to the `token` setting under Plugins, then try again.')
  }
  if (/\s|[\u0000-\u001f\u007f]/.test(token)) {
    throw new Error('The `token` setting contains spaces or control characters. Paste only the access token itself into the `token` setting under Plugins, then try again.')
  }
  return token
}

/**
 * The API roots to try, from the `baseUrl` setting. A bare server address is tried as given and
 * then with Graph's `/v1.0` prefix, so both common test-server spellings work. The default
 * already names `/v1.0` and is used exactly as written.
 */
export function apiRoots(config = {}) {
  const raw = textOf(config?.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://graph.microsoft.com/v1.0, or the address of your test server, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://graph.microsoft.com/v1.0.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your access token in the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://graph.microsoft.com/v1.0.')
  }
  const root = raw.replace(/\/+$/, '')
  if (!parsed.pathname || parsed.pathname === '/') return [root, `${root}/v1.0`]
  return [root]
}

/** The first page of unread messages in the Inbox, under one API root. */
export function messagesEndpoint(root) {
  const query = [
    ['$filter', UNREAD_FILTER],
    ['$select', SELECT_FIELDS],
    ['$top', String(PAGE_SIZE)],
  ].map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
  return new URL(`${root}/me/mailFolders/inbox/messages?${query}`)
}

/** The address that marks one message read. The id is one path segment, so it is encoded. */
export function messageEndpoint(root, id) {
  return new URL(`${root}/me/messages/${encodeURIComponent(id)}`)
}

const headerValue = (headers, wanted) => {
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(wanted)
  const key = Object.keys(headers).find(name => name.toLowerCase() === wanted.toLowerCase())
  return key === undefined ? null : headers[key]
}

/**
 * How long Graph asked us to wait, in milliseconds, from `Retry-After`: either delay-seconds or an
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

/** Exponential backoff used only when a throttled reply carries no usable Retry-After. */
export function backoffMs(retryNumber) {
  return Math.min(MAX_BACKOFF_MS, DEFAULT_BACKOFF_MS * 2 ** Math.max(0, retryNumber))
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const discard = async response => {
  try {
    if (typeof response?.arrayBuffer === 'function') await response.arrayBuffer()
    else if (typeof response?.text === 'function') await response.text()
  } catch { /* the status is what matters */ }
}

const networkFailure = (url, cause) => {
  const code = cause?.cause?.code ?? cause?.code
  return new Error(`Could not reach Microsoft Graph at ${url.origin}. Check your network connection and the \`baseUrl\` setting${code ? ` (${code})` : ''}, then try again.`)
}

/**
 * One Graph request, with the bearer token from settings and Graph's throttling protocol.
 * HTTP 429 is not a failure: wait what Retry-After names and send the identical request again.
 */
export async function graphRequest(url, options = {}) {
  const { method = 'GET', token, body, fetchImpl = globalThis.fetch, sleep = defaultSleep, now = () => Date.now() } = options
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Microsoft Graph cannot be reached.')
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = body
  }
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(url.href, init)
    } catch (cause) {
      throw networkFailure(url, cause)
    }
    if (response.status !== 429) return response
    const named = retryDelayMs(response.headers, now)
    const wait = named === null ? backoffMs(retries) : named
    await discard(response)
    if (retries >= MAX_RETRIES) {
      throw new Error(`Microsoft Graph is still throttling requests (HTTP 429) after ${MAX_RETRIES} retries. Please try again shortly.`)
    }
    retries += 1
    await sleep(wait)
  }
}

/** Turn a non-successful Graph reply into a message in the user's terms. The token is never echoed. */
async function graphFailure(response, operation) {
  const status = response.status
  await discard(response)
  if (status === 401) {
    return new Error('Microsoft Graph refused the access token (HTTP 401). Check that the `token` setting under Plugins holds a current delegated Outlook access token with Mail.ReadWrite permission, then try again.')
  }
  if (status === 403) {
    return new Error('Microsoft Graph refused access to this mailbox (HTTP 403). Check that the token in the `token` setting under Plugins has delegated Mail.ReadWrite permission for the mailbox, then try again.')
  }
  if (status === 404 && operation === 'mark') {
    return new Error('Microsoft Graph could not find that message in your mailbox (HTTP 404). It may already have been moved or deleted; reopen Inbox Triage to refresh the list.')
  }
  if (status === 404) {
    return new Error('Microsoft Graph could not find the Inbox at the configured `baseUrl` (HTTP 404). Check the `baseUrl` setting under Plugins; it should usually be https://graph.microsoft.com/v1.0.')
  }
  if (operation === 'mark') {
    return new Error(`Microsoft Graph answered with HTTP ${status} while marking the message read. The message was not removed from the list; try again.`)
  }
  return new Error(`Microsoft Graph answered with HTTP ${status} while reading the Inbox. No messages were listed; try again in a little while.`)
}

const malformed = detail => new Error(`Microsoft Graph sent a message in an unexpected shape (${detail}). No messages were listed; try again.`)

const senderOf = message => {
  for (const place of [message?.sender, message?.from]) {
    const address = place?.emailAddress
    const name = textOf(address?.name)
    if (name) return name
    const email = textOf(address?.address)
    if (email) return email
  }
  return 'Unknown sender'
}

/**
 * One Graph message as an internal unread message, or null when Graph marked it read.
 * A missing or unreadable arrival time does not drop the message: it sorts last and shows as unknown.
 */
export function messageFrom(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw malformed('not an object')
  // The filter already asks for unread messages; checking here keeps the count honest even if a
  // server ignores the filter or a message changed between pages.
  if (item.isRead === true) return null
  const id = textOf(item.id)
  if (!id) throw malformed('missing message id')
  const receivedAt = typeof item.receivedDateTime === 'string' ? Date.parse(item.receivedDateTime) : Number.NaN
  const validTime = Number.isFinite(receivedAt)
  return {
    id,
    from: senderOf(item),
    subject: textOf(item.subject) || '(No subject)',
    arrived: validTime ? item.receivedDateTime : '',
    receivedAt: validTime ? receivedAt : Number.NEGATIVE_INFINITY,
  }
}

/** Unread messages, newest first by arrival time; the id breaks ties and unreadable times sort last. */
export function newestFirst(a, b) {
  if (a.receivedAt !== b.receivedAt) return b.receivedAt - a.receivedAt
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} unread`
}

/** The row the screen draws and the tool reads, headed by the plan's own words. */
export function toRow(message) {
  return { id: message.id, From: message.from, Subject: message.subject, Arrived: message.arrived }
}

async function readPage(response, current) {
  let payload
  try {
    payload = await response.json()
  } catch {
    throw new Error('Microsoft Graph sent a reply that could not be read as JSON. No messages were listed; try again.')
  }
  if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.value)) {
    throw new Error('Microsoft Graph sent an unexpected reply while listing messages (expected a list). No messages were listed; try again.')
  }
  let next = null
  const link = payload['@odata.nextLink']
  if (link !== undefined && link !== null && link !== '') {
    if (typeof link !== 'string') throw new Error('Microsoft Graph sent an unreadable next-page link. No messages were listed; try again.')
    let target
    try {
      target = new URL(link, current)
    } catch {
      throw new Error('Microsoft Graph sent an unreadable next-page link. No messages were listed; try again.')
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      throw new Error('Microsoft Graph sent a next-page link that is not a web address. No messages were listed; try again.')
    }
    if (target.origin !== current.origin) {
      throw new Error('Microsoft Graph sent a next-page link to a different server. Reading stopped so your token is not sent there.')
    }
    next = target
  }
  return { items: payload.value, next }
}

/**
 * Every unread Inbox message, across every page Graph names, newest first.
 * `deps` (fetch, sleep, now) lets tests supply stand-ins; the app uses the real ones.
 */
export async function readUnreadMessages(config = {}, deps = {}) {
  const token = tokenOf(config)
  const roots = apiRoots(config)
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Microsoft Graph cannot be reached.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const wire = { token, fetchImpl, sleep, now }

  let endpoint = null
  let payload = null
  for (let at = 0; at < roots.length; at += 1) {
    const candidate = messagesEndpoint(roots[at])
    const response = await graphRequest(candidate, { method: 'GET', ...wire })
    if (response.status === 404 && at < roots.length - 1) {
      await discard(response)
      continue
    }
    if (!response.ok) throw await graphFailure(response, 'list')
    endpoint = candidate
    payload = await readPage(response, candidate)
    break
  }
  if (!endpoint || !payload) throw new Error('Microsoft Graph could not be reached to read the Inbox.')

  const items = []
  const seen = new Set([endpoint.href])
  let page = payload
  let pages = 0
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error('Microsoft Graph kept reporting more pages than expected. No messages were listed; try again later.')
    items.push(...page.items)
    if (!page.next) break
    if (seen.has(page.next.href)) throw new Error('Microsoft Graph repeated a page link while reading the Inbox. No messages were listed; try again later.')
    seen.add(page.next.href)
    const response = await graphRequest(page.next, { method: 'GET', ...wire })
    if (!response.ok) throw await graphFailure(response, 'list')
    page = await readPage(response, page.next)
  }

  const messages = []
  for (const item of items) {
    const message = messageFrom(item)
    if (message) messages.push(message)
  }
  return messages.sort(newestFirst)
}

/** Mark one message read in Outlook with a PATCH; only a successful reply resolves. */
export async function markMessageRead(messageId, config = {}, deps = {}) {
  const id = textOf(messageId)
  if (!id) throw new Error('No message was chosen to mark read. List the unread messages first, then choose a message from the list.')
  const token = tokenOf(config)
  const roots = apiRoots(config)
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Microsoft Graph cannot be reached.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const wire = { token, fetchImpl, sleep, now }
  const body = JSON.stringify({ isRead: true })

  for (let at = 0; at < roots.length; at += 1) {
    const endpoint = messageEndpoint(roots[at], id)
    const response = await graphRequest(endpoint, { method: 'PATCH', body, ...wire })
    if (response.status === 404 && at < roots.length - 1) {
      await discard(response)
      continue
    }
    if (!response.ok) throw await graphFailure(response, 'mark')
    let updated = null
    try {
      updated = await response.json()
    } catch { /* a successful PATCH is enough even if the server sends no readable body */ }
    if (updated && updated.isRead === false) {
      throw new Error('Microsoft Graph answered but the message is still marked unread. It was not removed from the list; try again.')
    }
    return { id }
  }
  throw new Error('Microsoft Graph could not be reached to mark the message read.')
}

/** The one action the screen can send, or the listing that opening the screen asks for. */
function actionOf(input) {
  const action = input?.action
  if (action === 'list') {
    if (textOf(input.messageId) || textOf(input.id)) throw new Error('A list request cannot include a message ID. Leave it out to list the Inbox.')
    return 'list'
  }
  if (action === undefined || action === null || action === '') {
    return textOf(input?.messageId ?? input?.id) ? 'Mark read' : 'list'
  }
  if (ACTIONS.includes(action)) return 'Mark read'
  throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}, nor listing the Inbox.`)
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const action = actionOf(input)
  if (action === 'Mark read') {
    const marked = await markMessageRead(input?.messageId ?? input?.id, config, deps)
    return { summary: 'Marked read in Outlook.', markedId: marked.id }
  }
  const messages = await readUnreadMessages(config, deps)
  const rows = messages.map(toRow)
  return { summary: summaryFor(rows.length), rows }
}

/** The answer the agent reads: the count first, then one line per message with its id and arrival time. */
export function agentText(result) {
  if (result.markedId) return `Marked message ${result.markedId} as read in Outlook.`
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`- From: ${row.From} — Subject: ${row.Subject} — Arrived: ${row.Arrived || 'unknown'} — Message id: ${row.id}`)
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
    name: 'inbox_triage',
    description: 'List the unread messages in the signed-in user\'s Outlook Inbox through Microsoft Graph, newest first, with the sender\'s name, subject, arrival time and message id, and the count as "N unread". Pass the messageId of a listed message to mark that message read in Outlook instead. Every page is read, and HTTP 429 Retry-After waits are handled.',
    parameters: {
      messageId: { type: 'string', description: 'Optional. The id of an unread Inbox message from a previous inbox_triage listing. When given, that message is marked read in Outlook and removed from the unread list; leave it out to list the unread Inbox.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. For a listing,
      // `rows` carries the columns the screen draws and the message id the tool can pass back.
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          markedId: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      try {
        return await run({ ...(args ?? {}) }, config)
      } catch (error) {
        // A model reading a tool result can act on a refusal as well as on rows. Return the same
        // readable reason the screen shows instead of turning a missing or refused token into an
        // opaque failed call; the output shape stays valid and agentText renders the message alone.
        return { summary: String(error?.message ?? error), rows: [], markedId: '' }
      }
    },
  })), 'inbox-triage.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'inbox-triage.route')
  })
}
