/**
 * Issue Triage: every open issue in acme/widgets, newest first, narrowed by label.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the
 * agent calls the same `run` through the `issue_triage` tool, so both see the same rows and count.
 *
 * GitHub's issues endpoint also returns pull requests and paginates with a Link header. We read
 * every page, leave out anything with a non-null `pull_request`, then filter by label here so the
 * count, the rows and the tool always agree.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'issue-triage'
export const inject = ['tools']
export const ROUTE = '/issue-triage/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Apply']

export const REPOSITORY = 'acme/widgets'
export const DEFAULT_BASE_URL = 'https://api.github.com'
export const PER_PAGE = 100
export const MAX_RETRIES = 3
export const MAX_WAIT_MS = 60_000
const MAX_PAGES = 10_000

/** Settings the Harness validates and passes to `apply`. The token is never written in the bundle. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('GitHub personal access token used to read Issues for acme/widgets. A fine-grained token needs Issues read access; a classic token needs repo scope for a private repository.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the GitHub REST API. Keep https://api.github.com for github.com, or use your GitHub Enterprise API address such as https://github.example.com/api/v3.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The token from settings. A missing token is reported in words without calling GitHub. */
export function tokenOf(config = {}) {
  const token = textOf(config.token)
  if (!token) {
    throw new Error('No GitHub token is set. Add a personal access token that can read Issues for acme/widgets to the `token` setting under Plugins, then try again.')
  }
  return token
}

/** The first page's URL for acme/widgets, built from the `baseUrl` setting without losing a path prefix. */
export function issuesEndpoint(config = {}) {
  const raw = textOf(config.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://api.github.com, or your GitHub Enterprise API address such as https://github.example.com/api/v3, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://api.github.com.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your token in the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://api.github.com or https://github.example.com/api/v3.')
  }
  const root = raw.replace(/\/+$/, '')
  const url = new URL(`${root}/repos/${REPOSITORY}/issues`)
  url.searchParams.set('state', 'open')
  url.searchParams.set('per_page', String(PER_PAGE))
  url.searchParams.set('page', '1')
  // GitHub's defaults for this endpoint, written out so the order asked for is explicit.
  url.searchParams.set('sort', 'created')
  url.searchParams.set('direction', 'desc')
  return url
}

/** True for an item GitHub marks as a pull request, including an empty `pull_request` object. */
export function isPullRequest(item) {
  return item !== null && typeof item === 'object' && item.pull_request !== null && item.pull_request !== undefined
}

const malformed = detail => new Error(`GitHub sent an issue in an unexpected shape (${detail}). Nothing was listed; try again.`)

/** One API item as an internal issue, or null for a pull request. Validates the fields the app relies on. */
export function issueFrom(item) {
  if (isPullRequest(item)) return null
  if (item === null || typeof item !== 'object') throw malformed('not an object')
  if (!Number.isInteger(item.number)) throw malformed('missing issue number')
  if (typeof item.title !== 'string') throw malformed('missing title')
  if (typeof item.html_url !== 'string') throw malformed('missing GitHub link')
  let link
  try {
    link = new URL(item.html_url)
  } catch {
    throw malformed('invalid GitHub link')
  }
  if (link.protocol !== 'https:' && link.protocol !== 'http:') throw malformed('unsupported GitHub link')
  if (typeof item.created_at !== 'string') throw malformed('missing creation time')
  const createdAt = Date.parse(item.created_at)
  if (!Number.isFinite(createdAt)) throw malformed('unreadable creation time')
  if (!Array.isArray(item.labels)) throw malformed('missing labels list')
  const labels = item.labels.map(label => {
    if (label === null || typeof label !== 'object' || typeof label.name !== 'string') throw malformed('unreadable label')
    return label.name
  })
  return { number: item.number, title: item.title, labels, link: item.html_url, createdAt }
}

/** Newest first by creation time; the higher issue number first when two share a time. */
export function newestFirst(a, b) {
  return b.createdAt - a.createdAt || b.number - a.number
}

/** Issues carrying exactly this label, ignoring case and surrounding spaces. An empty label keeps them all. */
export function matching(issues, label) {
  const wanted = textOf(label).toLowerCase()
  if (!wanted) return issues.slice()
  return issues.filter(issue => issue.labels.some(name => name.toLowerCase() === wanted))
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} open ${count === 1 ? 'issue' : 'issues'}`
}

/** The four columns the screen shows, headed by the plan's own words. */
export function toRow(issue) {
  return {
    Number: issue.number,
    Title: issue.title,
    Labels: issue.labels.length ? issue.labels.join(', ') : 'None',
    Link: issue.link,
  }
}

/** Read a Link header (RFC 8288) and return the target of its rel="next", or null when there is none. */
export function nextLink(header) {
  if (!header) return null
  for (const part of String(header).split(/,(?=\s*<)/)) {
    const match = part.match(/^\s*<([^>]*)>\s*;(.*)$/s)
    if (!match) continue
    const rel = match[2].match(/(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^;\s]+))/i)
    if (!rel) continue
    const relations = (rel[1] ?? rel[2]).trim().split(/\s+/).map(value => value.toLowerCase())
    if (relations.includes('next')) return match[1].trim()
  }
  return null
}

/** How long GitHub asked us to wait, in milliseconds, from Retry-After or the rate-limit headers. */
export function retryDelayMs(headers, now = Date.now()) {
  const retryAfter = headers.get('retry-after')
  if (retryAfter !== null && retryAfter.trim() !== '') {
    const value = retryAfter.trim()
    if (/^\d+(?:\.\d+)?$/.test(value)) {
      const seconds = Number(value)
      if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
      return null
    }
    const when = Date.parse(value)
    if (Number.isFinite(when)) return Math.max(0, when - now)
    return null
  }
  if (headers.get('x-ratelimit-remaining')?.trim() === '0') {
    const resetText = headers.get('x-ratelimit-reset')?.trim() ?? ''
    if (/^\d+(?:\.\d+)?$/.test(resetText)) {
      const reset = Number(resetText)
      if (Number.isFinite(reset)) return Math.max(0, reset * 1000 - now)
    }
  }
  return null
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const discard = async response => {
  try { await response.arrayBuffer() } catch { /* the status is what matters */ }
}

const networkFailure = (url, cause) => {
  const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
  return new Error(`Could not reach GitHub at ${url.origin}. Check your network connection and the \`baseUrl\` setting (${detail}).`)
}

