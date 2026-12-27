/**
 * Cycle Board: every active issue in Linear team ENG, newest first, narrowed by state.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the
 * agent calls the same `run` through the `cycle_board` tool, so both see the same rows and count.
 *
 * Linear serves GraphQL at one endpoint. The issues query leaves out `first` so Linear's default
 * page size applies, leaves out `includeArchived` so only active issues come back, and follows
 * `pageInfo.endCursor` until `hasNextPage` is false. A reply is only used when it has no GraphQL
 * `errors`, even if its HTTP status is 200. Every page is read before the state filter is applied
 * here, so the count, the rows and the tool always agree.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'cycle-board'
export const inject = ['tools']
export const ROUTE = '/cycle-board/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Apply']

export const TEAM_KEY = 'ENG'
export const DEFAULT_BASE_URL = 'https://api.linear.app/graphql'
export const MAX_RETRIES = 3
export const MAX_WAIT_MS = 60_000
const MAX_PAGES = 10_000

/**
 * The one query sent for every page. `first` is deliberately absent: Linear then returns its
 * default page of 50. `includeArchived` is absent too, and archived issues are left out here as
 * well. `orderBy: createdAt` with forward pagination is newest first.
 */
export const ISSUES_QUERY = `query CycleBoardIssues($after: String) {
  issues(
    filter: { team: { key: { eq: "ENG" } } }
    after: $after
    orderBy: createdAt
  ) {
    nodes {
      id
      identifier
      title
      createdAt
      archivedAt
      state { name }
      assignee { name }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`

