/**
 * Jira Cloud REST API v3 for Sprint Desk.
 *
 * The connector owns the HTTP conversation with Jira: HTTP Basic credentials built from the
 * account email and API token, enhanced issue search (POST /rest/api/3/search/jql) with opaque
 * nextPageToken pagination, bounded Retry-After handling, and comments written as Atlassian
 * Document Format (ADF). Its two native tools and the `jira` service apps call use the same
 * functions. The API token is kept in DSH's credential store and read at each call.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'jira'
export const inject = ['tools']

/** The name the credential is stored under in dsh's credential store. */
export const CREDENTIAL = 'JIRA_API_TOKEN'
export const ROUTE = '/jira/credential'
/** The Jira Cloud site address used when `baseUrl` is left empty. */
export const DEFAULT_BASE_URL = 'https://your-domain.atlassian.net'
/** The service an app asks for with `ctx.inject(['jira'], …)`. */
export const SERVICE = 'jira'

export const DEFAULT_JQL = 'project = HSP ORDER BY created DESC'
export const PAGE_SIZE = 100
/** The fields named on every search request; Jira returns ids only when none are named. */
export const ISSUE_FIELDS = Object.freeze(['summary', 'status', 'assignee', 'created'])
/** Retries after the first attempt for one request. */
export const MAX_RETRIES = 3
/** The longest single wait this connector sits through; longer hints are reported instead. */
export const MAX_WAIT_SECONDS = 60
const MAX_PAGES = 10_000

export const NO_TOKEN = 'No API token is saved for the Jira connector. Open Plugins, choose Jira, and save your Atlassian API token in the form on its page (`apiToken`).'
export const NO_EMAIL = 'Jira needs the account email for HTTP basic authentication. Set the `email` setting for the Jira connector under Plugins to the address of your Atlassian account.'

export const Config = Schema.object({
  email: Schema.string().default('').description('Email address of the Atlassian account that owns the API token. Sent with the token as HTTP basic authentication.'),
  apiToken: Schema.string().role('secret').default('').description('For a trial only: a token given here is used when no token is saved in the form on the Jira page under Plugins. A token the user saves there takes precedence over this setting. Leave it empty in use.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of your Jira Cloud site, such as https://example.atlassian.net. Leave the default only as a placeholder, or point it at a compatible test server.'),
})

