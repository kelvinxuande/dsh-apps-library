#!/usr/bin/env node
/**
 * Local stand-in for the parts of Jira Cloud REST API v3 the `jira` connector uses:
 * enhanced issue search (POST /rest/api/3/search/jql) with opaque nextPageToken paging,
 * comments written as Atlassian Document Format, and the public browse pages the app links to.
 *
 * This file lives beside the connector folder, never inside it. It is a test double only.
 * Start it with `node jira.stand-in.mjs --port <port>` (optionally `--prefix /jira`), and give
 * its address and the test credential only through trial settings. It appends every request it
 * receives to $TMPDIR/jira.stand-in.log (method, path, query and body; never the Authorization
 * header or its value).
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback
}

const PORT = Number(option('--port', process.env.JIRA_STANDIN_PORT || '0'))
const PREFIX_RAW = option('--prefix', process.env.JIRA_STANDIN_PREFIX || '')
const PREFIX = PREFIX_RAW && PREFIX_RAW !== '/' ? '/' + PREFIX_RAW.replace(/^\/+|\/+$/g, '') : ''
const TMP = process.env.TMPDIR || os.tmpdir()
const LOG = path.join(TMP, 'jira.stand-in.log')

/** The one credential this stand-in accepts. It is a test value, never a real secret. */
const TEST_EMAIL = 'reviewer@example.com'
const TEST_TOKEN = 'test-api-token'
const EXPECTED_AUTH = 'Basic ' + Buffer.from(`${TEST_EMAIL}:${TEST_TOKEN}`, 'utf8').toString('base64')

const PAGE_TOKENS = ['p2', 'p3']
const PAGE_BOUNDS = [[0, 50], [50, 100], [100, 137]]
const TOTAL_ISSUES = 137
let limitedPage2Once = false
const commentsByKey = new Map()
let nextCommentId = 10001
let actualPort = PORT

// ---------------------------------------------------------------------------------------------
// Fixture: 137 HSP issues, numbered HSP-137 (newest) down to HSP-1 (oldest). Pages are 50/50/37.
// Statuses are spread so several filters give plural counts and Blocked has exactly one issue.
// ---------------------------------------------------------------------------------------------
const STATUS_POOL = [
  ...Array(42).fill('In Progress'),
  ...Array(38).fill('To Do'),
  ...Array(31).fill('In Review'),
  ...Array(25).fill('Done'),
]
const ASSIGNEES = ['Priya Raman', 'Daniel Okafor', 'Mei Lin', 'Carlos Mendes', 'Aisha Bello', 'Jonas Weber', 'Sofia Rossi', 'Ethan Brooks']
const ACTIONS = [
  'Add keyboard navigation to',
  'Fix duplicate notifications on',
  'Polish the empty state for',
  'Cache the filtered results of',
  'Write integration tests for',
  'Document the rollout plan for',
  'Optimize the loading spinner on',
  'Reduce permission prompts in',
  'Improve error messages in',
  'Refactor the data model behind',
  'Add CSV export to',
  'Update accessibility labels in',
]
const SUBJECTS = [
  'the sprint board',
  'the backlog grooming view',
  'the release checklist',
  'the burndown chart',
  'the issue detail panel',
  'the team capacity report',
  'the sprint review agenda',
  'the blocker escalation flow',
  'the velocity trend widget',
  'the retrospective notes',
  'the story point estimator',
  'the dependency map',
  'the QA handoff screen',
  'the incident timeline',
  'the roadmap timeline',
  'the workload heatmap',
  'the standup digest',
  'the epic progress tracker',
  'the cycle time report',
  'the release notes draft',
]
const NEWEST_CREATED_MS = Date.UTC(2026, 11, 18, 9, 0, 0)

function statusFor(number) {
  if (number === TOTAL_ISSUES) return 'Blocked'
  // 7 is coprime with 136, so this walks the whole weighted pool and spreads statuses across pages.
  return STATUS_POOL[(number * 7) % (TOTAL_ISSUES - 1)]
}