/** Settings the Harness validates and passes to `apply`. The key is never written in the bundle. */
export const Config = Schema.object({
  apiKey: Schema.string().role('secret').default('').description('Linear personal API key sent raw in the Authorization header. It needs read access to issues in team ENG.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Linear GraphQL endpoint. Keep https://api.linear.app/graphql for Linear, or point it at a compatible server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The key from settings. A missing key is reported in words without calling Linear. */
export function apiKeyOf(config = {}) {
  const apiKey = textOf(config?.apiKey)
  if (!apiKey) {
    throw new Error('No Linear API key is set. Add a personal API key that can read issues for team ENG to the `apiKey` setting under Plugins, then try again.')
  }
  return apiKey
}

/** The GraphQL endpoint from the `baseUrl` setting. A path prefix or /graphql is kept as given. */
export function issuesEndpoint(config = {}) {
  const raw = textOf(config?.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://api.linear.app/graphql, or a compatible GraphQL endpoint, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://api.linear.app/graphql.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your API key in the `apiKey` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain GraphQL endpoint address without a query or fragment, such as https://api.linear.app/graphql.')
  }
  // Trailing slashes are not part of the endpoint; a bare host still has the path "/".
  return new URL(raw.replace(/\/+$/, ''))
}

const malformedIssue = detail => new Error(`Linear sent an issue in an unexpected shape (${detail}). Nothing was listed; try again.`)
const malformedReply = detail => new Error(`Linear sent an unexpected reply while reading issues for team ENG (${detail}). Nothing was listed; try again.`)

/** True for an item Linear marks as archived; only active issues are listed. */
export function isArchived(item) {
  return item !== null && typeof item === 'object' && item.archivedAt !== null && item.archivedAt !== undefined
}

/** One API issue as an internal issue, or null for an archived one. Validates what the app relies on. */
export function issueFrom(item) {
  if (isArchived(item)) return null
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw malformedIssue('not an object')
  if (typeof item.identifier !== 'string' || !item.identifier.trim()) throw malformedIssue('missing identifier')
  if (typeof item.title !== 'string') throw malformedIssue('missing title')
  if (item.state === null || typeof item.state !== 'object' || Array.isArray(item.state) || typeof item.state.name !== 'string' || !item.state.name.trim()) {
    throw malformedIssue('missing workflow state')
  }
  let assignee = 'Unassigned'
  if (item.assignee !== null && item.assignee !== undefined) {
    if (typeof item.assignee !== 'object' || Array.isArray(item.assignee)) throw malformedIssue('unreadable assignee')
    const assigneeName = item.assignee.name
    if (assigneeName !== null && assigneeName !== undefined) {
      if (typeof assigneeName !== 'string') throw malformedIssue('unreadable assignee name')
      if (assigneeName.trim()) assignee = assigneeName.trim()
    }
  }
  if (typeof item.createdAt !== 'string') throw malformedIssue('missing creation time')
  const createdAt = Date.parse(item.createdAt)
  if (!Number.isFinite(createdAt)) throw malformedIssue('unreadable creation time')
  return {
    identifier: item.identifier.trim(),
    title: item.title,
    state: item.state.name.trim(),
    assignee,
    createdAt,
  }
}

/** Newest first by creation time. Ties keep the order Linear returned them in. */
export function newestFirst(a, b) {
  return b.createdAt - a.createdAt
}

/** Issues in exactly this state, ignoring case and surrounding spaces. An empty state keeps them all. */
export function matching(issues, state) {
  const wanted = textOf(state).toLowerCase()
  if (!wanted) return issues.slice()
  return issues.filter(issue => issue.state.toLowerCase() === wanted)
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} ${count === 1 ? 'issue' : 'issues'}`
}

/** The four columns the screen shows, headed by the plan's own words. */
export function toRow(issue) {
  return {
    Identifier: issue.identifier,
    Title: issue.title,
    State: issue.state,
    Assignee: issue.assignee,
  }
}

/**
 * How long Linear asked us to wait, in milliseconds, from Retry-After (seconds or an HTTP date)
 * first, else from an exhausted X-RateLimit-Reset (epoch milliseconds).
 */
export function retryDelayMs(headers, now = Date.now()) {
  if (!headers || typeof headers.get !== 'function') return null
  const retryAfter = headers.get('retry-after')
  if (retryAfter !== null && retryAfter !== undefined && String(retryAfter).trim() !== '') {
    const value = String(retryAfter).trim()
    if (/^\d+(?:\.\d+)?$/.test(value)) {
      const seconds = Number(value)
      if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
    } else {
      const when = Date.parse(value)
      if (Number.isFinite(when)) return Math.max(0, when - now)
    }
  }
  const remaining = headers.get('x-ratelimit-remaining')
  const reset = headers.get('x-ratelimit-reset')
  if (reset !== null && reset !== undefined && /^\d+(?:\.\d+)?$/.test(String(reset).trim())) {
    if (remaining === null || remaining === undefined || String(remaining).trim() === '0') {
      const at = Number(String(reset).trim())
      if (Number.isFinite(at)) return Math.max(0, at - now)
    }
  }
  return null
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const networkFailure = (url, cause) => {
  const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
  return new Error(`Could not reach Linear at ${url.origin}. Check your network connection and the \`baseUrl\` setting (${detail}). Nothing was listed; try again.`)
}

const authCode = extensions => typeof extensions?.code === 'string' ? extensions.code : ''

function looksLikeAuth(message, extensions) {
  if (/AUTH|UNAUTH|FORBIDDEN|PERMISSION|INVALID.*(TOKEN|KEY)/i.test(authCode(extensions))) return true
  return /\b(authenticat\w*|unauthori[sz]ed|forbidden|api[\s_-]?key|invalid (?:api )?(?:key|token)|missing (?:api )?(?:key|token)|expired (?:api )?(?:key|token)|not authorized|not authorised|access denied|permission denied|not logged in)\b/i.test(message)
}

/** Read the GraphQL `errors` member of a parsed reply. Any non-empty array is a failure. */
export function errorsIn(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { kind: 'none' }
  if (body.errors === null || body.errors === undefined) return { kind: 'none' }
  if (!Array.isArray(body.errors)) return { kind: 'malformed' }
  if (body.errors.length === 0) return { kind: 'none' }
  let auth = false
  const messages = body.errors.map(error => {
    if (error === null || typeof error !== 'object') return 'Linear returned an error without a message'
    const message = typeof error.message === 'string' ? error.message.trim() : ''
    if (looksLikeAuth(message, error.extensions)) auth = true
    return message || 'Linear returned an error without a message'
  })
  return { kind: 'errors', messages, auth }
}

const graphQLError = info => {
  const quoted = info.messages.map(message => `"${message}"`).join('; ')
  const hint = info.auth ? ' Check the `apiKey` setting under Plugins.' : ''
  return new Error(`Linear reported an error while reading issues for team ENG: ${quoted}.${hint} Nothing was listed; try again.`)
}

/**
 * One page's HTTP exchange, retrying the identical call when Linear answers 429 with a wait of a
 * minute or less. Nothing is returned for a 429; the caller only sees a page once it was accepted.
 */
async function fetchPage(endpoint, apiKey, after, fetchImpl, sleep, now) {
  // A Linear personal API key is sent as-is in Authorization, with no "Bearer" prefix.
  const headers = {
    Authorization: apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
  const payload = JSON.stringify({ query: ISSUES_QUERY, variables: { after } })
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(endpoint.href, { method: 'POST', headers, body: payload })
    } catch (cause) {
      throw networkFailure(endpoint, cause)
    }
    let text
    try {
      text = await response.text()
    } catch (cause) {
      throw new Error(`Could not read Linear's reply (${cause?.message ?? cause}). Nothing was listed; try again.`)
    }
    let parsed
    let parseFailed = false
    try {
      parsed = JSON.parse(text)
    } catch {
      parseFailed = true
    }
    const errors = parseFailed ? { kind: 'none' } : errorsIn(parsed)
    const status = response.status
    if (status === 429) {
      const detail = errors.kind === 'errors' ? ` Linear's message: ${errors.messages.map(message => `"${message}"`).join('; ')}.` : ''
      const asked = retryDelayMs(response.headers, now())
      if (asked !== null && asked > MAX_WAIT_MS) {
        throw new Error(`Linear's rate limit is reached (HTTP 429) and it asks to wait about ${Math.ceil(asked / 1000)} seconds. Nothing was listed; try again after that.${detail}`)
      }
      if (retries >= MAX_RETRIES) {
        throw new Error(`Linear is still limiting requests (HTTP 429) after ${MAX_RETRIES} retries. Nothing was listed; try again later.${detail}`)
      }
      const wait = asked ?? Math.min(1000 * 2 ** retries, MAX_WAIT_MS)
      retries += 1
      await sleep(wait)
      continue
    }
    const ok = typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300
    return { status, ok, parsed, parseFailed, errors }
  }
}

