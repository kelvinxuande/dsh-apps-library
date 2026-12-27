/**
 * Invoice Watch: every invoice in one Xero organisation, with its number, contact name and status,
 * narrowed by status.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the agent
 * calls the same `run` through the `invoice_watch_run` tool, so both always agree.
 *
 * Xero's OAuth access tokens last about 30 minutes, which can be shorter than a full read. The
 * session redeems the saved refresh token for an access token, refreshes again on every 401 and
 * keeps each rotated refresh token for the next refresh. The organisation's tenant id comes from
 * the connections endpoint and travels as Xero-Tenant-Id on every invoice call. Every accounting
 * request asks for JSON with Accept, follows every page, and waits out a rate-limit refusal before
 * retrying the same call.
 */
import { createHash } from 'node:crypto'
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'invoice-watch'
export const inject = ['tools']
export const ROUTE = '/invoice-watch/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Apply']

export const DEFAULT_IDENTITY_BASE_URL = 'https://identity.xero.com'
export const DEFAULT_BASE_URL = 'https://api.xero.com/api.xro/2.0'
export const DASH = '—'
export const NO_MATCHES = 'No invoices match this status.'
export const NO_INVOICES = 'No invoices found in this Xero organisation.'
export const MAX_RATE_LIMIT_RETRIES = 10
export const MAX_AUTH_RETRIES = 3
export const RETRY_BASE_MS = 500
export const MAX_BACKOFF_MS = 30_000
export const MAX_WAIT_MS = 5 * 60_000
const MAX_PAGES = 10_000

/** Settings the Harness validates and passes to `apply`. Secrets are never written in the bundle. */
export const Config = Schema.object({
  refreshToken: Schema.string().role('secret').default('').description('Xero OAuth 2.0 refresh token for the organisation, with offline_access and permission to read invoices (for example accounting.invoices.read). It is exchanged at identityBaseUrl and each rotated token Xero returns replaces it for the next refresh.'),
  clientId: Schema.string().default('').description('Client id of your Xero OAuth 2.0 app (the application\'s own credentials, from the Xero developer portal).'),
  clientSecret: Schema.string().role('secret').default('').description('Client secret of your Xero OAuth 2.0 app. It is sent with clientId as HTTP Basic authentication only to the token endpoint at identityBaseUrl.'),
  identityBaseUrl: Schema.string().default(DEFAULT_IDENTITY_BASE_URL).description('Xero identity address. The token endpoint is /connect/token under this address. Keep https://identity.xero.com for Xero, or give the address of a compatible test server.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Xero Accounting API. Keep https://api.xero.com/api.xro/2.0 for Xero, or give the address of a compatible test server. Connections are read from /connections on the same host.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Parse an http(s) base address and refuse credentials, queries and fragments before any call. */
function parseBase(raw, setting, fallback) {
  const value = textOf(raw) || fallback
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`The \`${setting}\` setting is not a valid web address. Use ${fallback}, or the address of your test server, then try again.`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`The \`${setting}\` setting must be an http or https web address, such as ${fallback}.`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`The \`${setting}\` setting must not contain a username or password. Keep the Xero credentials in the clientId, clientSecret and refreshToken settings.`)
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`The \`${setting}\` setting must be a plain web address without a query or fragment, such as ${fallback}.`)
  }
  return parsed
}

/** The token endpoint: identityBaseUrl plus /connect/token, accepting an origin, /connect or the full address. */
export function tokenEndpoint(config = {}) {
  const parsed = parseBase(config.identityBaseUrl, 'identityBaseUrl', DEFAULT_IDENTITY_BASE_URL)
  let path = parsed.pathname.replace(/\/+$/, '')
  if (/\/connect\/token$/i.test(path) || /\/token$/i.test(path)) {
    // Already the token address.
  } else if (/\/connect$/i.test(path)) {
    path = `${path}/token`
  } else {
    path = `${path}/connect/token`
  }
  return new URL(`${parsed.origin}${path}`)
}

const invoicePath = path => /\/Invoices$/i.test(path)

/** Candidate invoice addresses for baseUrl, in the order to try them. A 404 moves to the next one. */
export function invoicesEndpoints(config = {}) {
  const parsed = parseBase(config.baseUrl, 'baseUrl', DEFAULT_BASE_URL)
  const path = parsed.pathname.replace(/\/+$/, '')
  let paths
  if (invoicePath(path)) paths = [path]
  else if (/\/api\.xro\/2\.0$/i.test(path)) paths = [`${path}/Invoices`]
  else if (!path) paths = ['/api.xro/2.0/Invoices', '/Invoices']
  else paths = [`${path}/Invoices`, `${path}/api.xro/2.0/Invoices`]
  return paths.map(ending => new URL(`${parsed.origin}${ending}`))
}

