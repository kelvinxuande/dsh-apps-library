/**
 * Notion: read every active task from one Notion task data source, newest first.
 *
 * The connector owns the HTTP conversation with Notion: the bearer token, the pinned
 * Notion-Version, property selection, cursor pagination, waiting out rate limits and turning
 * pages into plain tasks. Its one tool and the `notion` service apps call use the same functions.
 * Nothing here writes to Notion.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'notion'
export const inject = ['tools']

/** The service an app asks for with `ctx.inject(['notion'], …)`. */
export const SERVICE = 'notion'
export const DEFAULT_BASE_URL = 'https://api.notion.com'
export const NOTION_VERSION = '2025-09-03'
export const PAGE_SIZE = 100
/** The property names asked for on every query URL. Title is always needed; the rest fill the rows. */
export const REQUESTED_PROPERTIES = Object.freeze(['title', 'Status', 'Owner', 'Due date'])
/** Retries after the first attempt for a rate limit or a temporary overload. */
export const MAX_RETRIES = 4
/** Never sit on a single wait longer than a minute; report a longer Retry-After instead. */
export const MAX_WAIT_SECONDS = 60
const TEMPORARY_STATUSES = new Set([429, 503, 529])

/** Settings the Harness validates and passes to `apply`. Read inside each call, never cached. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('Notion integration token, sent as "Authorization: Bearer <token>". Save it here; never paste it into a chat.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Notion API. Leave it as https://api.notion.com for Notion, or point it at a compatible test server.'),
  dataSourceId: Schema.string().default('').description('ID of the Notion task data source to read. The database (data source) must be shared with the integration.'),
})

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const textOf = value => (typeof value === 'string' ? value.trim() : '')

/** The token from the `token` setting, or a readable refusal naming that setting. */
export function tokenOf(config = {}) {
  const token = textOf(config?.token)
  if (!token) throw new Error('No Notion integration token is set. Save your Notion token in the `token` setting of the Notion connector under Plugins.')
  return token
}

/** The data source id from the `dataSourceId` setting, or a readable refusal naming it. */
export function dataSourceOf(config = {}) {
  const id = textOf(config?.dataSourceId)
  if (!id) throw new Error('No Notion task data source is set. Save the data source ID in the `dataSourceId` setting of the Notion connector under Plugins.')
  return id
}

/** The API root from `baseUrl`, without trailing slashes. Accepts an address already ending in /v1. */
export function apiRoot(config = {}) {
  const raw = textOf(config?.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://api.notion.com, or the address of a compatible test server.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://api.notion.com.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password; the Notion connection authenticates with the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://api.notion.com.')
  }
  return raw.replace(/\/+$/, '')
}

/** The query address for one data source, with the properties the rows need asked for every time. */
export function queryUrl(config = {}) {
  const root = apiRoot(config)
  const id = encodeURIComponent(dataSourceOf(config))
  const url = new URL(`${root.endsWith('/v1') ? root : `${root}/v1`}/data_sources/${id}/query`)
  for (const property of REQUESTED_PROPERTIES) url.searchParams.append('filter_properties', property)
  return url
}

/** Never let the token appear in an error, even if a service echoed it back. */
function safeDetail(token, value) {
  let text = typeof value === 'string' ? value.trim() : ''
  if (!text || !token) return ''
  text = text.split(token).join('[redacted]')
  return text.length > 300 ? `${text.slice(0, 297)}…` : text
}

/** The wait a retry answer asks for: Retry-After, else Notion's additional_data.retry_after, else exponential backoff. */
function waitFor(response, payload, attempt) {
  const header = response.headers?.get?.('retry-after')
  const fallback = payload?.additional_data?.retry_after ?? payload?.retry_after
  const raw = header !== undefined && header !== null && String(header).trim() !== '' ? header : fallback
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const seconds = Number(String(raw).trim())
    if (Number.isFinite(seconds) && seconds >= 0) return { seconds, source: 'Server asked us to wait' }
  }
  return { seconds: Math.min(MAX_WAIT_SECONDS, 2 ** attempt), source: 'Notion gave no wait hint; backing off' }
}

/**
 * Send one query request, waiting and repeating the same request when Notion says it is rate
 * limiting or temporarily unavailable. Answers the parsed JSON body of a successful reply.
 */
