#!/usr/bin/env node
/**
 * Local stand-in for the parts of the Notion API the `notion` connector reads.
 *
 * This file lives beside the connector folder, never inside it. It is a test double only:
 * start it with `node notion.stand-in.mjs --port <port>` and point a trial's `baseUrl` at it.
 * It writes its request log and nothing else to the system temporary folder.
 *
 * Modes (process arguments):
 *   --port <n>             listen on 127.0.0.1:<n> (0 picks a free port and prints it)
 *   --always-rate-limit    answer every authenticated query with HTTP 429 rate_limited
 *   --retry-after <n>      Retry-After seconds for --always-rate-limit (default 1)
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const argv = process.argv.slice(2)
const flag = name => argv.includes(name)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback
}
const PORT = Number(option('--port', '0'))
const ALWAYS_RATE_LIMIT = flag('--always-rate-limit')
const RETRY_AFTER = Number(option('--retry-after', '1'))
const TOKEN = 'notion-test-token'
const TMP = process.env.TMPDIR || os.tmpdir()
const LOG = path.join(TMP, 'notion.stand-in.log')
const MAIN_SOURCE = 'tasks-source-test'
const SINGLE_SOURCE = 'single-source-test'
const FIRST_PAGE_SIZE = 15
const MAX_PAGE_SIZE = 100

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state += 0x6D2B79F5
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled(items, seed) {
  const random = rng(seed)
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

const ACTIONS = ['Draft', 'Review', 'Finalize', 'Publish', 'Schedule', 'Prepare', 'Send', 'Update', 'Audit', 'Archive']
const SUBJECTS = [
  'launch checklist', 'quarterly roadmap', 'vendor contracts', 'customer newsletter', 'billing migration',
  'onboarding guide', 'security review', 'support handbook', 'release notes', 'budget forecast',
  'team offsite', 'design critique', 'retrospective notes',
]
const OWNERS = [
  ['Maya Chen', 'maya.chen@example.test'], ['Priya Shah', 'priya.shah@example.test'], ['Noah Williams', 'noah.williams@example.test'],
  ['Elena Rossi', 'elena.rossi@example.test'], ['Tomas Novak', 'tomas.novak@example.test'], ['Aisha Bello', 'aisha.bello@example.test'],
  ['Liam OConnor', 'liam.oconnor@example.test'], ['Sofia Garcia', 'sofia.garcia@example.test'], ['Kenji Sato', 'kenji.sato@example.test'],
  ['Hannah Lee', 'hannah.lee@example.test'],
]

/** How many active tasks carry each status in the 130-task fixture. No active task is Blocked. */
const STATUS_PLAN = [
  ['In progress', 7], ['In review', 3], ['Done', 4], ['Not started', 62], ['Waiting', 20], ['On hold', 14], ['Planning', 20],
]