/** One page, retrying the same call when GitHub names a wait of a minute or less. */
async function fetchPage(url, token, fetchImpl, sleep, now) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(url.href, { method: 'GET', headers })
    } catch (cause) {
      throw networkFailure(url, cause)
    }
    const status = response.status
    if (status === 429 || status === 403) {
      const wait = retryDelayMs(response.headers, now())
      const limitNamed = status === 429
        || wait !== null
        || response.headers.get('x-ratelimit-remaining')?.trim() === '0'
        || response.headers.has('retry-after')
      if (limitNamed) {
        await discard(response)
        if (wait === null) {
          throw new Error(`GitHub limited the requests (HTTP ${status}) and did not give a wait time we could use. Nothing was listed; try again in a few minutes.`)
        }
        if (wait > MAX_WAIT_MS) {
          throw new Error(`GitHub's rate limit is reached and resets in about ${Math.ceil(wait / 1000)} seconds. Nothing was listed; try again after it resets.`)
        }
        if (retries >= MAX_RETRIES) {
          throw new Error(`GitHub is still limiting requests after ${MAX_RETRIES} retries. Nothing was listed; try again later.`)
        }
        retries += 1
        await sleep(wait)
        continue
      }
    }
    if (status === 401) {
      await discard(response)
      throw new Error('GitHub refused the token (HTTP 401). Check the `token` setting under Plugins and use a valid personal access token, then try again.')
    }
    if (status === 403) {
      await discard(response)
      throw new Error('GitHub refused access to acme/widgets (HTTP 403). Check that the token in the `token` setting under Plugins can read Issues for this repository.')
    }
    if (status === 404) {
      await discard(response)
      throw new Error('GitHub could not find acme/widgets, or your token cannot read its issues (HTTP 404). Check the `baseUrl` and `token` settings under Plugins, then try again.')
    }
    if (!response.ok) {
      await discard(response)
      throw new Error(`GitHub answered with HTTP ${status} while reading acme/widgets. Nothing was listed; try again in a little while.`)
    }
    let items
    try {
      items = await response.json()
    } catch {
      throw new Error('GitHub sent a reply that could not be read as JSON. Nothing was listed; try again.')
    }
    if (!Array.isArray(items)) throw new Error('GitHub sent an unexpected reply while listing issues (expected a list). Nothing was listed; try again.')
    return { items, link: response.headers.get('link') }
  }
}

/**
 * Every open issue in acme/widgets, read across all pages, without pull requests.
 * `deps` (fetch, sleep, now) exists so tests can supply stand-ins; the app uses the defaults.
 */
export async function readOpenIssues(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so GitHub cannot be read.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const token = tokenOf(config)
  const first = issuesEndpoint(config)
  const origin = first.origin
  const seen = new Set()
  const issues = []
  let next = first
  let pages = 0
  while (next) {
    if (++pages > MAX_PAGES) throw new Error('GitHub kept reporting more pages than expected. Nothing was listed; try again later.')
    if (seen.has(next.href)) throw new Error('GitHub repeated a page link while reading the issues. Nothing was listed; try again later.')
    seen.add(next.href)
    const { items, link } = await fetchPage(next, token, fetchImpl, sleep, now)
    for (const item of items) {
      const issue = issueFrom(item)
      if (issue) issues.push(issue)
    }
    const href = nextLink(link)
    if (!href) break
    let target
    try {
      target = new URL(href, next)
    } catch {
      throw new Error('GitHub sent an unreadable next-page link. Nothing was listed; try again.')
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      throw new Error('GitHub sent a next-page link that is not a web address. Nothing was listed; try again.')
    }
    if (target.origin !== origin) {
      throw new Error('GitHub sent a next-page link to a different server. Reading stopped so your token is not sent there.')
    }
    next = target
  }
  return issues
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({})) {
  const action = input?.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const issues = await readOpenIssues(config)
  const rows = matching(issues, input?.label).sort(newestFirst).map(toRow)
  return { summary: summaryFor(rows.length), rows }
}

/** The answer the agent reads: the count first, then one line per issue with its link. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`#${row.Number} — ${row.Title} — Labels: ${row.Labels} — ${row.Link}`)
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
    name: 'issue_triage',
    description: 'List every open issue in the acme/widgets GitHub repository, newest first, with its number, title, labels and GitHub link. Pull requests are left out and every page is read. Use it for questions about open issues in acme/widgets, optionally narrowed to those carrying one label.',
    parameters: {
      label: { type: 'string', description: 'Optional label name to narrow to, such as "bug" or "good first issue". Matching ignores case and surrounding spaces. Leave out to list all open issues.' },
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
  })), 'issue-triage.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'issue-triage.route')
  })
}