/**
 * Candidate connections addresses on the Accounting API host. Xero serves connections at
 * https://api.xero.com/connections, outside /api.xro/2.0, so the API suffix is removed.
 */
export function connectionsEndpoints(config = {}) {
  const parsed = parseBase(config.baseUrl, 'baseUrl', DEFAULT_BASE_URL)
  let path = parsed.pathname.replace(/\/+$/, '')
  if (invoicePath(path)) path = path.replace(/\/Invoices$/i, '')
  const prefix = path.replace(/\/api\.xro\/2\.0$/i, '')
  const endings = [`${prefix}/connections`, `${prefix}/api.xro/2.0/connections`]
  return [...new Set(endings)].map(ending => new URL(`${parsed.origin}${ending}`))
}

/** One invoice page address. Every page asks for page 1, 2, ... of the same endpoint. */
export function pageUrl(endpoint, page) {
  const url = new URL(endpoint.href)
  url.searchParams.set('page', String(page))
  return url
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

/** Pull a human message out of an error reply without trusting its shape. */
function errorInfoOf(text) {
  if (!text) return { message: '', code: '' }
  let body
  try { body = JSON.parse(text) } catch { return { message: '', code: '' } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { message: '', code: '' }
  for (const key of ['Message', 'Detail', 'Title', 'message', 'detail', 'title', 'error']) {
    if (typeof body[key] === 'string' && body[key].trim()) return { message: body[key], code: '' }
  }
  if (body.error && typeof body.error === 'object') {
    for (const key of ['message', 'code', 'status']) {
      if (typeof body.error[key] === 'string' && body.error[key].trim()) return { message: body.error[key], code: '' }
    }
  }
  return { message: '', code: '' }
}

const detailOf = info => info.message ? `: ${info.message.replace(/\s+/g, ' ').trim().slice(0, 240)}` : ''

/** OAuth error codes are short and safe to show; descriptions are left out so nothing sensitive is echoed. */
function oauthCodeOf(text) {
  if (!text) return ''
  try {
    const body = JSON.parse(text)
    return typeof body?.error === 'string' && /^[a-z_]{1,64}$/i.test(body.error) ? body.error : ''
  } catch {
    return ''
  }
}

const malformed = detail => new Error(`Xero sent an invoice in an unexpected shape (${detail}). Nothing was listed; try again.`)

/** One API invoice as an internal record. A missing number or contact shows a dash; a missing status is malformed. */
export function invoiceFrom(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw malformed('not an object')
  const status = textOf(item.Status)
  if (!status) throw malformed('missing status')
  const contact = item.Contact
  if (contact !== undefined && contact !== null && (typeof contact !== 'object' || Array.isArray(contact))) throw malformed('unreadable contact')
  return {
    number: textOf(item.InvoiceNumber) || DASH,
    contact: textOf(contact?.Name) || DASH,
    status,
  }
}

/** Invoices whose status equals the typed text, ignoring case and surrounding spaces. Empty keeps them all. */
export function matching(invoices, status) {
  const wanted = textOf(status).toLowerCase()
  if (!wanted) return invoices.slice()
  return invoices.filter(invoice => invoice.status.toLowerCase() === wanted)
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} ${count === 1 ? 'invoice' : 'invoices'}`
}

/** The three columns the screen shows, headed by the plan's own words. */
export function toRow(invoice) {
  return {
    Number: invoice.number,
    Contact: invoice.contact,
    Status: invoice.status,
  }
}

/**
 * One Xero session over the configured organisation: token state, tenant id and the shared retry
 * logic. `deps` (fetch, sleep, now) exists so tests can supply stand-ins; the app uses the defaults.
 */
export function createSession(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Xero cannot be read.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const state = {
    accessToken: null,
    refreshToken: textOf(config.refreshToken),
    tenantId: null,
    refreshInFlight: null,
    pendingSave: false,
  }

  const missing = () => {
    const absent = []
    if (!state.refreshToken) absent.push('refreshToken')
    if (!textOf(config.clientId)) absent.push('clientId')
    if (!textOf(config.clientSecret)) absent.push('clientSecret')
    if (absent.length) {
      throw new Error(`No Xero ${absent.length === 1 ? 'credential is' : 'credentials are'} set (${absent.join(', ')}). Save your Xero OAuth 2.0 app's clientId, clientSecret and refreshToken in the app's settings under Plugins (select Invoice Watch), then try again. Nothing was listed.`)
    }
  }

  /** fetch with the rate-limit wait. A 429 is never an auth failure: wait as asked, then send the same request again. */
  async function fetchWithRateLimit(url, init, what) {
    let retries = 0
    for (;;) {
      let response
      try {
        response = await fetchImpl(url.href, init)
      } catch (cause) {
        const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
        throw new Error(`Could not reach ${what} at ${url.origin} (${detail}). Check your network connection and the settings under Plugins, then try again. Nothing was listed.`)
      }
      if (response.status !== 429) return response
      try { await response.text() } catch { /* the retry only needs the status */ }
      if (retries >= MAX_RATE_LIMIT_RETRIES) {
        throw new Error(`Xero is still limiting requests to ${what} (HTTP 429) after ${MAX_RATE_LIMIT_RETRIES} retries. Nothing was listed; try again later.`)
      }
      const asked = retryAfterMs(response.headers, now())
      if (asked !== null && asked > MAX_WAIT_MS) {
        throw new Error(`Xero asked us to wait ${Math.ceil(asked / 1000)} seconds before retrying (HTTP 429). Nothing was listed; try again later.`)
      }
      const wait = asked !== null ? asked : Math.min(MAX_BACKOFF_MS, RETRY_BASE_MS * 2 ** retries)
      retries += 1
      await sleep(wait)
    }
  }

  // A newly configured seed or identity must start its own token family.
  // Keep the seed out of the credential name and the rotated token out of settings.
  let store
  let credential
  async function restoreToken() {
    if (!store || credential) return
    const identity = [tokenEndpoint(config).href, textOf(config.clientId), state.refreshToken]
    const key = 'INVOICE_WATCH_REFRESH_' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').toUpperCase()
    try {
      const saved = await store.resolve(key)
      state.refreshToken = textOf(saved?.value) || state.refreshToken
      credential = key
    } catch {
      throw new Error('Invoice Watch could not read the saved Xero refresh token. Check the Harness credential store.')
    }
  }

  async function saveToken() {
    if (!state.pendingSave) return
    try {
      await store.set(credential, state.refreshToken)
      state.pendingSave = false
    } catch {
      throw new Error('Invoice Watch could not save the rotated Xero refresh token. Restore access to the credential store and retry before closing the app.')
    }
  }

  /** Redeem the current refresh token. A new refresh token from the reply is kept at once for the next refresh. */
  async function requestToken() {
    missing()
    store ??= deps.credentials
    if (deps.requireStore && !store) throw new Error('Invoice Watch needs the Harness credential store to save rotated refresh tokens. Open the app in a web profile.')
    await restoreToken()
    await saveToken()
    const url = tokenEndpoint(config)
    const basic = Buffer.from(`${textOf(config.clientId)}:${textOf(config.clientSecret)}`).toString('base64')
    const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: state.refreshToken })
    const response = await fetchWithRateLimit(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    }, 'Xero identity')
    let text = ''
    try { text = await response.text() } catch { /* the status is what matters */ }
    if (!response.ok) {
      const code = oauthCodeOf(text)
      throw new Error(`Xero did not issue an access token (HTTP ${response.status}${code ? `, ${code}` : ''}). Check the refreshToken, clientId and clientSecret settings under Plugins (select Invoice Watch), then try again. Nothing was listed.`)
    }
    let body
    try { body = JSON.parse(text) } catch {
      throw new Error('Xero identity sent a reply that could not be read as JSON while refreshing the access token. Nothing was listed; try again.')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Xero identity sent an unexpected reply while refreshing the access token. Nothing was listed; try again.')
    }
    // Persist rotation before using the access token, even if the rest of the reply is invalid.
    if (typeof body.refresh_token === 'string' && body.refresh_token.trim()) {
      state.refreshToken = body.refresh_token.trim()
      state.pendingSave = Boolean(store)
      await saveToken()
    }
    const access = typeof body.access_token === 'string' ? body.access_token.trim() : ''
    if (!access) throw new Error('Xero identity did not return an access token. Check the refreshToken setting under Plugins, then try again. Nothing was listed.')
    state.accessToken = access
    return access
  }

  /** One refresh at a time: callers share the in-flight exchange so a rotated refresh token is never spent twice. */
  function refreshAccessToken() {
    if (state.refreshInFlight) return state.refreshInFlight
    const pending = (async () => {
      try {
        return await requestToken()
      } finally {
        state.refreshInFlight = null
      }
    })()
    state.refreshInFlight = pending
    return pending
  }

  /**
   * After a 401 with `failedToken`: if another caller already replaced it, use the replacement;
   * otherwise refresh now with the current refresh token (the rotated one after an earlier refresh).
   */
  async function tokenAfter401(failedToken) {
    if (state.accessToken && state.accessToken !== failedToken) return state.accessToken
    if (state.refreshInFlight) {
      await state.refreshInFlight
      return state.accessToken
    }
    return refreshAccessToken()
  }

  /** An authenticated accounting request. Any 401 refreshes and retries this same request; a 403 is returned as is. */
  async function apiFetch(url, headers, what) {
    let authRetries = 0
    for (;;) {
      const token = state.accessToken ?? await refreshAccessToken()
      const response = await fetchWithRateLimit(url, {
        method: 'GET',
        headers: { ...headers, Authorization: `Bearer ${token}`, Accept: 'application/json' },
      }, what)
      if (response.status !== 401) return response
      try { await response.text() } catch { /* the retry only needs the status */ }
      if (authRetries >= MAX_AUTH_RETRIES) {
        throw new Error(`Xero kept refusing access tokens (HTTP 401) while reading ${what}, even after refreshing. Check the refreshToken, clientId and clientSecret settings under Plugins, then try again. Nothing was listed.`)
      }
      authRetries += 1
      await tokenAfter401(token)
    }
  }

  function apiFailure(response, info, what) {
    if (response.status === 403) {
      return new Error(`Xero refused access while reading ${what} (HTTP 403${detailOf(info)}). This is an access or tenant problem, not an expired access token: check that the app is connected to the right Xero organisation, that the connection allows invoice read access, and that the organisation's Xero-Tenant-Id was accepted. The access token was not refreshed in response to this 403. Nothing was listed.`)
    }
    if (response.status === 401) {
      return new Error(`Xero refused the access token (HTTP 401) while reading ${what}, even after refreshing it. Check the refreshToken, clientId and clientSecret settings under Plugins, then try again. Nothing was listed.`)
    }
    return new Error(`Xero answered with HTTP ${response.status} while reading ${what}${detailOf(info)}. Nothing was listed; try again.`)
  }

  /** The organisation's tenant id from the connections endpoint, kept for this session. */
  async function tenantId() {
    if (state.tenantId) return state.tenantId
    const candidates = connectionsEndpoints(config)
    let lastInfo = { message: '', code: '' }
    for (const url of candidates) {
      const response = await apiFetch(url, {}, 'Xero connections')
      let text = ''
      try { text = await response.text() } catch { /* the status is what matters */ }
      const info = errorInfoOf(text)
      if (response.status === 404) { lastInfo = info; continue }
      if (!response.ok) throw apiFailure(response, info, 'Xero connections')
      let body
      try { body = JSON.parse(text) } catch {
        throw new Error('Xero connections did not answer with JSON. Check the `baseUrl` setting under Plugins, then try again. Nothing was listed.')
      }
      if (!Array.isArray(body)) throw new Error('Xero connections sent an unexpected reply (expected a list of connected organisations). Nothing was listed; try again.')
      const entries = body.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
      const idOf = entry => textOf(entry.tenantId) || textOf(entry.id)
      const organisation = entries.find(entry => textOf(entry.tenantType).toUpperCase() === 'ORGANISATION' && idOf(entry))
        ?? entries.find(entry => idOf(entry))
      const tenant = organisation ? idOf(organisation) : ''
      if (!tenant) throw new Error('Xero returned no connected organisation with a tenant id. Connect your Xero organisation to the app, then try again. Nothing was listed.')
      state.tenantId = tenant
      return tenant
    }
    throw new Error(`Xero connections could not be found (HTTP 404${detailOf(lastInfo)}). Check the \`baseUrl\` setting under Plugins, then try again. Nothing was listed.`)
  }

  /** Read one invoices page. Returns {notFound:true} only for a 404 so another candidate address can be tried. */
  async function invoicePage(url, tenant, page) {
    const response = await apiFetch(pageUrl(url, page), { 'Xero-Tenant-Id': tenant }, 'Xero invoices')
    let text = ''
    try { text = await response.text() } catch { /* the status is what matters */ }
    const info = errorInfoOf(text)
    if (response.status === 404) return { notFound: true, info }
    if (!response.ok) throw apiFailure(response, info, 'Xero invoices')
    let body
    try { body = JSON.parse(text) } catch {
      throw new Error(`Xero did not answer with JSON while reading invoices on page ${page}. Check that the \`baseUrl\` setting points to Xero's Accounting API, then try again. Nothing was listed.`)
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error(`Xero sent an unexpected reply while reading invoices on page ${page}. Nothing was listed; try again.`)
    }
    const list = body.Invoices
    if (!Array.isArray(list)) {
      throw new Error(`Xero sent an unexpected reply while reading invoices on page ${page} (expected a list of invoices). Nothing was listed; try again.`)
    }
    const pagination = body.Pagination
    let pageCount = null
    if (pagination && typeof pagination === 'object' && !Array.isArray(pagination)) {
      const count = Number(pagination.pageCount)
      if (Number.isInteger(count) && count >= 1) pageCount = count
    }
    return { notFound: false, invoices: list, pageCount }
  }

  /** Every invoice of the configured organisation, in Xero's order, across every page. */
  async function readInvoices() {
    const tenant = await tenantId()
    const candidates = invoicesEndpoints(config)
    let endpoint = null
    let first = null
    for (const candidate of candidates) {
      const answer = await invoicePage(candidate, tenant, 1)
      if (answer.notFound) continue
      endpoint = candidate
      first = answer
      break
    }
    if (!endpoint) {
      throw new Error('Xero invoices could not be found at the configured address (HTTP 404). Check the `baseUrl` setting under Plugins, then try again. Nothing was listed.')
    }
    const invoices = []
    let page = 1
    let answer = first
    for (;;) {
      if (answer.notFound) throw new Error(`Xero invoices page ${page} could not be found (HTTP 404). Nothing was listed; try again.`)
      for (const item of answer.invoices) invoices.push(invoiceFrom(item))
      // An empty page is the end. When Xero states how many pages there are, the last stated page is the end too.
      if (answer.invoices.length === 0) break
      if (answer.pageCount !== null && page >= answer.pageCount) break
      page += 1
      if (page > MAX_PAGES) throw new Error('Xero kept reporting more invoice pages than expected. Nothing was listed; try again later.')
      answer = await invoicePage(endpoint, tenant, page)
    }
    return invoices
  }

  return { state, refreshAccessToken, tenantId, readInvoices }
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('Send the Status to filter by.')
  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const status = input.status ?? ''
  if (typeof status !== 'string') throw new Error('Status must be text, such as AUTHORISED. Leave it empty to show every invoice.')
  const session = deps.session ?? createSession(config, deps)
  const invoices = await session.readInvoices()
  const rows = matching(invoices, status).map(toRow)
  const result = { summary: summaryFor(rows.length), rows }
  if (rows.length === 0) result.notice = textOf(status) ? NO_MATCHES : NO_INVOICES
  return result
}