function buildFixture() {
  const issues = []
  for (let offset = 0; offset < TOTAL_ISSUES; offset++) {
    const number = TOTAL_ISSUES - offset
    const key = `HSP-${number}`
    const unassigned = offset > 0 && (offset % 6 === 4 || offset % 11 === 0)
    const summary = `${ACTIONS[Math.floor(offset / 20) % ACTIONS.length]} ${SUBJECTS[offset % SUBJECTS.length]}`
    const created = new Date(NEWEST_CREATED_MS - offset * 47 * 60 * 1000).toISOString()
    issues.push({
      id: String(10000 + number),
      key,
      fields: {
        summary,
        status: { name: statusFor(number) },
        assignee: unassigned ? null : { displayName: ASSIGNEES[offset % ASSIGNEES.length] },
        created,
      },
    })
  }
  return issues
}
const FIXTURE = buildFixture()
const ISSUE_BY_KEY = new Map(FIXTURE.map(issue => [issue.key, issue]))

// ---------------------------------------------------------------------------------------------
// Request log and replies
// ---------------------------------------------------------------------------------------------
function logRequest(entry) {
  try {
    fs.appendFileSync(LOG, JSON.stringify(entry) + '\n')
  } catch (error) {
    console.error('jira.stand-in: could not append the request log: ' + String(error?.message ?? error))
  }
}

function originFor(req) {
  return `http://${req.headers.host || `127.0.0.1:${actualPort}`}${PREFIX}`
}

function sendJson(res, status, payload, headers = {}) {
  const text = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), ...headers })
  res.end(text)
}

function sendJiraError(res, status, message, headers = {}) {
  sendJson(res, status, { errorMessages: Array.isArray(message) ? message : [message], errors: {} }, headers)
}

function sendHtml(res, status, html) {
  const text = String(html)
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > limit) {
      const error = new Error('Request body too large')
      error.code = 'TOO_LARGE'
      throw error
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------
function projectIssue(issue, fields, origin) {
  const projected = { id: issue.id, key: issue.key, self: `${origin}/rest/api/3/issue/${issue.id}` }
  if (fields === null) return { id: projected.id, key: projected.key }
  const chosen = {}
  for (const name of fields) {
    if (Object.prototype.hasOwnProperty.call(issue.fields, name)) chosen[name] = issue.fields[name]
  }
  projected.fields = chosen
  return projected
}

function handleSearch(req, res, rawBody, origin) {
  let body
  try {
    body = JSON.parse(rawBody)
  } catch {
    return sendJiraError(res, 400, 'The request body is not valid JSON.')
  }
  if (!isObject(body)) return sendJiraError(res, 400, 'The request body must be a JSON object.')
  if (typeof body.jql !== 'string' || !body.jql.trim()) return sendJiraError(res, 400, 'The query parameter jql is required.')
  const jql = body.jql.replace(/\s+/g, ' ').trim()
  const project = /\bproject\s*=\s*(?:"HSP"|'HSP'|HSP)\b/i.test(jql)
  const order = /\border\s+by\s+created\s+desc\b/i.test(jql)
  if (!project || !order) return sendJiraError(res, 400, 'The value provided for the JQL is invalid. This stand-in serves project HSP ordered by created DESC.')
  if (body.fields !== undefined && (!Array.isArray(body.fields) || body.fields.some(name => typeof name !== 'string'))) {
    return sendJiraError(res, 400, 'The fields parameter must be an array of field names.')
  }
  const maxResults = body.maxResults === undefined ? 50 : body.maxResults
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100) {
    return sendJiraError(res, 400, 'The maxResults parameter must be an integer between 1 and 100.')
  }
  let pageIndex = 0
  if (body.nextPageToken !== undefined) {
    if (typeof body.nextPageToken !== 'string' || !PAGE_TOKENS.includes(body.nextPageToken)) {
      return sendJiraError(res, 400, 'The nextPageToken is not valid for this search.')
    }
    pageIndex = body.nextPageToken === 'p2' ? 1 : 2
  }

  if (pageIndex === 1 && !limitedPage2Once) {
    limitedPage2Once = true
    return sendJiraError(res, 429, ['Rate limit exceeded. Retry after 1 second.'], { 'retry-after': '1' })
  }

  const fields = Array.isArray(body.fields) && body.fields.length > 0 ? [...new Set(body.fields)] : null
  const [start, end] = PAGE_BOUNDS[pageIndex]
  const issues = FIXTURE.slice(start, end).map(issue => projectIssue(issue, fields, origin))
  const answer = { issues, isLast: pageIndex === PAGE_BOUNDS.length - 1 }
  if (pageIndex < PAGE_BOUNDS.length - 1) answer.nextPageToken = PAGE_TOKENS[pageIndex]
  return sendJson(res, 200, answer)
}

