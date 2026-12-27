/**
 * Confluence: List every page in a Confluence Cloud space, publish a page in storage format, and read a page body.
 *
 * A connector that needs the user's own credential. Three parts:
 *
 *   the tools       confluence_list_pages, confluence_get_page, confluence_create_page
 *   the credential  kept in dsh's credential store under CREDENTIAL; never in a file of
 *                   this bundle, never in the chat, never sent back to the page
 *   the form        client.js: a field on this plugin's page under Plugins, which saves the
 *                   token through the route below
 *
 * The REST calls use Confluence Cloud REST API v2 at {site}/wiki/api/v2. Authentication is HTTP
 * Basic: base64 of the UTF-8 string email:apiToken, sent pre-emptively on every request.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'confluence'
export const inject = ['tools']
/** The name the credential is stored under in dsh's credential store. */
export const CREDENTIAL = 'CONFLUENCE_API_TOKEN'
export const ROUTE = '/confluence/credential'
/** The public Confluence Cloud site address form. Replace the placeholder with your own site. */
export const DEFAULT_BASE_URL = 'https://your-domain.atlassian.net/wiki'

export const SERVICE = 'confluence'
/** The one paragraph every page published by this connector carries, as Confluence storage XHTML. */
export const DRAFT_TEXT = 'Drafted by Release Notes'
export const DRAFT_BODY = `<p>${DRAFT_TEXT}</p>`
export const PAGE_LIMIT = 250
export const MAX_RETRIES = 3
/** The longest single wait this connector sits through; longer hints are reported instead. */
export const MAX_WAIT_SECONDS = 60
const MAX_PAGES = 10_000

export const NO_TOKEN = 'No API token is saved for the Confluence connector. Open Plugins, choose Confluence, and save your Atlassian API token in the form on its page (`apiToken`).'
export const NO_EMAIL = 'Confluence needs the account email for HTTP basic authentication. Set the `email` setting for the Confluence connector under Plugins to the address of your Atlassian account.'

export const Config = Schema.object({
  email: Schema.string().default('').description('Email address of the Atlassian account that owns the API token. Sent with the token as HTTP basic authentication.'),
  apiToken: Schema.string().role('secret').default('').description('For a trial only: a token given here is used when no token is saved in the form on the Confluence page under Plugins. A token the user saves there takes precedence over this setting. Leave it empty in use.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of your Confluence Cloud site, such as https://example.atlassian.net/wiki (or https://example.atlassian.net). Leave the placeholder default until you set your site, or point it at a compatible test server.'),
  spaceId: Schema.string().default('').description('Numeric id of the Confluence space this connector works in, for example 123456. This is the space id, not the space key.'),
})

/** A failure with the HTTP status that caused it, when there was one. */
export class ConfluenceError extends Error {
  constructor(message, { status } = {}) {
    super(message)
    this.name = 'ConfluenceError'
    if (status !== undefined) this.status = status
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const textOf = value => (typeof value === 'string' ? value.trim() : '')

/**
 * The credential for one call: what the user saved in the form wins, because saving or replacing
 * it there must take effect at once; a trial's setting is the fallback when nothing is saved yet.
 * Undefined when there is neither.
 */
export async function keyOf(ctx, config) {
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  const saved = String(hit?.value ?? '').trim()
  if (saved) return saved
  const given = String(config?.apiToken ?? '').trim()
  return given || undefined
}

/** Never let the token, its basic-auth encoding, or a newline reach a message or a header. */
function safeDetail(token, value, email = '') {
  let text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  const secrets = [token, token ? Buffer.from(token, 'utf8').toString('base64') : '']
  if (token) secrets.push(Buffer.from(`${email}:${token}`, 'utf8').toString('base64'))
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]')
  }
  text = text.replace(/[\r\n\t]+/g, ' ').trim()
  return text.length > 300 ? `${text.slice(0, 297)}…` : text
}