/** A failure with the HTTP status that caused it, when there was one. */
export class JiraError extends Error {
  constructor(message, { status } = {}) {
    super(message)
    this.name = 'JiraError'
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
function safeDetail(token, value) {
  let text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  for (const secret of [token, token ? Buffer.from(token, 'utf8').toString('base64') : '']) {
    if (secret) text = text.split(secret).join('[redacted]')
  }
  text = text.replace(/[\r\n\t]+/g, ' ').trim()
  return text.length > 300 ? `${text.slice(0, 297)}…` : text
}

/** The base address without trailing slashes; any path prefix is kept. */
export function resolveBaseUrl(value) {
  const raw = textOf(value) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new JiraError('The `baseUrl` setting for the Jira connector is not a valid web address. Use your Jira Cloud site address, such as https://your-domain.atlassian.net, or the address of a compatible test server.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new JiraError('The `baseUrl` setting for the Jira connector must be an http or https web address.')
  }
  if (parsed.username || parsed.password) {
    throw new JiraError('The `baseUrl` setting for the Jira connector must not contain a username or password; the connector authenticates with the `email` and `apiToken` settings.')
  }
  if (parsed.search || parsed.hash) {
    throw new JiraError('The `baseUrl` setting for the Jira connector must be a plain site address without a query or fragment.')
  }
  return raw.replace(/\/+$/, '')
}

/** The account email and API token, validated before any request is made. */
export function credentialsOf(config = {}) {
  const email = typeof config?.email === 'string' ? config.email.trim() : ''
  const token = typeof config?.apiToken === 'string' ? config.apiToken.trim() : ''
  if (!email && !token) {
    throw new JiraError('Jira is missing its account email and API token. Set `email` for the Jira connector under Plugins, and save your Atlassian API token in the form on its page (`apiToken`).')
  }
  if (!email) throw new JiraError(NO_EMAIL)
  if (!token) throw new JiraError(NO_TOKEN)
  if (/[\r\n]/.test(email)) throw new JiraError('The `email` setting for the Jira connector must be a single-line email address.')
  if (/[\r\n]/.test(token)) throw new JiraError('The saved API token (`apiToken`) for the Jira connector contains a line break. Save the token again in the form on the Jira page under Plugins.')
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

/** Jira's own reason for a refusal, when it gives one. */
function jiraReason(payload, text, token) {
  if (isObject(payload)) {
    const parts = []
    if (Array.isArray(payload.errorMessages)) {
      for (const message of payload.errorMessages) {
        const safe = safeDetail(token, typeof message === 'string' ? message : '')
        if (safe) parts.push(safe)
      }
    }
    if (isObject(payload.errors)) {
      for (const [field, message] of Object.entries(payload.errors)) {
        const safe = safeDetail(token, typeof message === 'string' ? message : '')
        if (safe) parts.push(`${field}: ${safe}`)
      }
    }
    if (parts.length) return parts.join(' ')
  }
  return safeDetail(token, typeof text === 'string' ? text : '')
}

function failureFor(status, payload, raw, { token, action, issueKey }) {
  const reason = jiraReason(payload, raw, token)
  const said = reason ? ` Jira said: ${reason}` : ''
  if (status === 401) {
    return new JiraError(`Jira refused the credentials (HTTP 401) while ${action}. Check the email and API token for the Jira connector under Plugins: the account address in the \`email\` setting and the API token saved in the form on its page.${said}`, { status })
  }
  if (status === 403) {
    return new JiraError(`Jira denied permission while ${action} (HTTP 403). Check that the Atlassian account can browse this project and act on this issue.${said}`, { status })
  }
  if (status === 404) {
    if (issueKey) return new JiraError(`Jira could not find issue ${issueKey}, or the account has no permission to comment on it (HTTP 404) while ${action}. Check the issue key and the account's Jira permissions.${said}`, { status })
    return new JiraError(`Jira could not find the requested resource (HTTP 404) while ${action}. Check the \`baseUrl\` setting; it should be your Jira Cloud site address.${said}`, { status })
  }
  if (status === 413) {
    return new JiraError(`Jira refused the comment because the issue's comment limit was reached (HTTP 413) while ${action}.${said}`, { status })
  }
  if (status === 400) {
    if (issueKey) return new JiraError(`Jira rejected the comment as invalid (HTTP 400) while ${action}. Check the comment text.${said}`, { status })
    return new JiraError(`Jira rejected the search as invalid (HTTP 400) while ${action}. Check the JQL in the \`jql\` argument.${said}`, { status })
  }
  if (status === 503 && issueKey) {
    return new JiraError(`Jira answered HTTP 503 while ${action}. The comment may or may not have been posted; check the issue to reconcile it before trying again, so a comment that was recorded is not posted twice.${said}`, { status })
  }
  return new JiraError(`Jira answered HTTP ${status} while ${action}.${said}`, { status })
}

/**
 * Send one JSON request and return the successful reply. A 429 is retried after Retry-After
 * (or 1, 2, 4 seconds when Jira names no wait). For reads, a 503 is retried only when it
 * names a wait. A comment write is never retried after a 503, even when it names a wait,
 * because Jira may already have recorded the comment. Each retry repeats the same method,
 * address and body, at most MAX_RETRIES times.
 */
async function requestJson(url, init, { token, action, issueKey, baseUrl, deps = {} }) {
  const fetchImpl = deps.fetch ?? deps.fetchImpl ?? globalThis.fetch
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  if (typeof fetchImpl !== 'function') throw new JiraError('This runtime cannot make web requests, so Jira cannot be reached.')

  for (let attempt = 0; ; attempt++) {
    let response
    try {
      response = await fetchImpl(url, init)
    } catch (cause) {
      const code = cause?.cause?.code ?? cause?.code ?? cause?.message ?? String(cause)
      const detail = safeDetail(token, code) || 'network error'
      const unsure = issueKey ? ' The comment may not have been posted; check the issue before trying again.' : ' Nothing was returned.'
      throw new JiraError(`Could not reach Jira at ${baseUrl} while ${action} (${detail}).${unsure} Check the \`baseUrl\` setting and the network connection.`)
    }

    let raw = ''
    try { raw = await response.text() } catch { /* handled by the status and parse checks */ }
    let payload
    if (raw !== '') { try { payload = JSON.parse(raw) } catch { /* not JSON */ } }

    const status = response.status
    // A 503 on a comment write is ambiguous: Jira may have recorded the comment before it
    // failed. Never repeat the POST automatically, with or without Retry-After; report it so
    // the caller can check the issue and reconcile it first.
    if (status === 503 && issueKey) throw failureFor(status, payload, raw, { token, action, issueKey })
    if (status === 429 || status === 503) {
      const hint = retryAfterSeconds(response.headers?.get?.('retry-after'), now())
      let wait
      if (hint !== undefined) wait = { seconds: hint, named: true }
      else if (status === 429) wait = { seconds: 2 ** attempt, named: false }
      else {
        // A 503 that does not name a wait is an ordinary failure, not a rate-limit answer.
        throw failureFor(status, payload, raw, { token, action, issueKey })
      }
      if (wait.seconds > MAX_WAIT_SECONDS) {
        throw new JiraError(`Jira asked to wait ${Math.ceil(wait.seconds)} seconds before this request can be retried (HTTP ${status}) while ${action}, longer than the ${MAX_WAIT_SECONDS}-second limit for one wait. ${issueKey ? 'The comment was not posted.' : 'Nothing was returned.'} Try again later.`, { status })
      }
      if (attempt >= MAX_RETRIES) {
        const how = wait.named ? `Jira is still refusing requests (HTTP ${status}) after ${MAX_RETRIES} retries while ${action}.` : `Jira is still rate limiting requests (HTTP ${status}) after ${MAX_RETRIES} retries while ${action}.`
        throw new JiraError(`${how} ${issueKey ? 'The comment was not posted.' : 'Nothing was returned.'} Try again later.`, { status })
      }
      await sleep(wait.seconds * 1000)
      continue
    }
    if (response.ok) return { status, payload, raw }
    throw failureFor(status, payload, raw, { token, action, issueKey })
  }
}

function headersFor(email, token) {
  return {
    Authorization: basicAuth(email, token),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

/** Turn one Jira issue into a plain row. Anything unreadable fails the whole read. */
export function normalizeIssue(raw, baseUrl) {
  if (!isObject(raw)) throw new JiraError('Jira sent an unexpected item among the issues. Nothing was returned; try again.')
  const key = textOf(raw.key)
  if (!key || !isObject(raw.fields)) throw new JiraError('Jira sent an issue without a readable key or fields. Nothing was returned; try again.')
  const fields = raw.fields
  const created = textOf(fields.created)
  if (!created || !Number.isFinite(Date.parse(created))) {
    throw new JiraError(`Jira sent issue ${key} without a readable creation time. Nothing was returned; try again.`)
  }
  const assigneeName = textOf(fields.assignee?.displayName)
  return {
    id: typeof raw.id === 'string' ? raw.id : raw.id === undefined || raw.id === null ? '' : String(raw.id),
    key,
    summary: textOf(fields.summary),
    status: textOf(fields.status?.name),
    assignee: assigneeName || 'Unassigned',
    created,
    link: `${baseUrl}/browse/${encodeURIComponent(key)}`,
  }
}

function issueNumber(key) {
  const match = /-(\d+)$/.exec(key)
  return match ? Number(match[1]) : -1
}

/** Newest created first; equal timestamps fall back to the higher issue number, then the key. */
function newestFirst(a, b) {
  const byTime = Date.parse(b.created) - Date.parse(a.created)
  if (byTime !== 0) return byTime
  const byNumber = issueNumber(b.key) - issueNumber(a.key)
  if (byNumber !== 0) return byNumber
  return b.key.localeCompare(a.key)
}

/**
 * Read every issue matching the JQL, following nextPageToken until it is absent. Requests are
 * sequential. Any failed or malformed page throws and no partial list is returned.
 */
export async function searchIssues(config = {}, jql = DEFAULT_JQL, deps = {}) {
  const { email, token } = credentialsOf(config)
  const baseUrl = resolveBaseUrl(config?.baseUrl)
  let query = typeof jql === 'string' ? jql.trim() : ''
  if (jql !== undefined && jql !== null && typeof jql !== 'string') throw new JiraError('The JQL search must be a string, for example "project = HSP ORDER BY created DESC".')
  if (!query) query = DEFAULT_JQL
  const url = `${baseUrl}/rest/api/3/search/jql`
  const headers = headersFor(email, token)
  const action = 'reading issues'
  const issues = []
  const usedTokens = new Set()
  let cursor
  let pages = 0

  for (;;) {
    const body = { jql: query, fields: [...ISSUE_FIELDS], maxResults: PAGE_SIZE }
    if (cursor !== undefined) body.nextPageToken = cursor
    const { status, payload } = await requestJson(url, { method: 'POST', headers, body: JSON.stringify(body) }, { token, action, baseUrl, deps })
    if (status !== 200) throw new JiraError(`Jira answered HTTP ${status} instead of 200 while reading issues. Nothing was returned; try again.`, { status })
    if (!isObject(payload) || !Array.isArray(payload.issues)) {
      throw new JiraError('Jira sent an unexpected search reply (expected an issues array). Nothing was returned; try again.')
    }
    for (const raw of payload.issues) issues.push(normalizeIssue(raw, baseUrl))
    pages++
    const next = payload.nextPageToken
    if (next === undefined || next === null) break
    if (typeof next !== 'string' || next.trim() === '') {
      throw new JiraError('Jira sent a malformed nextPageToken while reading issues. Nothing was returned; the list would be incomplete.')
    }
    if (usedTokens.has(next)) {
      throw new JiraError('Jira repeated a nextPageToken while reading issues, so following it would read the same page again. Nothing was returned; the list would be incomplete.')
    }
    if (pages >= MAX_PAGES) {
      throw new JiraError(`Jira still reported more issue pages after ${MAX_PAGES} pages. Nothing was returned; the list would be incomplete.`)
    }
    usedTokens.add(next)
    cursor = next
  }

  issues.sort(newestFirst)
  return { count: issues.length, issues }
}

/** The ADF document for one plain-text comment. */
export function commentDocument(text) {
  return {
    version: 1,
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  }
}

/**
 * Post one comment to a Jira issue. The body is an Atlassian Document Format document, never a
 * plain string. A 429 refusal is retried after a bounded wait. An HTTP 503 and an ambiguous
 * network failure are not retried, because Jira may already have recorded the comment; the
 * error asks the caller to check the issue and reconcile it before posting again.
 */
export async function addComment(config = {}, issueKey, text, deps = {}) {
  const { email, token } = credentialsOf(config)
  const baseUrl = resolveBaseUrl(config?.baseUrl)
  const key = typeof issueKey === 'string' ? issueKey.trim() : ''
  if (!key) throw new JiraError('Jira needs the issue key to comment on, for example HSP-137.')
  if (/[\s/\\?#]/.test(key)) throw new JiraError('The issue key for a Jira comment must be a single key such as HSP-137, with no spaces or slashes.')
  const commentText = typeof text === 'string' ? text : ''
  if (!commentText.trim()) throw new JiraError('The Jira comment text must not be empty.')
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(commentText)) throw new JiraError('The Jira comment text contains control characters that cannot be sent.')
  const action = `adding a comment to ${key}`
  const url = `${baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}/comment`
  const body = JSON.stringify({ body: commentDocument(commentText) })
  const { status, payload } = await requestJson(url, { method: 'POST', headers: headersFor(email, token), body }, { token, action, issueKey: key, baseUrl, deps })
  if (status !== 201) throw new JiraError(`Jira answered HTTP ${status} instead of 201 while ${action}; the comment was not confirmed. Check the issue before trying again.`, { status })
  const id = isObject(payload) && payload.id !== undefined && payload.id !== null ? String(payload.id) : ''
  return { id, issueKey: key, text: commentText, message: `Comment added to ${key}.` }
}

/** The service the app receives: both operations over the same configured connector. */
export function serviceFor(ctx, config = {}, deps = {}) {
  const configured = async () => ({ ...config, apiToken: await keyOf(ctx, config) })
  return {
    readIssues: async (input = {}) => searchIssues(await configured(), input?.jql, deps),
    addComment: async (issueKey, text) => addComment(await configured(), issueKey, text, deps),
  }
}

const issueRowSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    key: { type: 'string' },
    summary: { type: 'string' },
    status: { type: 'string' },
    assignee: { type: 'string' },
    created: { type: 'string' },
    link: { type: 'string' },
  },
}

function issueLine(issue) {
  return `- ${issue.key}: ${issue.summary} [${issue.status}] — ${issue.assignee} — ${issue.link}`
}

/**
 * The route the form calls. GET says whether a key is saved (never the key); POST saves one;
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
        if (received > 20_000) return reply(413, { error: 'the key is too long' })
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
    name: 'jira_search_issues',
    description: 'Read Jira Cloud issues with enhanced search, following every page cursor until all pages are read and returning all matching issues newest first. Without jql it reads every issue in project HSP ordered by creation date descending. Each row carries the issue identifier, summary, status, assignee (Unassigned when nobody is assigned), created timestamp and browse link. Waits out Jira rate limits within bounds. Use jira_add_comment to post a comment.',
    parameters: {
      jql: { type: 'string', description: 'Optional JQL search, for example "project = HSP ORDER BY created DESC". Omit it to read every issue in project HSP, newest first.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          issues: { type: 'array', items: issueRowSchema },
        },
      },
      render: (_args, value) => {
        const heading = `${value.count} ${value.count === 1 ? 'issue' : 'issues'} in project HSP, newest first.`
        return [{ type: 'text', text: [heading, ...value.issues.map(issueLine)].join('\n') }]
      },
    },
    async execute(args) {
      return service.readIssues({ jql: args?.jql })
    },
  })), 'jira.search-issues')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'jira_add_comment',
    description: 'Add a plain-text comment to one Jira Cloud issue as an Atlassian Document Format (ADF) document through the Jira comments endpoint. Returns the created comment id, issue identifier and text. Use jira_search_issues first to find the issue identifier.',
    parameters: {
      issueKey: { type: 'string', required: true, description: 'Key of the Jira issue to comment on, for example HSP-137.' },
      text: { type: 'string', required: true, description: 'Plain text of the comment to post, for example "Checked at review".' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          issueKey: { type: 'string' },
          text: { type: 'string' },
          message: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    async execute(args) {
      return service.addComment(args?.issueKey, args?.text)
    },
  })), 'jira.add-comment')

  // dsh's web server serves the form and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tools still work there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'jira.credential-route')
  })
}