function pageId(prefix, n) {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function fullProperties(task) {
  return {
    title: {
      id: 'title', type: 'title',
      title: [{ type: 'text', text: { content: task.title, link: null }, annotations: {}, plain_text: task.title, href: null }],
    },
    Status: { id: 'status', type: 'status', status: { id: `status-${task.status}`, name: task.status, color: 'default' } },
    Owner: {
      id: 'owner', type: 'people',
      people: [{
        object: 'user', id: `user-${task.ownerEmail.split('@')[0]}`, type: 'person', name: task.owner,
        avatar_url: null, person: { email: task.ownerEmail },
      }],
    },
    'Due date': { id: 'due', type: 'date', date: { start: task.dueDate, end: null, time_zone: null } },
  }
}

function rawPage(task, sourceId) {
  return {
    object: 'page', id: task.id, created_time: task.createdTime, last_edited_time: task.createdTime,
    created_by: { object: 'user', id: 'notion-stand-in-bot' }, last_edited_by: { object: 'user', id: 'notion-stand-in-bot' },
    cover: null, icon: null, parent: { type: 'data_source_id', database_id: 'stand-in-database', data_source_id: sourceId },
    archived: false, in_trash: false, is_archived: false, is_locked: false, url: task.url,
    public_url: null, properties: fullProperties(task), _standInArchived: task.archived === true,
  }
}

function buildMainFixture() {
  const statuses = STATUS_PLAN.flatMap(([status, count]) => Array.from({ length: count }, () => status))
  const start = Date.UTC(2026, 0, 5, 9, 0, 0)
  const active = []
  let n = 0
  for (const action of ACTIONS) {
    for (const subject of SUBJECTS) {
      const status = statuses[n]
      const [owner, ownerEmail] = OWNERS[n % OWNERS.length]
      // Created at irregular, shuffled times, with a few ties to exercise a stable order.
      const hours = ((n * 37) % 130) * 13 + Math.floor(n / 7)
      const createdTime = new Date(start + hours * 60 * 60 * 1000).toISOString()
      const dueDate = new Date(Date.UTC(2026, 6, 1) + ((n * 17) % 180) * 86400000).toISOString().slice(0, 10)
      const id = pageId('1a2b3c4d', n + 1)
      active.push({
        id, title: `${action} ${subject}`, status, owner, ownerEmail, dueDate, createdTime,
        url: `https://www.notion.so/notion-stand-in/${id.replace(/-/g, '')}`,
      })
      n++
    }
  }
  // Six archived pages live in the data source too. One of them is Blocked, so an archived row
  // must never be counted as an active Blocked task.
  const archived = [
    ['Send legacy launch email', 'Done'], ['Update old pricing sheet', 'Blocked'], ['Archive last year budget', 'Done'],
    ['Retire old onboarding guide', 'Blocked'], ['Close stale vendor thread', 'Not started'], ['Cancel duplicate newsletter', 'Done'],
  ].map(([title, status], index) => {
    const [owner, ownerEmail] = OWNERS[index % OWNERS.length]
    const id = pageId('9f8e7d6c', index + 1)
    return {
      id, title, status, owner, ownerEmail, dueDate: '2025-12-01', archived: true,
      createdTime: new Date(Date.UTC(2025, 9, index + 1)).toISOString(),
      url: `https://www.notion.so/notion-stand-in/${id.replace(/-/g, '')}`,
    }
  })
  return { active: shuffled(active, 0x5eed1234), archived }
}

function buildSingleFixture() {
  const id = pageId('2b3c4d5e', 1)
  const active = [{
    id, title: 'Send launch email', status: 'In progress', owner: 'Priya Shah', ownerEmail: 'priya.shah@example.test',
    dueDate: '2026-07-15', createdTime: '2026-06-15T10:00:00.000Z',
    url: `https://www.notion.so/notion-stand-in/${id.replace(/-/g, '')}`,
  }]
  const archived = [{
    id: pageId('2b3c4d5e', 2), title: 'Old kickoff email', status: 'Done', owner: 'Priya Shah', ownerEmail: 'priya.shah@example.test',
    dueDate: '2026-05-01', createdTime: '2026-04-01T10:00:00.000Z', archived: true,
    url: `https://www.notion.so/notion-stand-in/${pageId('2b3c4d5e', 2).replace(/-/g, '')}`,
  }]
  return { active, archived }
}

const fixtures = new Map([
  [MAIN_SOURCE, buildMainFixture()],
  [SINGLE_SOURCE, buildSingleFixture()],
])

let cursorSequence = 0
/** Opaque cursors this server issued, each with the one-time rate-limit state for its next page. */
const cursors = new Map()

function logRequest(req, rawBody) {
  let body = rawBody
  try { if (rawBody !== '') body = JSON.parse(rawBody) } catch { /* keep the raw text */ }
  let query = []
  try { query = [...new URL(req.url, 'http://127.0.0.1').searchParams.entries()] } catch { /* path is logged as sent */ }
  const entry = {
    at: new Date().toISOString(), method: req.method, path: req.url, query,
    headers: { ...req.headers }, body,
  }
  fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`)
}

function send(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...extraHeaders })
  res.end(text)
}

function error(res, status, code, message, extraHeaders = {}) {
  send(res, status, { object: 'error', status, code, message }, extraHeaders)
}

function rateLimited(res, seconds) {
  const wait = Math.max(1, Math.ceil(seconds))
  send(res, 429, {
    object: 'error', status: 429, code: 'rate_limited', message: `Rate limited. Retry after ${wait} second${wait === 1 ? '' : 's'}.`,
    additional_data: { retry_after: wait },
  }, { 'Retry-After': String(wait) })
}

function handleQuery(req, res, sourceId, url, rawBody) {
  const fixture = fixtures.get(sourceId)
  if (!fixture) return error(res, 404, 'object_not_found', 'Could not find data source.')
  let body
  try { body = JSON.parse(rawBody) } catch { return error(res, 400, 'validation_error', 'The request body must be valid JSON.') }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return error(res, 400, 'validation_error', 'The request body must be a JSON object.')
  if (!Number.isInteger(body.page_size) || body.page_size < 1 || body.page_size > MAX_PAGE_SIZE) {
    return error(res, 400, 'validation_error', 'page_size must be an integer from 1 to 100.')
  }
  if (body.start_cursor !== undefined && typeof body.start_cursor !== 'string') {
    return error(res, 400, 'validation_error', 'start_cursor must be a string.')
  }

  if (ALWAYS_RATE_LIMIT) return rateLimited(res, RETRY_AFTER)

  const requested = new Set(url.searchParams.getAll('filter_properties'))
  // Like Notion's title-only default: only the title comes back unless other names were asked for.
  const withStatus = requested.has('Status')
  const withOwner = requested.has('Owner')
  const withDue = requested.has('Due date')

  let offset = 0
  let limit = FIRST_PAGE_SIZE
  if (body.start_cursor !== undefined) {
    const session = cursors.get(body.start_cursor)
    if (!session || session.sourceId !== sourceId) return error(res, 400, 'validation_error', 'Invalid start_cursor.')
    if (!session.rateLimitSpent) {
      // The first attempt at this next page is rejected once, and the cursor is not consumed.
      session.rateLimitSpent = true
      session.retryNotBefore = Date.now() + 1000
      return rateLimited(res, 1)
    }
    const remainingMs = session.retryNotBefore - Date.now()
    if (remainingMs > 0) return rateLimited(res, remainingMs / 1000)
    offset = session.offset
    limit = Math.min(body.page_size, MAX_PAGE_SIZE)
  }

  const active = fixture.active
  const slice = active.slice(offset, offset + limit)
  const results = slice.map(task => {
    const page = rawPage(task, sourceId)
    const properties = { title: page.properties.title }
    if (withStatus) properties.Status = page.properties.Status
    if (withOwner) properties.Owner = page.properties.Owner
    if (withDue) properties['Due date'] = page.properties['Due date']
    return { ...page, properties }
  })
  const nextOffset = offset + slice.length
  const hasMore = nextOffset < active.length
  let nextCursor = null
  if (hasMore) {
    nextCursor = `notion-stand-in-${(++cursorSequence).toString(36)}-${nextOffset}`
    // Only the request for the second page (the cursor just after the short first page) is
    // rejected once; later pages are not delayed.
    cursors.set(nextCursor, { sourceId, offset: nextOffset, rateLimitSpent: nextOffset !== FIRST_PAGE_SIZE, retryNotBefore: 0 })
  }
  send(res, 200, {
    object: 'list', results, next_cursor: nextCursor, has_more: hasMore, type: 'page_or_data_source', page_or_data_source: {},
  })
}

const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks).toString('utf8')
    logRequest(req, rawBody)
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch { return error(res, 400, 'invalid_request_url', 'Invalid request URL.') }

    if (req.headers.authorization !== `Bearer ${TOKEN}`) return error(res, 401, 'unauthorized', 'API token is invalid.')
    if (typeof req.headers['notion-version'] !== 'string' || req.headers['notion-version'].trim() === '') {
      return error(res, 400, 'validation_error', 'Notion-Version header is required.')
    }
    if (req.method !== 'POST') return error(res, 405, 'method_not_allowed', 'Only POST is supported.')
    const match = url.pathname.match(/^\/v1\/data_sources\/([^/]+)\/query$/)
    if (!match) return error(res, 404, 'object_not_found', 'Could not find data source.')
    let sourceId
    try { sourceId = decodeURIComponent(match[1]) } catch { return error(res, 400, 'validation_error', 'Invalid data source id.') }
    return handleQuery(req, res, sourceId, url, rawBody)
  })
})

server.on('error', cause => {
  process.stderr.write(`notion.stand-in failed: ${cause.message}\n`)
  process.exit(1)
})

server.listen(PORT, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`notion.stand-in listening on http://127.0.0.1:${address.port}\n`)
})

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
