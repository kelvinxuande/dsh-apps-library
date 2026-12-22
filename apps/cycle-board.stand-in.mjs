#!/usr/bin/env node
/**
 * Local Linear-compatible stand-in for Cycle Board trials. Lives beside the bundle, never inside it.
 *
 * Usage:
 *   node cycle-board.stand-in.mjs --port 47831 --key <test-key> --log <file> [--mode normal|graphql-errors]
 *
 * It speaks just enough of Linear's GraphQL API for this app: POST /graphql, a raw personal API key
 * in Authorization (no Bearer prefix), the team ENG filter, active issues only unless
 * includeArchived is true, and forward cursor pagination whose default page size is 50. Every
 * request it receives is appended to the log file as one JSON line.
 *
 * normal (default): one valid active ENG issue is In Progress (ENG-42). There are 113 active ENG
 * issues over three pages of 50, 50 and 13. Three archived ENG issues and nine DES issues exist in
 * the underlying data and must not appear. Any credential other than the exact raw test key gets
 * HTTP 401 with a Linear-shaped authentication error.
 *
 * graphql-errors: the exact key is accepted, then the server answers HTTP 200 with a non-empty
 * GraphQL errors array and some partial data. Used only to show that the app rejects such a reply.
 */
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'

function arg(name, fallback = undefined) {
  const at = process.argv.indexOf(`--${name}`)
  if (at === -1) return fallback
  const value = process.argv[at + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
  return value
}

const port = Number(arg('port', '0'))
const TEST_KEY = arg('key')
const LOG = arg('log')
const MODE = arg('mode', 'normal')
if (!TEST_KEY) throw new Error('--key is required: the one test credential this stand-in accepts')
if (!LOG) throw new Error('--log is required: the temporary request log to append to')
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be a valid port')
if (!['normal', 'graphql-errors'].includes(MODE)) throw new Error('--mode must be normal or graphql-errors')

const PEOPLE = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Katherine Johnson', 'Margaret Hamilton', 'Barbara Liskov']
const TOPICS = ['dashboard filters', 'webhook retries', 'release checklist', 'offline caching', 'text search', 'keyboard shortcuts', 'data export', 'onboarding flow', 'notification digests', 'accessibility labels', 'billing alerts', 'API docs', 'incident review', 'mobile sync', 'cycle reports']
const VERBS = ['Improve', 'Fix', 'Refactor', 'Document', 'Investigate', 'Plan', 'Review', 'Prototype']
const BASE_TIME = Date.UTC(2026, 0, 1)

/** All workflow states in the fixture; only n === 42 is In Progress. */
function stateFor(n) {
  if (n === 42) return 'In Progress'
  if (n % 4 === 0) return 'Done'
  if (n % 4 === 1) return 'In Review'
  if (n % 4 === 2) return 'Todo'
  return 'Backlog'
}

function assigneeFor(n) {
  if (n % 8 === 0 || n % 13 === 0) return null
  return { name: PEOPLE[n % PEOPLE.length] }
}

function makeIssue({ team, key, n, createdAt, archivedAt = null, stateName = null }) {
  return {
    id: `stand-in-${key}-${n}`,
    identifier: `${team}-${n}`,
    title: `${VERBS[n % VERBS.length]} ${TOPICS[n % TOPICS.length]} (${team}-${n})`,
    createdAt,
    archivedAt,
    state: { name: stateName ?? stateFor(n) },
    assignee: assigneeFor(n),
    team,
    key,
  }
}

const hour = 3_600_000
const activeEng = Array.from({ length: 113 }, (_, i) => {
  const n = 113 - i
  return makeIssue({ team: 'ENG', key: 'ENG', n, createdAt: new Date(BASE_TIME + n * hour).toISOString() })
})

// Archived issues are newer than every active issue, so a list that includes them is obvious.
const archivedEng = [
  makeIssue({ team: 'ENG', key: 'ENG', n: 114, createdAt: new Date(BASE_TIME + 114 * hour).toISOString(), archivedAt: new Date(BASE_TIME + 200 * hour).toISOString(), stateName: 'In Progress' }),
  makeIssue({ team: 'ENG', key: 'ENG', n: 115, createdAt: new Date(BASE_TIME + 115 * hour).toISOString(), archivedAt: new Date(BASE_TIME + 201 * hour).toISOString(), stateName: 'Todo' }),
  makeIssue({ team: 'ENG', key: 'ENG', n: 116, createdAt: new Date(BASE_TIME + 116 * hour).toISOString(), archivedAt: new Date(BASE_TIME + 202 * hour).toISOString(), stateName: 'Done' }),
]

// Another team, including an In Progress issue, so a missing team filter changes the count and rows.
const desIssues = Array.from({ length: 9 }, (_, i) => {
  const n = i + 1
  return makeIssue({ team: 'DES', key: 'DES', n, createdAt: new Date(BASE_TIME + (120 + n) * hour).toISOString(), stateName: n === 7 ? 'In Progress' : null })
})

const fixture = [...activeEng, ...archivedEng, ...desIssues]

const publicNode = issue => ({
  id: issue.id,
  identifier: issue.identifier,
  title: issue.title,
  createdAt: issue.createdAt,
  archivedAt: issue.archivedAt,
  state: { name: issue.state.name },
  assignee: issue.assignee ? { name: issue.assignee.name } : null,
})

const encodeCursor = offset => Buffer.from(JSON.stringify({ offset }), 'utf8').toString('base64url')
function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor) return null
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    return Number.isInteger(value?.offset) && value.offset >= 0 ? value.offset : null
  } catch {
    return null
  }
}