// ---------------------------------------------------------------------------------------------
// Comments (ADF only)
// ---------------------------------------------------------------------------------------------
function commentTextOf(payload) {
  const doc = isObject(payload) ? payload.body : undefined
  if (!isObject(doc) || doc.version !== 1 || doc.type !== 'doc' || !Array.isArray(doc.content) || doc.content.length === 0) return null
  const paragraphs = []
  for (const block of doc.content) {
    if (!isObject(block) || block.type !== 'paragraph' || !Array.isArray(block.content) || block.content.length === 0) return null
    const parts = []
    for (const node of block.content) {
      if (!isObject(node) || node.type !== 'text' || typeof node.text !== 'string') return null
      parts.push(node.text)
    }
    paragraphs.push(parts.join(''))
  }
  const text = paragraphs.join('\n')
  return text.trim() ? text : null
}

function decoratedComment(comment, issueKey, origin) {
  return {
    id: comment.id,
    self: `${origin}/rest/api/3/issue/${issueKey}/comment/${comment.id}`,
    author: { accountId: 'stand-in-reviewer', displayName: 'Reviewer', emailAddress: TEST_EMAIL },
    body: comment.body,
    updateAuthor: { accountId: 'stand-in-reviewer', displayName: 'Reviewer', emailAddress: TEST_EMAIL },
    created: comment.created,
    updated: comment.created,
  }
}

function handleComments(req, res, key, rawBody, origin) {
  const issue = ISSUE_BY_KEY.get(key)
  if (req.method === 'GET') {
    if (!issue) return sendJiraError(res, 404, `Issue does not exist or you do not have permission to see it: ${key}`)
    const list = (commentsByKey.get(key) || []).map(comment => decoratedComment(comment, key, origin))
    return sendJson(res, 200, { comments: list, total: list.length, maxResults: 50, startAt: 0 })
  }
  if (req.method !== 'POST') return sendJiraError(res, 405, 'Method not allowed.')
  let payload
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return sendJiraError(res, 400, 'The request body is not valid JSON.')
  }
  const text = commentTextOf(payload)
  if (text === null) {
    return sendJiraError(res, 400, 'The comment body must be an Atlassian Document Format version 1 document containing paragraphs of text nodes, not a plain string.')
  }
  if (!issue) return sendJiraError(res, 404, `Issue does not exist or you do not have permission to comment on it: ${key}`)
  const comment = { id: String(nextCommentId++), body: payload.body, created: new Date().toISOString(), issueKey: key, text }
  if (!commentsByKey.has(key)) commentsByKey.set(key, [])
  commentsByKey.get(key).push(comment)
  const decorated = decoratedComment(comment, key, origin)
  return sendJson(res, 201, decorated, { location: decorated.self })
}