/** The base address without trailing slashes; any path prefix is kept. */
export function resolveBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() || DEFAULT_BASE_URL : DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new ConfluenceError('The `baseUrl` setting for the Confluence connector is not a valid web address. Use your Confluence Cloud site address, such as https://your-domain.atlassian.net/wiki, or the address of a compatible test server.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ConfluenceError('The `baseUrl` setting for the Confluence connector must be an http or https web address.')
  }
  if (parsed.username || parsed.password) {
    throw new ConfluenceError('The `baseUrl` setting for the Confluence connector must not contain a username or password; the connector authenticates with the `email` and `apiToken` settings.')
  }
  if (parsed.search || parsed.hash) {
    throw new ConfluenceError('The `baseUrl` setting for the Confluence connector must be a plain site address without a query or fragment.')
  }
  return raw.replace(/\/+$/, '')
}

/**
 * Where REST API v2 lives. Atlassian documents https://{your-domain}/wiki/api/v2. A site address
 * given with /wiki (or with the whole API prefix) is accepted, and so is the bare origin.
 */
export function apiBaseFor(value) {
  const base = resolveBaseUrl(value)
  const path = new URL(base).pathname.replace(/\/+$/, '')
  if (/\/api\/v2$/i.test(path)) return base
  if (/\/wiki$/i.test(path)) return `${base}/api/v2`
  return `${base}/wiki/api/v2`
}

/** The site prefix that page web links hang off. */
function siteBaseFor(value) {
  const base = resolveBaseUrl(value)
  const path = new URL(base).pathname.replace(/\/+$/, '')
  if (/\/api\/v2$/i.test(path)) return base.replace(/\/api\/v2$/i, '')
  if (/\/wiki$/i.test(path)) return base
  return `${base}/wiki`
}

/** The numeric space id, validated before any request is made. */
export function spaceIdOf(config = {}) {
  const raw = typeof config?.spaceId === 'number' ? String(config.spaceId) : textOf(config?.spaceId)
  if (!raw) {
    throw new ConfluenceError('Confluence needs the numeric id of its space. Set the `spaceId` setting for the Confluence connector under Plugins to the space\'s numeric id (not its key).')
  }
  if (!/^\d+$/.test(raw) || /^0+$/.test(raw)) {
    throw new ConfluenceError('The `spaceId` setting for the Confluence connector must be the numeric id of the Confluence space, such as 123456; a space key is not accepted.')
  }
  return raw
}

/** The account email and API token, validated before any request is made. */
export function credentialsOf(config = {}) {
  const email = typeof config?.email === 'string' ? config.email.trim() : ''
  const token = typeof config?.apiToken === 'string' ? config.apiToken.trim() : ''
  if (!email && !token) {
    throw new ConfluenceError('Confluence is missing its account email and API token. Set `email` for the Confluence connector under Plugins, and save your Atlassian API token in the form on its page (`apiToken`).')
  }
  if (!email) throw new ConfluenceError(NO_EMAIL)
  if (!token) throw new ConfluenceError(NO_TOKEN)
  if (/[\r\n]/.test(email)) throw new ConfluenceError('The `email` setting for the Confluence connector must be a single-line email address.')
  if (/[\r\n]/.test(token)) throw new ConfluenceError('The saved API token (`apiToken`) for the Confluence connector contains a line break. Save the token again in the form on the Confluence page under Plugins.')
  return { email, token }
}

/** HTTP Basic: base64 of the UTF-8 string `email:apiToken`. */
export function basicAuth(email, token) {
  return `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`
}

/** Retry-After as seconds (a number or an HTTP date); undefined when absent or not a usable hint. */
export function retryAfterSeconds(header, now = Date.now()) {
  if (header === undefined || header === null) return undefined
  const raw = String(header).trim()
  if (!raw) return undefined
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw)
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
  }
  const at = Date.parse(raw)
  if (!Number.isFinite(at)) return undefined
  return Math.max(0, (at - now) / 1000)
}

/** Confluence's own reason for a refusal, when it gives one, with credentials removed. */
function confluenceReason(payload, raw, { token, email }) {
  if (isObject(payload)) {
    for (const key of ['message', 'detail', 'title', 'error']) {
      if (typeof payload[key] === 'string') {
        const safe = safeDetail(token, payload[key], email)
        if (safe) return safe
      }
    }
    if (Array.isArray(payload.errors)) {
      const parts = []
      for (const error of payload.errors) {
        const message = isObject(error) ? (typeof error.message === 'string' ? error.message : '') : (typeof error === 'string' ? error : '')
        const safe = safeDetail(token, message, email)
        if (safe) parts.push(safe)
      }
      if (parts.length) return parts.slice(0, 4).join(' ')
    }
  }
  return safeDetail(token, typeof raw === 'string' ? raw : '', email)
}