function logRequest(req, body) {
  let parsedBody = body
  try { parsedBody = JSON.parse(body) } catch { /* keep the raw body, including an empty one */ }
  appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), method: req.method, address: req.url, authorization: req.headers.authorization ?? null, body: parsedBody })}\n`)
}

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

const graphqlError = (message, code = 'BAD_USER_INPUT') => ({ errors: [{ message, extensions: { code } }] })

function answerQuery(body) {
  const query = typeof body?.query === 'string' ? body.query : ''
  const variables = body?.variables && typeof body.variables === 'object' ? body.variables : {}
  if (!/\bissues\s*\(/.test(query)) return { status: 200, value: graphqlError('This stand-in only answers the issues query Cycle Board sends.') }

  // Filter the way Linear's issues field does for the parts this app uses.
  let pool = fixture.filter(issue => issue.archivedAt === null || /includeArchived\s*:\s*true\b/.test(query))
  if (typeof variables.includeArchived === 'boolean') pool = fixture.filter(issue => issue.archivedAt === null || variables.includeArchived)
  const inlineTeam = query.match(/\bteam\s*:\s*\{\s*key\s*:\s*\{\s*eq\s*:\s*"([^"]+)"\s*\}\s*\}/)
  if (inlineTeam) pool = pool.filter(issue => issue.team === inlineTeam[1])
  else if (variables.filter?.team?.key?.eq) pool = pool.filter(issue => issue.team === variables.filter.team.key.eq)
  // With no team filter Linear would return every accessible team, which is what the pool holds.

  // Forward pagination is newest first by createdAt; ties keep fixture order.
  pool = pool.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

  // The page size is the query's `first`, else its variable, else Linear's default of 50.
  let first = 50
  const inlineFirst = query.match(/\bfirst\s*:\s*(\d+)\b/)
  if (inlineFirst) first = Number(inlineFirst[1])
  else if (variables.first !== undefined && variables.first !== null) first = Number(variables.first)
  if (!Number.isInteger(first) || first < 1 || first > 250) return { status: 200, value: graphqlError('Argument "first" must be between 1 and 250.') }

  let offset = 0
  if (variables.after !== undefined && variables.after !== null) {
    const decoded = decodeCursor(variables.after)
    if (decoded === null) return { status: 200, value: graphqlError('Invalid pagination cursor.') }
    offset = decoded
  }
  const page = pool.slice(offset, offset + first)
  const hasNextPage = offset + page.length < pool.length
  const endCursor = page.length ? encodeCursor(offset + page.length) : null
  return { status: 200, value: { data: { issues: { nodes: page.map(publicNode), pageInfo: { hasNextPage, endCursor } } } } }
}

const server = createServer(async (req, res) => {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2_000_000) {
      logRequest(req, `[body over 2MB, ${size} bytes]`)
      send(res, 413, graphqlError('Request is too large.'))
      return
    }
    chunks.push(chunk)
  }
  const rawBody = Buffer.concat(chunks).toString('utf8')
  logRequest(req, rawBody)

  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname !== '/graphql') {
    send(res, 404, graphqlError('Not found.'))
    return
  }
  if (req.method !== 'POST') {
    send(res, 405, graphqlError('Use POST for GraphQL.'))
    return
  }
  // A personal API key travels raw: the exact test key, never "Bearer <key>", never another key.
  if (req.headers.authorization !== TEST_KEY) {
    send(res, 401, graphqlError('Authentication required - a valid API key is required', 'AUTHENTICATION_ERROR'))
    return
  }
  let body
  try {
    body = JSON.parse(rawBody || '{}')
  } catch {
    send(res, 400, graphqlError('The request body was not JSON.'))
    return
  }

  if (MODE === 'graphql-errors') {
    // HTTP 200 carrying errors and a little data: the app must treat it as a failure, not a list.
    send(res, 200, {
      data: { issues: { nodes: fixture.slice(0, 2).map(publicNode), pageInfo: { hasNextPage: false, endCursor: null } } },
      errors: [{ message: 'Linear could not load all issues for team ENG: upstream service failed.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
    })
    return
  }

  const answer = answerQuery(body)
  send(res, answer.status, answer.value)
})

server.listen(port, '127.0.0.1', () => {
  const actual = server.address().port
  process.stdout.write(`CYCLE_BOARD_STANDIN_READY ${actual}\n`)
})

const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref() }
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