// ---------------------------------------------------------------------------------------------
// Public browse page for the app's issue links
// ---------------------------------------------------------------------------------------------
function handleBrowse(req, res, key) {
  const issue = ISSUE_BY_KEY.get(key)
  if (!issue) return sendHtml(res, 404, '<!doctype html><html><head><meta charset="utf-8"><title>Issue not found</title></head><body><h1>Issue not found</h1></body></html>')
  const assignee = issue.fields.assignee ? issue.fields.assignee.displayName : 'Unassigned'
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(issue.key)} · ${escapeHtml(issue.fields.summary)}</title>`,
    '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#172b4d}h1{font-size:1.5rem}dt{font-weight:600;margin-top:12px}dd{margin-left:0}</style></head><body>',
    `<p><strong>${escapeHtml(issue.key)}</strong></p><h1>${escapeHtml(issue.fields.summary)}</h1><dl>`,
    `<dt>Status</dt><dd>${escapeHtml(issue.fields.status.name)}</dd>`,
    `<dt>Assignee</dt><dd>${escapeHtml(assignee)}</dd>`,
    `<dt>Created</dt><dd>${escapeHtml(issue.fields.created)}</dd></dl>`,
    '<p>This is a local stand-in Jira browse page for a fixture issue.</p></body></html>',
  ].join('')
  return sendHtml(res, 200, html)
}

// ---------------------------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://stand-in.invalid')
  let rawBody = ''
  let tooLarge = false
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      rawBody = await readBody(req, 1_000_000)
    } catch (error) {
      if (error?.code === 'TOO_LARGE') tooLarge = true
      else rawBody = ''
    }
  }
  let loggedBody = null
  if (rawBody !== '') {
    try { loggedBody = JSON.parse(rawBody) } catch { loggedBody = rawBody }
  }
  // Log every request that reaches the stand-in. Never include the Authorization header.
  logRequest({ time: new Date().toISOString(), method: req.method, path: url.pathname, query: url.search, body: loggedBody })

  if (tooLarge) return sendJiraError(res, 413, 'The request body is too large for this stand-in.')
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) return sendJiraError(res, 405, 'Method not allowed.')

  let pathname = url.pathname
  if (PREFIX) {
    if (pathname === PREFIX) pathname = '/'
    else if (pathname.startsWith(PREFIX + '/')) pathname = pathname.slice(PREFIX.length)
    else return sendJiraError(res, 404, 'Not found. This stand-in is mounted under ' + PREFIX + '.')
  }
  const origin = originFor(req)

  // Browse pages are public, like a Jira issue link opened in a browser.
  const browse = /^\/browse\/([^/]+)$/.exec(pathname)
  if (browse) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJiraError(res, 405, 'Method not allowed.')
    let key
    try { key = decodeURIComponent(browse[1]) } catch { return sendHtml(res, 404, '<!doctype html><title>Issue not found</title><h1>Issue not found</h1>') }
    return handleBrowse(req, res, key)
  }

  // Enhanced search is the only search this stand-in serves; /rest/api/3/search is deliberately absent.
  if (pathname === '/rest/api/3/search/jql') {
    if (req.method !== 'POST') return sendJiraError(res, 405, 'Method not allowed.')
    if (req.headers.authorization !== EXPECTED_AUTH) return sendJiraError(res, 401, 'Client must be authenticated to access this resource.')
    return handleSearch(req, res, rawBody, origin)
  }

  const commentRoute = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(pathname)
  if (commentRoute) {
    if (req.headers.authorization !== EXPECTED_AUTH) return sendJiraError(res, 401, 'Client must be authenticated to access this resource.')
    let key
    try { key = decodeURIComponent(commentRoute[1]) } catch { return sendJiraError(res, 404, 'Issue does not exist or you do not have permission to see it.') }
    return handleComments(req, res, key, rawBody, origin)
  }

  return sendJiraError(res, 404, 'Not found. This stand-in serves Jira enhanced issue search and comment endpoints only.')
})

server.on('error', error => {
  console.error('jira.stand-in: ' + String(error?.message ?? error))
  process.exitCode = 1
})

server.listen(PORT, '127.0.0.1', () => {
  actualPort = server.address().port
  console.log(`Jira stand-in listening at http://127.0.0.1:${actualPort}${PREFIX}`)
})

const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref() }
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