/** Validate one accepted reply and return its issues connection. `errors` wins over `data`. */
function connectionFrom({ status, ok, parsed, parseFailed, errors }) {
  if (errors.kind === 'malformed') throw malformedReply('errors was not a list')
  if (errors.kind === 'errors') throw graphQLError(errors)
  if (status === 401) {
    throw new Error('Linear refused the API key (HTTP 401). Check the `apiKey` setting under Plugins and use a valid personal API key that can read issues for team ENG, then try again. Nothing was listed.')
  }
  if (status === 403) {
    throw new Error('Linear refused access to team ENG (HTTP 403). Check that the API key in the `apiKey` setting under Plugins can read this team\'s issues. Nothing was listed.')
  }
  if (!ok) {
    throw new Error(`Linear answered with HTTP ${status} while reading issues for team ENG. Nothing was listed; try again in a little while.`)
  }
  if (parseFailed) throw new Error('Linear sent a reply that could not be read as JSON. Nothing was listed; try again.')
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw malformedReply('expected a GraphQL response object')
  const data = parsed.data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw malformedReply('missing data')
  const connection = data.issues
  if (connection === null || typeof connection !== 'object' || Array.isArray(connection)) throw malformedReply('missing issues connection')
  if (!Array.isArray(connection.nodes)) throw malformedReply('missing issues list')
  const info = connection.pageInfo
  if (info === null || typeof info !== 'object' || Array.isArray(info)) throw malformedReply('missing page info')
  if (typeof info.hasNextPage !== 'boolean') throw malformedReply('missing has-next-page flag')
  return connection
}

/**
 * Every active issue in ENG, read across all pages, newest first.
 * `deps` (fetch, sleep, now) exists so tests can supply stand-ins; the app uses the defaults.
 */
export async function readIssues(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Linear cannot be read.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const apiKey = apiKeyOf(config)
  const endpoint = issuesEndpoint(config)
  const seen = new Set()
  const issues = []
  let after = null
  let pages = 0
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error('Linear kept reporting more pages than expected. Nothing was listed; try again later.')
    const page = await fetchPage(endpoint, apiKey, after, fetchImpl, sleep, now)
    const connection = connectionFrom(page)
    for (const item of connection.nodes) {
      const issue = issueFrom(item)
      if (issue) issues.push(issue)
    }
    if (!connection.pageInfo.hasNextPage) break
    const cursor = connection.pageInfo.endCursor
    if (typeof cursor !== 'string' || !cursor.trim()) throw malformedReply('hasNextPage is true but endCursor is missing')
    if (seen.has(cursor)) throw new Error('Linear repeated a page cursor while reading the issues. Nothing was listed; try again later.')
    seen.add(cursor)
    after = cursor
  }
  return issues.sort(newestFirst)
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const action = input?.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const issues = await readIssues(config ?? Config({}), deps)
  const rows = matching(issues, input?.state).map(toRow)
  return { summary: summaryFor(rows.length), rows }
}

/** The answer the agent reads: the count first, then one line per issue. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`${row.Identifier} — ${row.Title} — State: ${row.State} — Assignee: ${row.Assignee}`)
  }
  return lines.join('\n')
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, config = Config({})) {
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
    const sent = JSON.parse(body || '{}')
    reply(200, await run({ ...sent }, config))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'cycle_board',
    description: 'List the active issues in Linear team ENG, newest first, with identifier, title, state and assignee. Reads every page of up to 50 issues and can narrow to one workflow state. Use it for questions about active ENG issues, their count, or which issues are in a state such as In Progress.',
    parameters: {
      state: { type: 'string', description: 'Optional exact workflow state name to narrow to, such as "In Progress". Matching ignores case and surrounding spaces. Leave out to list every active ENG issue.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      return run({ ...args }, config)
    },
  })), 'cycle-board.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'cycle-board.route')
  })
}
