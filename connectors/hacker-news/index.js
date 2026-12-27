/**
 * Hacker News: reads the public, read-only Firebase API v0.
 *
 * One connector, one outside system. The service `hackerNews` and the two tools call the same
 * functions, and every request reads the address from the `baseUrl` setting at call time.
 * No credential is sent: the API is public.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'hacker-news'
export const inject = ['tools']

export const DEFAULT_BASE_URL = 'https://hacker-news.firebaseio.com/v0'
export const SERVICE = 'hackerNews'
export const MAX_STORIES = 200
export const ITEM_CONCURRENCY = 8

/** Settings the Harness validates and passes to `apply`. Read inside each call, never cached. */
export const Config = Schema.object({
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Hacker News Firebase API. Keep https://hacker-news.firebaseio.com/v0 for the real service, or point it at a compatible test server.'),
})

const textOf = value => (typeof value === 'string' ? value.trim() : '')

/** The API root from the `baseUrl` setting, without trailing slashes. */
export function apiRoot(config = {}) {
  const raw = textOf(config?.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://hacker-news.firebaseio.com/v0, or the address of a compatible test server.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://hacker-news.firebaseio.com/v0.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password; the Hacker News API takes no credential.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://hacker-news.firebaseio.com/v0.')
  }
  return raw.replace(/\/+$/, '')
}

/** One GET against the API at `baseUrl`, answering parsed JSON or a clear failure. */
async function getJson(url, fetchImpl, what) {
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Hacker News cannot be read.')
  let response
  try {
    response = await fetchImpl(url.href, { method: 'GET', headers: { Accept: 'application/json' } })
  } catch (cause) {
    const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
    throw new Error(`Could not reach Hacker News at ${url.origin} while reading ${what} (${detail}). Check your network connection and the \`baseUrl\` setting.`)
  }
  if (!response.ok) {
    try { await response.arrayBuffer() } catch { /* the status is what matters */ }
    throw new Error(`Hacker News answered with HTTP ${response.status} while reading ${what}. Nothing was returned; check the \`baseUrl\` setting and try again.`)
  }
  try {
    return await response.json()
  } catch {
    throw new Error(`Hacker News sent a reply that could not be read as JSON while reading ${what}. Nothing was returned; try again.`)
  }
}

/** A validated whole number of stories to read, or null for all of them. */
function checkedLimit(limit) {
  if (limit === undefined || limit === null) return null
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STORIES) {
    throw new Error(`limit must be a whole number from 1 to ${MAX_STORIES}.`)
  }
  return limit
}

/** The ids of the latest Show HN stories, newest first, as Hacker News lists them. */
export async function showStoryIds(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const url = new URL(`${apiRoot(config)}/showstories.json`)
  const ids = await getJson(url, fetchImpl, 'the Show HN story list')
  if (!Array.isArray(ids)) {
    throw new Error('Hacker News sent an unexpected reply for the Show HN story list (expected a list of ids). Nothing was returned; try again.')
  }
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('Hacker News sent an unreadable id in the Show HN story list. Nothing was returned; try again.')
    }
  }
  return ids
}

/**
 * One HN item, keeping the fields this connector understands and dropping unknown ones. Null for
 * an unknown id. Official story items may carry `kids` (the ids of their top-level comments) and
 * official comment items carry `parent` (the id of the item they answer); both are exposed so a
 * caller can read top-level comments and check that each one really belongs to its story.
 */