function failureFor(status, payload, raw, { token, email, action, baseUrl, spaceId, pageId }) {
  const reason = confluenceReason(payload, raw, { token, email })
  const said = reason ? ` Confluence said: ${reason}` : ''
  if (status === 401) {
    return new ConfluenceError(`Confluence refused the credentials (HTTP 401) while ${action}. Check the email and API token settings for the Confluence connector under Plugins: the account address in the \`email\` setting and the API token (\`apiToken\`) saved in the form on its page.${said}`, { status })
  }
  if (status === 403) {
    return new ConfluenceError(`Confluence denied permission while ${action} (HTTP 403). Check that the Atlassian account owns this API token, can view the space, and is allowed to edit pages there.${said}`, { status })
  }
  if (status === 404) {
    if (pageId) return new ConfluenceError(`Confluence could not find page ${pageId}, or the account may not view it (HTTP 404) while ${action}. Check the page id and that the page is still in the configured space.${said}`, { status })
    return new ConfluenceError(`Confluence could not find space ${spaceId ?? ''} at ${baseUrl} (HTTP 404) while ${action}. Check the numeric \`spaceId\` setting and the \`baseUrl\` of your Confluence Cloud site.${said}`.replace('space  at', 'space at'), { status })
  }
  if (status === 413) {
    return new ConfluenceError(`Confluence refused the request because it is too large (HTTP 413) while ${action}.${said}`, { status })
  }
  if (status === 400) {
    return new ConfluenceError(`Confluence rejected the request as invalid (HTTP 400) while ${action}.${said}`, { status })
  }
  return new ConfluenceError(`Confluence answered HTTP ${status} while ${action}.${said}`, { status })
}

/**
 * Send one JSON request and return the successful reply. A 429 is retried after Retry-After
 * (or 1, 2, 4 seconds when Confluence names no wait); a 503 is retried only when it names a wait.
 * Each retry repeats the same method, address, headers and body, at most MAX_RETRIES times.
 * Network errors are never retried: on a POST the page may already exist.
 */
async function requestJson(url, init, { token, email, action, baseUrl, spaceId, pageId, write = false, deps = {} }) {
  const fetchImpl = deps.fetch ?? deps.fetchImpl ?? globalThis.fetch
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  if (typeof fetchImpl !== 'function') throw new ConfluenceError('This runtime cannot make web requests, so Confluence cannot be reached.')
  const meta = { token, email, action, baseUrl, spaceId, pageId }
  const nothing = write
    ? ' The page was not published.'
    : ' Nothing was returned.'

  for (let attempt = 0; ; attempt++) {
    let response
    try {
      response = await fetchImpl(url, init)
    } catch (cause) {
      const code = cause?.cause?.code ?? cause?.code ?? cause?.message ?? String(cause)
      const detail = safeDetail(token, String(code), email) || 'network error'
      const unsure = write
        ? ' The page may or may not have been published; check Confluence before trying again.'
        : ' Nothing was returned.'
      throw new ConfluenceError(`Could not reach Confluence at ${baseUrl} while ${action} (${detail}).${unsure} Check the \`baseUrl\` setting and the network connection.`)
    }

    let raw = ''
    try { raw = await response.text() } catch { /* handled by the status and parse checks */ }
    let payload
    if (raw !== '') { try { payload = JSON.parse(raw) } catch { /* not JSON */ } }

    const status = response.status
    if (status === 429 || status === 503) {
      const hint = retryAfterSeconds(response.headers?.get?.('retry-after'), now())
      let wait
      if (hint !== undefined) wait = { seconds: hint, named: true }
      else if (status === 429) wait = { seconds: 2 ** attempt, named: false }
      else {
        // A 503 that does not name a wait is an ordinary failure, not a rate-limit answer.
        throw failureFor(status, payload, raw, meta)
      }
      if (wait.seconds > MAX_WAIT_SECONDS) {
        throw new ConfluenceError(`Confluence asked to wait ${Math.ceil(wait.seconds)} seconds before this request can be retried (HTTP ${status}) while ${action}, longer than the ${MAX_WAIT_SECONDS}-second limit for one wait.${nothing} Try again later.`, { status })
      }
      if (attempt >= MAX_RETRIES) {
        const how = wait.named
          ? `Confluence is still refusing requests (HTTP ${status}) after ${MAX_RETRIES} retries while ${action}.`
          : `Confluence is still rate limiting requests (HTTP ${status}) after ${MAX_RETRIES} retries while ${action}.`
        throw new ConfluenceError(`${how}${nothing} Try again later.`, { status })
      }
      await sleep(wait.seconds * 1000)
      continue
    }
    if (response.ok) return { status, payload, raw }
    throw failureFor(status, payload, raw, meta)
  }
}