/** The answer the agent reads: the count, any notice, then one line per invoice. */
export function agentText(result) {
  const lines = [result.summary]
  if (result.notice) lines.push(result.notice)
  for (const row of result.rows ?? []) lines.push(`${row.Number} | ${row.Contact} | ${row.Status}`)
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
    try { sent = JSON.parse(body || '{}') } catch { return reply(400, { error: 'Send a JSON object with the Status to filter by.' }) }
    if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Send a JSON object with the Status to filter by.' })
    const input = { status: sent.status }
    if (sent.action !== undefined) input.action = sent.action
    reply(200, await run(input, config, deps))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  // One session for the route and the tool: the rotated refresh token and tenant id survive between calls.
  // The Harness can finish starting its credential service after this plugin is applied.
  const session = createSession(config, {
    get credentials() { return ctx.get?.('credentials') },
    requireStore: true,
  })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'invoice_watch_run',
    description: 'List the invoices in the configured Xero organisation, with each invoice\'s number, contact name and status, and a count such as "12 invoices". Every page is read. Optionally narrow to invoices of one status, ignoring case and surrounding spaces; leave the status out to list every invoice.',
    parameters: {
      status: { type: 'string', description: 'Optional invoice status to show, such as AUTHORISED, PAID or DRAFT (ignoring case and surrounding spaces). Leave out or leave empty to list every invoice.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } }, notice: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      return run({ ...(args ?? {}) }, config, { session })
    },
  })), 'invoice-watch.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config, { session }) }), 'invoice-watch.route')
  })
}