export function normalizeItem(raw, expectedId) {
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Hacker News sent an unexpected reply for item ${expectedId} (expected an item object or null). Nothing was returned; try again.`)
  }
  if (!Number.isInteger(raw.id) || raw.id <= 0) {
    throw new Error(`Hacker News sent an item without a readable id while reading item ${expectedId}. Nothing was returned; try again.`)
  }
  const item = { id: raw.id }
  for (const key of ['type', 'title', 'by', 'url', 'text']) {
    if (typeof raw[key] === 'string') item[key] = raw[key]
  }
  for (const key of ['time', 'score', 'descendants']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) item[key] = raw[key]
  }
  if (Number.isInteger(raw.parent) && raw.parent > 0) item.parent = raw.parent
  if (Array.isArray(raw.kids)) {
    // Only positive whole ids are readable items. Keep the official order and drop anything that
    // could not be looked up or that repeats an earlier child.
    const kids = []
    const seen = new Set()
    for (const kid of raw.kids) {
      if (Number.isInteger(kid) && kid > 0 && !seen.has(kid)) {
        seen.add(kid)
        kids.push(kid)
      }
    }
    item.kids = kids
  }
  if (raw.dead === true) item.dead = true
  if (raw.deleted === true) item.deleted = true
  return item
}

/** One item by numeric id, or null when Hacker News answers null for an unknown id. */
export async function getItem(id, config = {}, deps = {}) {
  if (!Number.isInteger(id) || id <= 0) throw new Error('A Hacker News item id must be a positive whole number.')
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const url = new URL(`${apiRoot(config)}/item/${id}.json`)
  const raw = await getJson(url, fetchImpl, `item ${id}`)
  return normalizeItem(raw, id)
}

/** Read every listed item with at most `concurrency` requests in flight, keeping the list's order. */
async function readItems(ids, config, fetchImpl, concurrency) {
  const items = new Array(ids.length)
  let next = 0
  const worker = async () => {
    for (;;) {
      const index = next++
      if (index >= ids.length) return
      items[index] = await getItem(ids[index], config, { fetch: fetchImpl })
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, ids.length) }, worker)
  await Promise.all(workers)
  return items
}

/**
 * Show HN stories from the list, in Hacker News's order, each read in full.
 * `options.limit` reads only that many of the newest listed ids; without it all are read.
 * Items Hacker News answers null for are left out.
 */
export async function showStories(config = {}, options = {}, deps = {}) {
  const limit = checkedLimit(options?.limit)
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const concurrency = deps.concurrency ?? ITEM_CONCURRENCY
  const ids = await showStoryIds(config, { fetch: fetchImpl })
  const wanted = limit === null ? ids : ids.slice(0, limit)
  const items = await readItems(wanted, config, fetchImpl, concurrency)
  return items.filter(item => item !== null)
}

/** The link to the Hacker News discussion of an item. */
export function discussionUrl(id) {
  return `https://news.ycombinator.com/item?id=${id}`
}

const linesFor = item => {
  const lines = [`#${item.id} — ${item.title ?? '(untitled)'} — ${item.score ?? 0} points — ${item.descendants ?? 0} comments — ${item.url ?? discussionUrl(item.id)}`]
  if (item.type) lines.push(`  type: ${item.type}${item.by ? ` · by ${item.by}` : ''}${item.time !== undefined ? ` · time ${item.time}` : ''}${item.dead ? ' · dead' : ''}${item.deleted ? ' · deleted' : ''}`)
  if (item.parent !== undefined) lines.push(`  parent: ${item.parent}`)
  if (Array.isArray(item.kids) && item.kids.length > 0) lines.push(`  kids: ${item.kids.join(', ')}`)
  return lines.join('\n')
}

/** The answer the agent reads: the count beside the rows, then each story with its fields. */
export function agentText(result) {
  if (!result.found) return `Hacker News has no item ${result.id}.`
  const item = result.item
  return linesFor(item)
}

export function listAgentText(result) {
  const lines = [`${result.count} ${result.count === 1 ? 'Show HN story' : 'Show HN stories'}`, ...result.stories.map(linesFor)]
  return lines.join('\n')
}

export function apply(ctx, config = Config({})) {
  // What apps call by name: the same functions the tools call, with settings read at each call.
  ctx.provide(SERVICE, {
    showStories: (options = {}) => showStories(config, options),
    getItem: id => getItem(id, config),
  })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'hacker_news_show_stories',
    description: 'List the latest Show HN stories from Hacker News, in the API list\'s order (newest first), with each story\'s id, title, type, author, posting time, score (points), comment count, external link when it has one, kids (the ids of its top-level comments, when the official item has them), and flags for dead or deleted items. An optional limit reads only that many of the newest listed ids. Items Hacker News answers null for are left out.',
    parameters: {
      limit: { type: 'integer', description: `Optional number of the newest listed Show HN ids to read, from 1 to ${MAX_STORIES}. Leave out to read every listed id.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          stories: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: listAgentText(value) }],
    },
    async execute(args) {
      const stories = await showStories(config, args?.limit === undefined ? {} : { limit: args.limit })
      return { count: stories.length, stories }
    },
  })), 'hacker-news.show-stories')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'hacker_news_get_item',
    description: 'Look up one Hacker News item by its numeric id from the Hacker News API. Returns the item\'s id, type, title, author, posting time, score, comment count, link and text when present, parent for a comment, kids (the ids of replies or top-level comments) when the official item has them, with dead and deleted flags; reports when Hacker News has no such item.',
    parameters: {
      id: { type: 'integer', required: true, description: 'The numeric Hacker News item id, such as 424242.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          found: { type: 'boolean' },
          id: { type: 'integer' },
          item: { type: 'object', additionalProperties: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      const item = await getItem(args.id, config)
      return item === null ? { found: false, id: args.id } : { found: true, id: args.id, item }
    },
  })), 'hacker-news.get-item')
}