function headersFor(email, token) {
  return {
    Authorization: basicAuth(email, token),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

function unexpected(action, detail = '') {
  return new ConfluenceError(`Confluence returned an unexpected answer while ${action}.${detail ? ` ${detail}` : ''}`)
}

/**
 * Resolve the web link of a page. Confluence returns _links.webui relative to the site's /wiki
 * prefix (carried in _links.base), so that prefix is joined rather than dropped as a root-relative
 * URL would be. An absolute webui is kept as given.
 */
export function pageLinkOf(rawLink, base) {
  const webui = textOf(rawLink)
  if (!webui) return ''
  let parsedBase
  try {
    parsedBase = new URL(base)
  } catch {
    throw unexpected('building a page link', 'The site address in the answer is not a valid web address.')
  }
  if (parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') return ''
  try {
    if (/^[a-z][a-z0-9+.-]*:/i.test(webui) || webui.startsWith('//')) {
      const absolute = new URL(webui, parsedBase)
      return absolute.protocol === 'https:' || absolute.protocol === 'http:' ? absolute.href : ''
    }
    if (webui.startsWith('/')) {
      const basePath = parsedBase.pathname.replace(/\/+$/, '')
      if (basePath && (webui === basePath || webui.startsWith(`${basePath}/`))) return new URL(webui, parsedBase.origin).href
      return new URL(`${basePath}${webui}`, parsedBase.origin).href
    }
    return new URL(webui, `${parsedBase.href.replace(/\/+$/, '')}/`).href
  } catch {
    return ''
  }
}

function normalizePage(raw, siteBase, payloadBase, { token, email }, action) {
  if (!isObject(raw)) throw unexpected(action, 'A listed page is not an object.')
  const id = typeof raw.id === 'number' ? String(raw.id) : textOf(raw.id)
  const title = typeof raw.title === 'string' ? raw.title : ''
  if (!id || !title.trim()) throw unexpected(action, 'A listed page is missing its id or title; no partial list is returned.')
  const base = textOf(raw?._links?.base) || textOf(payloadBase) || siteBase
  const link = pageLinkOf(raw?._links?.webui, base)
  if (!link) throw unexpected(action, `Page ${id} has no usable web link; no partial list is returned.`)
  return { id, title, link }
}

/**
 * Follow the next-page links from resolveNext and return the next address, or throw when the
 * server gives something unusable or tries to send the credentials to another origin.
 */
export function resolveNext(nextRaw, { currentUrl, apiBase }) {
  const next = String(nextRaw).trim()
  let candidate
  try {
    if (/^[a-z][a-z0-9+.-]*:/i.test(next) || next.startsWith('//')) {
      candidate = new URL(next, currentUrl)
    } else if (next.startsWith('?')) {
      candidate = new URL(next, currentUrl)
    } else if (next.startsWith('#')) {
      throw new Error('fragment only')
    } else {
      const api = new URL(apiBase)
      const apiPath = api.pathname.replace(/\/+$/, '')
      if (next.startsWith('/')) {
        if (next === apiPath || next.startsWith(`${apiPath}/`)) candidate = new URL(next, api.origin)
        else candidate = new URL(next.replace(/^\/+/, ''), `${api.href.replace(/\/+$/, '')}/`)
      } else {
        candidate = new URL(next, `${api.href.replace(/\/+$/, '')}/`)
      }
    }
  } catch {
    throw new ConfluenceError('Confluence gave a next-page address that is not a valid URL. Nothing more was read.')
  }
  if ((candidate.protocol !== 'https:' && candidate.protocol !== 'http:') || candidate.origin !== new URL(apiBase).origin) {
    throw new ConfluenceError('Confluence gave a next-page link to another site; refusing to send the email and API token there.')
  }
  return candidate.href
}

/**
 * List every page visible in the configured space, following cursor links until Confluence says
 * there is no next page. A failure on any page fails the whole read; no partial list is returned.
 */
export async function listPages(config = {}, deps = {}) {
  const baseUrl = resolveBaseUrl(config.baseUrl)
  const { email, token } = credentialsOf(config)
  const spaceId = spaceIdOf(config)
  const apiBase = apiBaseFor(baseUrl)
  const siteBase = siteBaseFor(baseUrl)
  const action = `listing the pages in Confluence space ${spaceId}`
  const headers = headersFor(email, token)
  const first = `${apiBase}/spaces/${encodeURIComponent(spaceId)}/pages?limit=${PAGE_LIMIT}`
  const visited = new Set([first])
  const pages = []
  let url = first
  let pagesRead = 0

  while (url) {
    if (pagesRead >= MAX_PAGES) throw new ConfluenceError(`Confluence is still naming a next page after ${MAX_PAGES} pages; stopped reading space ${spaceId}.`)
    pagesRead++
    const { payload } = await requestJson(url, { method: 'GET', headers }, { token, email, action, baseUrl, spaceId, deps })
    if (!isObject(payload) || !Array.isArray(payload.results)) {
      throw unexpected(action, 'The answer has no results list; no partial list is returned.')
    }
    for (const raw of payload.results) {
      pages.push(normalizePage(raw, siteBase, payload?._links?.base, { token, email }, action))
    }
    const nextRaw = isObject(payload._links) ? textOf(payload._links.next) : ''
    if (!nextRaw) break
    const next = resolveNext(nextRaw, { currentUrl: url, apiBase })
    if (visited.has(next)) throw new ConfluenceError(`Confluence repeated a cursor while ${action}; stopped instead of reading the same pages forever.`)
    visited.add(next)
    url = next
  }
  return { count: pages.length, pages }
}

function validatePageId(pageId) {
  const raw = typeof pageId === 'number' ? String(pageId) : textOf(pageId)
  if (!raw) throw new ConfluenceError('Confluence needs the numeric id of the page to read. Pass the page id, for example 123456, as pageId.')
  if (!/^\d+$/.test(raw)) throw new ConfluenceError('The page id must be the numeric id of a Confluence page, for example 123456. A page title or URL is not a page id.')
  return raw
}

/**
 * Read one page and ask by name for its body in storage format. Confluence omits the body unless
 * body-format is requested, so it is always in the query.
 */
export async function getPage(config = {}, pageId, deps = {}) {
  const baseUrl = resolveBaseUrl(config.baseUrl)
  const { email, token } = credentialsOf(config)
  const id = validatePageId(pageId)
  const apiBase = apiBaseFor(baseUrl)
  const action = `reading Confluence page ${id}`
  const url = `${apiBase}/pages/${encodeURIComponent(id)}?body-format=storage`
  const { payload } = await requestJson(url, { method: 'GET', headers: headersFor(email, token) }, { token, email, action, baseUrl, pageId: id, deps })
  if (!isObject(payload)) throw unexpected(action, 'The answer is not a page object.')
  const storage = payload?.body?.storage
  const body = isObject(storage) ? storage.value : undefined
  // Text of the page is returned verbatim; only error details are redacted.
  if (typeof body !== 'string' || !isObject(storage)) {
    throw new ConfluenceError(`Confluence returned page ${id} without its storage-format body. The page may not be readable by this account, or the server may not support body-format=storage.`)
  }
  const title = typeof payload.title === 'string' ? payload.title : ''
  const returnedId = typeof payload.id === 'number' ? String(payload.id) : textOf(payload.id) || id
  const base = textOf(payload?._links?.base) || siteBaseFor(baseUrl)
  const link = pageLinkOf(payload?._links?.webui, base)
  return { id: returnedId, title, link, format: 'storage', body }
}

/**
 * Publish one page in the configured numeric space. The title is the caller's; the body is
 * always the single storage-format XHTML paragraph DRAFT_BODY. A 429 refusal is retried safely;
 * an ambiguous network failure is reported for checking and never retried.
 */
export async function createPage(config = {}, title, deps = {}) {
  const baseUrl = resolveBaseUrl(config.baseUrl)
  const { email, token } = credentialsOf(config)
  const spaceId = spaceIdOf(config)
  const wanted = typeof title === 'string' ? title.trim() : ''
  if (!wanted) throw new ConfluenceError('A page title is required before publishing. Type a title in the Title field and press Publish again.')
  const apiBase = apiBaseFor(baseUrl)
  const action = `publishing the page "${wanted}"`
  const requestBody = {
    spaceId,
    status: 'current',
    title: wanted,
    body: { representation: 'storage', value: DRAFT_BODY },
  }
  const init = { method: 'POST', headers: headersFor(email, token), body: JSON.stringify(requestBody) }
  const { payload } = await requestJson(`${apiBase}/pages`, init, { token, email, action, baseUrl, spaceId, write: true, deps })
  if (!isObject(payload)) throw unexpected(action, 'Confluence accepted the request but returned no page.')
  const id = typeof payload.id === 'number' ? String(payload.id) : textOf(payload.id)
  const returnedTitle = typeof payload.title === 'string' && payload.title.trim() ? payload.title : wanted
  const base = textOf(payload?._links?.base) || siteBaseFor(baseUrl)
  const link = pageLinkOf(payload?._links?.webui, base)
  const status = textOf(payload.status) || 'current'
  return { id, title: returnedTitle, link, status, message: `Published ${returnedTitle}` }
}

/** The operations an app or tool calls by name. The saved token is read again at every call. */
export function serviceFor(ctx, config = {}, deps = {}) {
  const configured = async () => ({ ...config, apiToken: await keyOf(ctx, config) })
  return {
    listPages: async () => listPages(await configured(), deps),
    getPage: async pageId => getPage(await configured(), pageId, deps),
    createPage: async title => createPage(await configured(), title, deps),
  }
}

const pageRowSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    link: { type: 'string' },
  },
}

function pageLine(page) {
  return `- ${page.title} — ${page.link}`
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
      if (!value) return reply(400, { error: 'Enter the API token first.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx, config = Config({})) {
  const service = serviceFor(ctx, config)
  // What apps call by name: the same operations as the native tools, never a copy in the app.
  ctx.provide(SERVICE, service)

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'confluence_list_pages',
    description: 'List every page visible in the Confluence Cloud space configured for this connector. Follows all cursor pages and returns the total count, plus each page\'s numeric id, title and web link. Use the returned id with confluence_get_page, or publish a page with confluence_create_page.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          pages: { type: 'array', items: pageRowSchema },
        },
      },
      render: (_args, value) => {
        const heading = `${value.count} ${value.count === 1 ? 'page' : 'pages'} in the configured Confluence space.`
        return [{ type: 'text', text: [heading, ...value.pages.map(pageLine)].join('\n') }]
      },
    },
    async execute() {
      return service.listPages()
    },
  })), 'confluence.list-pages')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'confluence_get_page',
    description: 'Read one existing Confluence Cloud page by its numeric page id and return its title, web link and body in Confluence storage format (XHTML). It requests the body format by name (body-format=storage), because Confluence omits the body otherwise. Use confluence_list_pages to find a page id.',
    parameters: {
      pageId: { type: 'string', required: true, description: 'Numeric id of the Confluence page to read, for example 123456, as returned by confluence_list_pages.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          link: { type: 'string' },
          format: { type: 'string' },
          body: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: [`Page ${value.id}: ${value.title}`, `Link: ${value.link}`, `Body (${value.format} format):`, value.body].join('\n') }],
    },
    async execute(args) {
      return service.getPage(args?.pageId)
    },
  })), 'confluence.get-page')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'confluence_create_page',
    description: 'Publish a new page in the configured Confluence Cloud space. The page is created as a current (published) page whose body is always one paragraph in Confluence storage format, <p>Drafted by Release Notes</p>. Returns the new page id, title, web link, status and a message beginning Published. Rate-limit refusals are retried safely; a network failure after sending is reported without retrying so a page is not published twice.',
    parameters: {
      title: { type: 'string', required: true, description: 'Title of the new page, for example Roadmap 2027.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          link: { type: 'string' },
          status: { type: 'string' },
          message: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    async execute(args) {
      return service.createPage(args?.title)
    },
  })), 'confluence.create-page')

  // dsh's web server serves the form and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tools still work there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'confluence.credential-route')
  })
}