async function queryPage(url, body, { token, dataSourceId }, deps) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Notion tasks cannot be read.')

  for (let attempt = 0;; attempt++) {
    let response
    try {
      response = await fetchImpl(url.href, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      })
    } catch (cause) {
      const detail = safeDetail(token, cause?.cause?.code ?? cause?.message ?? String(cause)) || 'network error'
      throw new Error(`Could not reach Notion at ${url.origin} while reading tasks (${detail}). Check your network connection and the \`baseUrl\` setting.`)
    }

    let text = ''
    try { text = await response.text() } catch { /* a missing body is handled by the status and parse checks below */ }
    let payload
    if (text !== '') { try { payload = JSON.parse(text) } catch { /* not JSON; described below */ } }

    if (TEMPORARY_STATUSES.has(response.status)) {
      const code = textOf(payload?.code)
      const message = safeDetail(token, payload?.message)
      if (code === 'public_api_request_blocked') {
        throw new Error(`Notion blocked this request as a public API request (public_api_request_blocked${message ? `: ${message}` : ''}). It was not retried; check the \`token\` and \`dataSourceId\` settings and try again later.`)
      }
      const limited = response.status !== 503
      if (attempt >= MAX_RETRIES) {
        throw new Error(limited
          ? `Notion is still limiting requests after ${MAX_RETRIES} retries (HTTP ${response.status}${code ? ` ${code}` : ''}). Nothing was returned; try again later.`
          : `Notion is still temporarily unavailable after ${MAX_RETRIES} retries (HTTP 503${code ? ` ${code}` : ''}). Nothing was returned; try again later.`)
      }
      const wait = waitFor(response, isObject(payload) ? payload : {}, attempt)
      if (wait.seconds > MAX_WAIT_SECONDS) {
        throw new Error(`Notion asked to wait ${wait.seconds} seconds before this request can be retried, longer than the ${MAX_WAIT_SECONDS}-second limit for one wait. Nothing was returned; try again later.`)
      }
      await sleep(wait.seconds * 1000)
      continue
    }

    if (!response.ok) {
      const code = textOf(payload?.code)
      const message = safeDetail(token, payload?.message)
      if (response.status === 401) {
        throw new Error(`Notion refused the integration token (HTTP 401${code ? ` ${code}` : ''}). Check the \`token\` setting; it may be wrong or revoked.`)
      }
      if (response.status === 403) {
        throw new Error(`Notion denied access to the task data source (HTTP 403${code ? ` ${code}` : ''}). Check that the database is shared with your integration and that the \`token\` setting belongs to it.${message ? ` Notion said: ${message}` : ''}`)
      }
      if (response.status === 404) {
        throw new Error(`Notion could not find the task data source "${dataSourceId}" (HTTP 404${code ? ` ${code}` : ''}). Check the \`dataSourceId\` setting and that the database is shared with your integration.`)
      }
      const blocked = code === 'public_api_request_blocked' ? ' It was not retried.' : ''
      throw new Error(`Notion could not complete the request (HTTP ${response.status}${code ? ` ${code}` : ''})${message ? `: ${message}` : ''}. Nothing was returned.${blocked} Check the \`token\`, \`baseUrl\` and \`dataSourceId\` settings.`)
    }

    if (payload === undefined) {
      throw new Error('Notion sent a reply that could not be read as JSON while reading active tasks. Nothing was returned; try again.')
    }
    return payload
  }
}

/** Notion's reason for saying a query is not complete, when it says so. */
function incompleteReason(payload) {
  const status = payload?.request_status
  if (status === 'incomplete') return textOf(payload?.incomplete_reason) || 'incomplete'
  if (isObject(status) && (status.type === 'incomplete' || status.status === 'incomplete' || textOf(status.incomplete_reason))) {
    return textOf(status.incomplete_reason) || textOf(status.reason) || 'incomplete'
  }
  if (textOf(payload?.code) === 'query_result_limit_reached') return 'query_result_limit_reached'
  return ''
}

function richText(segments) {
  if (!Array.isArray(segments)) return ''
  return segments.map(segment => {
    if (typeof segment?.plain_text === 'string') return segment.plain_text
    if (typeof segment?.text?.content === 'string') return segment.text.content
    return ''
  }).join('').trim()
}

/** Find a property by its name (exact, then ignoring case), or else by its Notion type. */
function findProperty(properties, names, types) {
  for (const wanted of names) {
    if (Object.hasOwn(properties, wanted) && isObject(properties[wanted])) return properties[wanted]
  }
  for (const wanted of names) {
    const key = Object.keys(properties).find(name => name.toLowerCase() === wanted.toLowerCase())
    if (key !== undefined && isObject(properties[key])) return properties[key]
  }
  for (const value of Object.values(properties)) {
    if (!isObject(value)) continue
    if (types.includes(value.type)) return value
    if (types.some(type => type in value)) return value
  }
  return undefined
}

function optionOrText(prop) {
  if (!isObject(prop)) return ''
  if (isObject(prop.status)) return textOf(prop.status.name)
  if (isObject(prop.select)) return textOf(prop.select.name)
  if (Array.isArray(prop.rich_text)) return richText(prop.rich_text)
  if (typeof prop.status === 'string') return prop.status.trim()
  if (typeof prop.select === 'string') return prop.select.trim()
  return ''
}

function peopleValue(prop) {
  if (!isObject(prop)) return ''
  if (Array.isArray(prop.people)) {
    return prop.people.map(person => {
      const name = textOf(person?.name)
      if (name) return name
      return textOf(person?.person?.email) || textOf(person?.email)
    }).filter(Boolean).join(', ')
  }
  return optionOrText(prop)
}

function dateValue(prop) {
  if (!isObject(prop) || !isObject(prop.date)) return ''
  return typeof prop.date.start === 'string' ? prop.date.start.trim() : ''
}

/**
 * Turn one Notion page into a plain task. Returns null for a page that is archived or in the
 * trash. Missing optional values become empty strings; an unreadable page is an error, never
 * a silently dropped row.
 */
export function normalizeTask(raw) {
  if (!isObject(raw)) throw new Error('Notion sent an unexpected item among the task pages. Nothing was returned; try again.')
  if (raw.archived === true || raw.is_archived === true || raw.in_trash === true) return null
  const id = textOf(raw.id)
  const createdTime = textOf(raw.created_time)
  if (!id || !createdTime || !Number.isFinite(Date.parse(createdTime))) {
    throw new Error('Notion sent a task page without a readable id or created_time. Nothing was returned; try again.')
  }
  if (!isObject(raw.properties)) {
    throw new Error(`Notion sent task page ${id} without a readable properties object. Nothing was returned; try again.`)
  }
  const properties = raw.properties
  const title = findProperty(properties, ['title', 'Title', 'Name'], ['title'])
  const status = findProperty(properties, ['Status'], ['status', 'select'])
  const owner = findProperty(properties, ['Owner'], ['people'])
  const due = findProperty(properties, ['Due date', 'Due Date', 'Due'], ['date'])
  return {
    id,
    title: richText(title?.title),
    status: optionOrText(status),
    owner: peopleValue(owner),
    dueDate: dateValue(due),
    url: textOf(raw.url),
    createdTime,
  }
}

/**
 * Read every active task from the configured data source, newest created_time first.
 * Requests are sequential; every list page is followed while has_more is true.
 */
export async function readTasks(config = {}, deps = {}) {
  const token = tokenOf(config)
  const dataSourceId = dataSourceOf(config)
  const url = queryUrl(config)
  const tasks = []
  const seen = new Set()
  const usedCursors = new Set()
  let cursor
  let pages = 0

  for (;;) {
    const body = { page_size: PAGE_SIZE }
    if (cursor !== undefined) body.start_cursor = cursor
    const payload = await queryPage(url, body, { token, dataSourceId }, deps)
    if (!isObject(payload)) {
      throw new Error('Notion sent an unexpected reply while reading tasks (expected a list object). Nothing was returned; try again.')
    }
    const reason = incompleteReason(payload)
    if (reason) {
      throw new Error(`Notion marked the task query incomplete (${reason}); it may hold more tasks than one query can return. No partial list was returned, so the count would not be trustworthy.`)
    }
    if (!Array.isArray(payload.results) || typeof payload.has_more !== 'boolean') {
      throw new Error('Notion sent an unexpected reply while reading tasks (expected results and has_more). Nothing was returned; try again.')
    }
    for (const raw of payload.results) {
      const task = normalizeTask(raw)
      if (task === null || seen.has(task.id)) continue
      seen.add(task.id)
      tasks.push(task)
    }
    pages++
    if (!payload.has_more) break
    const next = payload.next_cursor
    if (typeof next !== 'string' || next.trim() === '') {
      throw new Error('Notion said there are more task pages (has_more is true) but sent no next_cursor. Nothing was returned; try again.')
    }
    if (next === cursor || usedCursors.has(next)) {
      throw new Error('Notion repeated a next_cursor while has_more is still true, so following it would read the same page again. Nothing was returned; try again.')
    }
    usedCursors.add(next)
    cursor = next
  }

  tasks.sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime) || a.id.localeCompare(b.id))
  return tasks
}

/** The short human sentence for a count of tasks, with or without a status. */
export function formatCount(count, status) {
  const wanted = textOf(status)
  if (wanted) return `${count} ${count === 1 ? 'task' : 'tasks'} with status "${wanted}"`
  return `${count} ${count === 1 ? 'task' : 'tasks'}`
}

/** Count all active tasks, or only those whose Status matches exactly ignoring case and outer whitespace. */
export async function countTasks(config = {}, status, deps = {}) {
  const tasks = await readTasks(config, deps)
  const wanted = textOf(status)
  const key = wanted.toLowerCase()
  const count = key ? tasks.filter(task => task.status.trim().toLowerCase() === key).length : tasks.length
  return { count, summary: formatCount(count, wanted) }
}

/** The service the app receives: both operations over the same configured connector. */
export function serviceFor(config = {}, deps = {}) {
  return {
    readTasks: () => readTasks(config, deps),
    countTasks: status => countTasks(config, status, deps),
  }
}

export function apply(ctx, config = Config({})) {
  ctx.provide(SERVICE, serviceFor(config))
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'notion_count_tasks',
    description: 'Count the active tasks in the configured Notion task data source, optionally only those with a given Status. Omit status to count every active task. Status matching is exact but ignores letter case and surrounding whitespace. Reads every Notion API page and returns the count and a short summary such as \'7 tasks with status "In progress"\' or \'130 tasks\'.',
    parameters: {
      status: { type: 'string', description: 'Optional status name to count, such as "In progress". Omit it to count all active tasks.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { count: { type: 'integer' }, summary: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args) {
      return countTasks(config, args?.status)
    },
  })), 'notion.count-tasks')
}
