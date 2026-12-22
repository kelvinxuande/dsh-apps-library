import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import * as plugin from '../index.js'

// ---------------------------------------------------------------- Linear-shaped fixture and reply helpers

const CONFIG = { apiKey: 'test-personal-key', baseUrl: 'http://linear.test/graphql' }
const BASE_TIME = Date.UTC(2026, 0, 1)

/** One linear issue. A higher n is newer. */
function rawIssue(n, changes = {}) {
  return {
    id: `uuid-${n}`,
    identifier: `ENG-${n}`,
    title: `Issue number ${n}`,
    createdAt: new Date(BASE_TIME + n * 60_000).toISOString(),
    archivedAt: null,
    state: { name: 'Todo' },
    assignee: { name: 'Ada Lovelace' },
    ...changes,
  }
}

const jsonReply = (value, { status = 200, headers = {} } = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})

const connection = (nodes, pageInfo = { hasNextPage: false, endCursor: null }) => ({
  data: { issues: { nodes, pageInfo } },
})

/** A fake fetch returning the given replies in call order. Each reply may be a Response or a function. */
function fakeFetch(replies) {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options, headers: options.headers, body: JSON.parse(options.body) })
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]
    return typeof reply === 'function' ? reply(calls.length) : reply
  }
  return { calls, fetchImpl }
}

/** A fake page of `count` active issues, newest first, starting at number `top`. */
const descending = (top, count) => Array.from({ length: count }, (_, i) => rawIssue(top - i))

// ---------------------------------------------------------------- settings, endpoint and credential

test('settings default to no key and Linear\'s own GraphQL endpoint, and a trial can point them elsewhere', () => {
  const defaults = plugin.Config({})
  assert.equal(defaults.apiKey, '')
  assert.equal(defaults.baseUrl, 'https://api.linear.app/graphql')
  const chosen = plugin.Config({ apiKey: 'test-key', baseUrl: 'http://127.0.0.1:4321/graphql' })
  assert.equal(chosen.apiKey, 'test-key')
  assert.equal(chosen.baseUrl, 'http://127.0.0.1:4321/graphql')
})

test('the endpoint is the baseUrl as given: default /graphql, a prefix kept, trailing slashes dropped', () => {
  assert.equal(plugin.issuesEndpoint({}).href, 'https://api.linear.app/graphql')
  assert.equal(plugin.issuesEndpoint({ baseUrl: 'http://127.0.0.1:4321/graphql/' }).href, 'http://127.0.0.1:4321/graphql')
  assert.equal(plugin.issuesEndpoint({ baseUrl: 'https://linear.example.test/api/v2/graphql' }).href, 'https://linear.example.test/api/v2/graphql')
  assert.equal(plugin.issuesEndpoint({ baseUrl: 'http://127.0.0.1:4321' }).href, 'http://127.0.0.1:4321/')
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'not a url' }), /baseUrl.*not a valid/)
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'ftp://example.test/graphql' }), /http or https/)
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'https://user:pass@example.test/graphql' }), /must not contain a username or password/)
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'https://example.test/graphql?key=x' }), /without a query or fragment/)
})

test('a missing key is refused in words naming apiKey, without calling Linear', async () => {
  let calls = 0
  const fetchImpl = async () => { calls += 1; throw new Error('must not be called') }
  for (const apiKey of [undefined, '', '   ']) {
    await assert.rejects(
      () => plugin.readIssues({ apiKey, baseUrl: CONFIG.baseUrl }, { fetch: fetchImpl }),
      /No Linear API key is set.*`apiKey` setting under Plugins/,
    )
  }
  assert.equal(calls, 0)
})

test('the key goes raw in Authorization, never as Bearer, and the query asks for ENG with no page size', async () => {
  const { calls, fetchImpl } = fakeFetch([jsonReply(connection([rawIssue(1)]))])
  await plugin.readIssues(CONFIG, { fetch: fetchImpl })
  assert.equal(calls.length, 1)
  const { url, options, headers, body } = calls[0]
  assert.equal(url, 'http://linear.test/graphql')
  assert.equal(options.method, 'POST')
  assert.equal(headers.Authorization, 'test-personal-key')
  assert.equal(headers.Authorization.startsWith('Bearer'), false)
  assert.equal(headers.authorization, undefined)
  assert.match(headers['Content-Type'], /^application\/json/)
  assert.equal(body.query, plugin.ISSUES_QUERY)
  assert.deepEqual(body.variables, { after: null })
  assert.match(body.query, /team:\s*\{\s*key:\s*\{\s*eq:\s*"ENG"\s*\}/)
  assert.match(body.query, /orderBy:\s*createdAt/)
  assert.equal(/\bfirst\s*:/.test(body.query), false, 'no page size is named: Linear\'s default of 50 applies')
  assert.equal(/\blast\s*:/.test(body.query), false)
  assert.equal(body.query.includes('includeArchived'), false, 'archived issues are excluded by the API default')
  for (const field of ['identifier', 'title', 'createdAt', 'archivedAt', 'state { name }', 'assignee { name }', 'hasNextPage', 'endCursor']) {
    assert.ok(body.query.includes(field), `query asks for ${field}`)
  }
})

// ---------------------------------------------------------------- reading every page

test('more than 50 issues are read over three pages of the default size, following each cursor to the end', async () => {
  const all = descending(113, 113)
  const infos = [
    { hasNextPage: true, endCursor: 'opaque-cursor-1' },
    { hasNextPage: true, endCursor: 'opaque-cursor-2' },
    { hasNextPage: false, endCursor: 'opaque-cursor-3' },
  ]
  const { calls, fetchImpl } = fakeFetch([
    jsonReply(connection(all.slice(0, 50), infos[0])),
    jsonReply(connection(all.slice(50, 100), infos[1])),
    jsonReply(connection(all.slice(100), infos[2])),
  ])
  const issues = await plugin.readIssues(CONFIG, { fetch: fetchImpl })
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.map(call => call.body.variables), [{ after: null }, { after: 'opaque-cursor-1' }, { after: 'opaque-cursor-2' }])
  for (const call of calls) {
    assert.equal(call.body.query, plugin.ISSUES_QUERY)
    assert.equal(/\bfirst\s*:/.test(call.body.query), false)
    assert.equal(call.headers.Authorization, 'test-personal-key')
  }
  assert.equal(issues.length, 113)
  assert.equal(issues[0].identifier, 'ENG-113')
  assert.equal(issues[49].identifier, 'ENG-64')
  assert.equal(issues[50].identifier, 'ENG-63')
  assert.equal(issues[99].identifier, 'ENG-14')
  assert.equal(issues[100].identifier, 'ENG-13')
  assert.equal(issues.at(-1).identifier, 'ENG-1', 'the oldest issue on the last page is present')
})

test('a short page that says hasNextPage is still followed; only hasNextPage false ends the read', async () => {
  const { calls, fetchImpl } = fakeFetch([
    jsonReply(connection([rawIssue(5), rawIssue(4)], { hasNextPage: true, endCursor: 'c1' })),
    jsonReply(connection([rawIssue(3)], { hasNextPage: true, endCursor: 'c2' })),
    jsonReply(connection([], { hasNextPage: false, endCursor: null })),
  ])
  const issues = await plugin.readIssues(CONFIG, { fetch: fetchImpl })
  assert.equal(calls.length, 3)
  assert.deepEqual(issues.map(issue => issue.identifier), ['ENG-5', 'ENG-4', 'ENG-3'])
})

test('a repeated cursor or a missing cursor while more pages remain stops with an error', async () => {
  const repeated = fakeFetch([
    jsonReply(connection([rawIssue(2)], { hasNextPage: true, endCursor: 'same' })),
    jsonReply(connection([rawIssue(1)], { hasNextPage: true, endCursor: 'same' })),
  ])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: repeated.fetchImpl }), /repeated a page cursor.*Nothing was listed/)
  assert.equal(repeated.calls.length, 2)

  for (const endCursor of [null, '', '   ']) {
    const missing = fakeFetch([jsonReply(connection([rawIssue(1)], { hasNextPage: true, endCursor }))])
    await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: missing.fetchImpl }), /hasNextPage is true but endCursor is missing/)
    assert.equal(missing.calls.length, 1)
  }
})

// ---------------------------------------------------------------- active issues, rows, order and narrowing

test('archived issues are dropped defensively, and missing or blank assignees read Unassigned', () => {
  assert.equal(plugin.isArchived({ archivedAt: '2026-01-02T00:00:00Z' }), true)
  assert.equal(plugin.isArchived({ archivedAt: null }), false)
  assert.equal(plugin.isArchived({}), false)
  assert.equal(plugin.issueFrom(rawIssue(1, { archivedAt: '2026-01-02T00:00:00Z' })), null)
  assert.equal(plugin.issueFrom(rawIssue(2, { assignee: null })).assignee, 'Unassigned')
  assert.equal(plugin.issueFrom(rawIssue(3, { assignee: { name: null } })).assignee, 'Unassigned')
  assert.equal(plugin.issueFrom(rawIssue(4, { assignee: { name: '  ' } })).assignee, 'Unassigned')
  assert.equal(plugin.issueFrom(rawIssue(5, { assignee: { name: '  Grace Hopper ' } })).assignee, 'Grace Hopper')

  const raw = rawIssue(6, { state: { name: ' In Progress ' }, assignee: null, archivedAt: null })
  assert.deepEqual(plugin.toRow(plugin.issueFrom(raw)), {
    Identifier: 'ENG-6',
    Title: 'Issue number 6',
    State: 'In Progress',
    Assignee: 'Unassigned',
  })
})

test('an issue missing what the app relies on is a failure, not a blank row', () => {
  const bad = [
    { ...rawIssue(1), identifier: '' },
    { ...rawIssue(1), title: undefined },
    { ...rawIssue(1), state: null },
    { ...rawIssue(1), state: { name: '  ' } },
    { ...rawIssue(1), assignee: 'Ada' },
    { ...rawIssue(1), assignee: { name: 7 } },
    { ...rawIssue(1), createdAt: 'not a date' },
    { ...rawIssue(1), createdAt: null },
  ]
  for (const item of bad) assert.throws(() => plugin.issueFrom(item), /unexpected shape.*Nothing was listed/)
})

test('rows come out newest first by creation time even when the server returns them out of order; ties keep their order', async () => {
  const older = rawIssue(1, { createdAt: '2026-01-01T00:00:00.000Z' })
  const newest = rawIssue(3, { createdAt: '2026-01-03T00:00:00.000Z' })
  const tieA = rawIssue(4, { createdAt: '2026-01-02T00:00:00.000Z' })
  const tieB = rawIssue(5, { createdAt: '2026-01-02T00:00:00.000Z' })
  const { fetchImpl } = fakeFetch([jsonReply(connection([older, tieA, newest, tieB]))])
  const result = await plugin.run({}, CONFIG, { fetch: fetchImpl })
  assert.equal(result.summary, '4 issues')
  assert.deepEqual(result.rows.map(row => row.Identifier), ['ENG-3', 'ENG-4', 'ENG-5', 'ENG-1'])
  assert.deepEqual(Object.keys(result.rows[0]), ['Identifier', 'Title', 'State', 'Assignee'])
  assert.ok(result.rows.every(row => Object.keys(row).length === 4))
  assert.ok(result.rows.every(row => typeof row.Title === 'string' && typeof row.Assignee === 'string'))
})

test('state narrowing is an exact name ignoring case and surrounding spaces; an empty state keeps every active issue', () => {
  const states = ['In Progress', 'Todo', 'In Progress', 'Done', 'Backlog']
  const issues = states.map((state, i) => plugin.issueFrom(rawIssue(i + 1, { state: { name: state } })))
  assert.equal(plugin.matching(issues, '').length, 5)
  assert.equal(plugin.matching(issues, '   ').length, 5)
  assert.deepEqual(plugin.matching(issues, 'in progress').map(issue => issue.identifier), ['ENG-1', 'ENG-3'])
  assert.deepEqual(plugin.matching(issues, '  IN PROGRESS  ').map(issue => issue.identifier), ['ENG-1', 'ENG-3'])
  assert.deepEqual(plugin.matching(issues, 'Todo').map(issue => issue.identifier), ['ENG-2'])
  assert.equal(plugin.matching(issues, 'Progress').length, 0, 'a partial name is not the state')
  assert.equal(plugin.matching(issues, 'Todo ').length, 1)
  assert.equal(plugin.matching(issues, 'In Progress!').length, 0)
  assert.notEqual(plugin.matching(issues, ''), issues, 'the result is a copy, not the stored array')
})

test('the count is plural except for exactly one, and zero is 0 issues', () => {
  assert.deepEqual([0, 1, 2, 12, 137].map(plugin.summaryFor), ['0 issues', '1 issue', '2 issues', '12 issues', '137 issues'])
})

test('run reads everything, narrows on the host and returns the same answer shape for the screen and the tool', async () => {
  const nodes = [
    rawIssue(7, { state: { name: 'In Progress' }, assignee: { name: 'Grace Hopper' } }),
    rawIssue(6, { state: { name: 'Todo' }, assignee: null }),
    rawIssue(5, { state: { name: ' in progress ' }, assignee: { name: 'Alan Turing' } }),
    rawIssue(4, { state: { name: 'Done' } }),
    rawIssue(3, { state: { name: 'In Progress' }, archivedAt: '2026-02-01T00:00:00Z' }),
  ]
  const { calls, fetchImpl } = fakeFetch([() => jsonReply(connection(nodes))])
  const deps = { fetch: fetchImpl }
  const config = CONFIG
  const all = await plugin.run({ action: 'Apply', state: '' }, config, deps)
  assert.equal(all.summary, '4 issues')
  assert.deepEqual(all.rows.map(row => row.Identifier), ['ENG-7', 'ENG-6', 'ENG-5', 'ENG-4'])
  assert.deepEqual(all.rows[0], {
    Identifier: 'ENG-7',
    Title: 'Issue number 7',
    State: 'In Progress',
    Assignee: 'Grace Hopper',
  })
  assert.equal(all.rows[1].Assignee, 'Unassigned')
  const inProgress = await plugin.run({ action: 'Apply', state: ' In Progress ' }, config, deps)
  assert.equal(inProgress.summary, '2 issues')
  assert.deepEqual(inProgress.rows.map(row => row.Identifier), ['ENG-7', 'ENG-5'])
  assert.deepEqual(inProgress.rows.map(row => row.State), ['In Progress', 'in progress'], 'the row shows the state name as Linear sent it')
  const none = await plugin.run({ action: 'Apply', state: 'In Review' }, config, deps)
  assert.deepEqual(none, { summary: '0 issues', rows: [] })
  assert.equal(calls.length, 3)
  assert.ok(calls.every(call => call.body.query === plugin.ISSUES_QUERY), 'every Apply reads the same full list before narrowing')
  await assert.rejects(() => plugin.run({ action: 'Explode' }, config), /"Explode" is not one of Apply/)
})

// ---------------------------------------------------------------- GraphQL errors, HTTP errors, malformed replies

test('HTTP 200 with a non-empty GraphQL errors array is a failure, never an empty or partial list', async () => {
  const partial = rawIssue(2, { state: { name: 'In Progress' } })
  let shown = null
  const { fetchImpl } = fakeFetch([jsonReply({ data: { issues: { nodes: [partial], pageInfo: { hasNextPage: false, endCursor: null } } }, errors: [{ message: 'Cannot query field "assignee" on type "Issue".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] })])
  await assert.rejects(async () => { shown = await plugin.run({}, CONFIG, { fetch: fetchImpl }) }, error => {
    assert.ok(error.message.includes('Linear reported an error'))
    assert.ok(error.message.includes('"Cannot query field "assignee" on type "Issue"."'))
    assert.match(error.message, /Nothing was listed/)
    return true
  })
  assert.equal(shown, null)

  const noData = fakeFetch([jsonReply({ errors: [{ message: 'Something went wrong' }, { message: 'A second message' }] })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: noData.fetchImpl }), /"Something went wrong"; "A second message"/)

  const nullItem = fakeFetch([jsonReply({ data: connection([]), errors: [null] })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: nullItem.fetchImpl }), /error without a message/)

  const wrongShape = fakeFetch([jsonReply({ data: connection([]), errors: { message: 'not a list' } })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: wrongShape.fetchImpl }), /errors was not a list/)

  const emptyErrors = fakeFetch([jsonReply({ ...connection([rawIssue(1)]), errors: [] })])
  assert.equal((await plugin.readIssues(CONFIG, { fetch: emptyErrors.fetchImpl })).length, 1, 'an empty errors list is not a failure')
})

test('an invalid key is reported with Linear\'s own message and the apiKey setting, whether it answers 401 or 400', async () => {
  const message = 'Authentication required - a valid API key is required'
  for (const status of [401, 400]) {
    const { fetchImpl } = fakeFetch([jsonReply({ errors: [{ message, extensions: { code: 'AUTHENTICATION_ERROR' } }] }, { status })])
    await assert.rejects(() => plugin.run({}, CONFIG, { fetch: fetchImpl }), error => {
      assert.ok(error.message.includes(`"${message}"`), 'quotes Linear\'s message')
      assert.match(error.message, /Check the `apiKey` setting under Plugins/)
      assert.match(error.message, /Nothing was listed/)
      return true
    })
  }
  const plain401 = fakeFetch([jsonReply({ message: 'Unauthorized' }, { status: 401 })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: plain401.fetchImpl }), /refused the API key \(HTTP 401\).*`apiKey` setting under Plugins.*Nothing was listed/)

  const plain403 = fakeFetch([jsonReply({ message: 'Forbidden' }, { status: 403 })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: plain403.fetchImpl }), /refused access to team ENG \(HTTP 403\).*`apiKey` setting under Plugins.*Nothing was listed/)
})

test('non-200 statuses with or without a GraphQL body stop the read with the status or Linear\'s message', async () => {
  const serverError = fakeFetch([jsonReply({}, { status: 502 })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: serverError.fetchImpl }), /HTTP 502 while reading issues for team ENG.*Nothing was listed/)

  const htmlError = fakeFetch([new Response('<html>gateway</html>', { status: 503 })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: htmlError.fetchImpl }), /HTTP 503/)

  const graphqlOn500 = fakeFetch([jsonReply({ errors: [{ message: 'Internal server error' }] }, { status: 500 })])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: graphqlOn500.fetchImpl }), error => {
    assert.match(error.message, /Linear reported an error.*"Internal server error".*Nothing was listed/)
    assert.doesNotMatch(error.message, /apiKey/, 'a plain server error does not blame the key')
    return true
  })
})

test('a later page failing after an earlier one succeeded rejects the whole read; no partial list is returned', async () => {
  const { calls, fetchImpl } = fakeFetch([
    jsonReply(connection([rawIssue(60), rawIssue(59)], { hasNextPage: true, endCursor: 'page-2' })),
    jsonReply({ errors: [{ message: 'Workspace not found' }] }),
    jsonReply(connection([rawIssue(1)])),
  ])
  let shown = null
  await assert.rejects(async () => { shown = await plugin.run({}, CONFIG, { fetch: fetchImpl }) }, /"Workspace not found".*Nothing was listed/)
  assert.equal(shown, null)
  assert.equal(calls.length, 2, 'the read stopped at the failed page')
})

test('malformed replies and issues are readable failures, never an empty list', async () => {
  const cases = [
    [new Response('not json', { status: 200 }), /could not be read as JSON.*Nothing was listed/],
    [jsonReply(null), /expected a GraphQL response object/],
    [jsonReply([]), /expected a GraphQL response object/],
    [jsonReply({ data: null }), /missing data/],
    [jsonReply({ data: {} }), /missing issues connection/],
    [jsonReply({ data: { issues: { nodes: 'none', pageInfo: { hasNextPage: false } } } }), /missing issues list/],
    [jsonReply({ data: { issues: { nodes: [], pageInfo: null } } }), /missing page info/],
    [jsonReply({ data: { issues: { nodes: [], pageInfo: {} } } }), /missing has-next-page flag/],
    [jsonReply({ data: { issues: { nodes: [rawIssue(1, { title: null })], pageInfo: { hasNextPage: false } } } }), /unexpected shape \(missing title\).*Nothing was listed/],
  ]
  for (const [reply, expected] of cases) {
    const { fetchImpl } = fakeFetch([reply])
    await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: fetchImpl }), expected)
  }
})

test('an unreachable endpoint is reported as a request that never completed', async () => {
  const failure = Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  const { fetchImpl } = fakeFetch([async () => { throw failure }])
  await assert.rejects(() => plugin.readIssues(CONFIG, { fetch: fetchImpl }), /Could not reach Linear at http:\/\/linear\.test.*`baseUrl` setting \(ECONNREFUSED\).*Nothing was listed/)
})

// ---------------------------------------------------------------- rate limiting

test('Linear wait hints are read from Retry-After or an exhausted X-RateLimit-Reset in epoch milliseconds', () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': '2' }), now), 2000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': '0.5' }), now), 500)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': new Date(now + 45_000).toUTCString() }), now), 45_000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now + 20_000) }), now), 20_000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'x-ratelimit-reset': String(now + 7_000) }), now), 7_000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': String(now + 20_000) }), now), null)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': 'soon', 'x-ratelimit-reset': String(now + 3_000) }), now), 3_000)
  assert.equal(plugin.retryDelayMs(new Headers({}), now), null)
  assert.equal(plugin.retryDelayMs(null, now), null)
})

test('a 429 with Retry-After is waited out and the identical page request is sent again', async () => {
  let calls = 0
  const sent = []
  const waits = []
  const fetchImpl = async (url, options) => {
    calls += 1
    sent.push(options.body)
    if (calls === 1) {
      return jsonReply({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, { status: 429, headers: { 'retry-after': '1' } })
    }
    return jsonReply(connection([rawIssue(2), rawIssue(1, { state: { name: 'In Progress' } })]))
  }
  const issues = await plugin.readIssues(CONFIG, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } })
  assert.equal(calls, 2)
  assert.equal(sent[0], sent[1])
  assert.deepEqual(waits, [1000])
  assert.deepEqual(issues.map(issue => issue.identifier), ['ENG-2', 'ENG-1'])
})

test('without a wait header the retry backs off 1s then 2s, and a retried later page still completes the read', async () => {
  let calls = 0
  const waits = []
  const fetchImpl = async (_url, options) => {
    calls += 1
    const { after } = JSON.parse(options.body).variables
    if (calls <= 2) return jsonReply({ errors: [{ message: 'Too many requests' }] }, { status: 429 })
    if (after === null) return jsonReply(connection([rawIssue(3), rawIssue(2)], { hasNextPage: true, endCursor: 'next-page' }))
    return jsonReply(connection([rawIssue(1)]))
  }
  const issues = await plugin.readIssues(CONFIG, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } })
  assert.equal(calls, 4)
  assert.deepEqual(waits, [1000, 2000])
  assert.deepEqual(issues.map(issue => issue.identifier), ['ENG-3', 'ENG-2', 'ENG-1'])
})

test('after three 429 retries the read stops with Linear\'s message, never a partial list', async () => {
  let calls = 0
  const waits = []
  const fetchImpl = async () => {
    calls += 1
    return jsonReply({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, { status: 429, headers: { 'retry-after': '0' } })
  }
  await assert.rejects(
    () => plugin.readIssues(CONFIG, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } }),
    /still limiting requests \(HTTP 429\) after 3 retries.*Nothing was listed.*"Rate limit exceeded"/,
  )
  assert.equal(calls, 4)
  assert.deepEqual(waits, [0, 0, 0])
})

test('a 429 asking for more than a minute is reported rather than waited out', async () => {
  let calls = 0
  const waits = []
  const fetchImpl = async () => {
    calls += 1
    return jsonReply({ errors: [{ message: 'Rate limit exceeded' }] }, { status: 429, headers: { 'retry-after': '120' } })
  }
  await assert.rejects(
    () => plugin.readIssues(CONFIG, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } }),
    /asks to wait about 120 seconds.*Nothing was listed.*"Rate limit exceeded"/,
  )
  assert.equal(calls, 1)
  assert.deepEqual(waits, [])
})

// ---------------------------------------------------------------- the real HTTP path: run, tool and route

test('run, the cycle_board tool and the route share one real HTTP read; the raw key, narrowing, counts and failures all work end to end', async () => {
  const raw = [
    rawIssue(8, { state: { name: 'In Progress' }, assignee: { name: 'Grace Hopper' } }),
    rawIssue(7, { state: { name: 'Todo' }, assignee: null }),
    rawIssue(6, { state: { name: 'Done' }, assignee: { name: 'Alan Turing' } }),
    rawIssue(5, { state: { name: 'Todo' }, assignee: { name: 'Katherine Johnson' } }),
    rawIssue(4, { state: { name: 'In Review' }, assignee: null }),
  ]
  const requests = []
  let throttled = false
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text || '{}')
    requests.push({ method: req.method, path: req.url, authorization: req.headers.authorization, contentType: req.headers['content-type'], body })
    const send = (status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)) }
    if (req.headers.authorization !== 'test-key') {
      send(401, { errors: [{ message: 'Authentication required - a valid API key is required', extensions: { code: 'AUTHENTICATION_ERROR' } }] })
      return
    }
    if (req.url !== '/graphql') { send(404, { errors: [{ message: 'Not found' }] }); return }
    if (body.variables.after === 'second-page' && !throttled) {
      throttled = true
      send(429, { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, { 'retry-after': '0' })
      return
    }
    if (body.variables.after === null) {
      send(200, connection(raw.slice(0, 3), { hasNextPage: true, endCursor: 'second-page' }))
    } else if (body.variables.after === 'second-page') {
      send(200, connection(raw.slice(3), { hasNextPage: false, endCursor: 'last' }))
    } else {
      send(200, { errors: [{ message: 'Unknown cursor' }] })
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/graphql`
    const config = plugin.Config({ apiKey: 'test-key', baseUrl })

    // Opening the screen: all pages read, newest first, Unassigned where there is no assignee.
    const all = await plugin.run({ action: 'Apply', state: '' }, config)
    assert.equal(all.summary, '5 issues')
    assert.deepEqual(all.rows.map(row => row.Identifier), ['ENG-8', 'ENG-7', 'ENG-6', 'ENG-5', 'ENG-4'])
    assert.deepEqual(Object.keys(all.rows[0]), ['Identifier', 'Title', 'State', 'Assignee'])
    assert.deepEqual(all.rows[0], { Identifier: 'ENG-8', Title: 'Issue number 8', State: 'In Progress', Assignee: 'Grace Hopper' })
    assert.equal(all.rows[1].Assignee, 'Unassigned')
    assert.equal(all.rows[4].Identifier, 'ENG-4', 'an issue from the second page is included')
    assert.deepEqual(requests.map(request => request.body.variables.after), [null, 'second-page', 'second-page'], 'the retried page repeats the same cursor')

    for (const request of requests) {
      assert.equal(request.method, 'POST')
      assert.equal(request.path, '/graphql')
      assert.equal(request.authorization, 'test-key')
      assert.equal(request.authorization.startsWith('Bearer'), false)
      assert.match(request.contentType, /^application\/json/)
      assert.equal(request.body.query, plugin.ISSUES_QUERY)
      assert.equal(/\bfirst\s*:/.test(request.body.query), false)
    }

    // Apply: one issue is singular, several plural, none an empty list with 0 issues.
    const one = await plugin.run({ action: 'Apply', state: 'In Progress' }, config)
    assert.equal(one.summary, '1 issue')
    assert.deepEqual(one.rows.map(row => row.Identifier), ['ENG-8'])
    const todo = await plugin.run({ action: 'Apply', state: ' todo ' }, config)
    assert.equal(todo.summary, '2 issues')
    assert.deepEqual(todo.rows.map(row => row.Identifier), ['ENG-7', 'ENG-5'])
    const none = await plugin.run({ action: 'Apply', state: 'Backlog' }, config)
    assert.equal(none.summary, '0 issues')
    assert.deepEqual(none.rows, [])

    // The tool is cycle_board, has an optional string state and runs the same operation.
    const tools = []
    const routes = []
    plugin.apply({
      tools: { register: tool => { tools.push(tool); return () => {} } },
      effect: start => start(),
      inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
    }, config)
    assert.deepEqual(tools.map(tool => tool.name), ['cycle_board'])
    assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
    assert.equal(tools[0].parameters.properties.state.type, 'string')
    const toolAll = await tools[0].execute({})
    assert.deepEqual(toolAll, all)
    const renderedAll = tools[0].output.render({}, toolAll)
    assert.equal(renderedAll[0].type, 'text')
    assert.equal(renderedAll[0].text, [
      '5 issues',
      'ENG-8 — Issue number 8 — State: In Progress — Assignee: Grace Hopper',
      'ENG-7 — Issue number 7 — State: Todo — Assignee: Unassigned',
      'ENG-6 — Issue number 6 — State: Done — Assignee: Alan Turing',
      'ENG-5 — Issue number 5 — State: Todo — Assignee: Katherine Johnson',
      'ENG-4 — Issue number 4 — State: In Review — Assignee: Unassigned',
    ].join('\n'))
    const toolOne = await tools[0].execute({ state: 'in progress' })
    assert.deepEqual(toolOne, one)
    assert.match(tools[0].output.render({}, toolOne)[0].text, /^1 issue\nENG-8 — /)

    // The route answers the screen with the same result, and reports failures as JSON for the error line.
    const call = async (method, body, routeConfig = config) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
      const res = { headers: {}, setHeader(key, value) { this.headers[key] = value }, end(value) { this.body = JSON.parse(value) } }
      await plugin.handle(req, res, routeConfig)
      return res
    }
    const routed = await call('POST', JSON.stringify({ action: 'Apply', state: 'In Progress' }))
    assert.equal(routed.statusCode, 200)
    assert.deepEqual(routed.body, one)
    assert.equal((await call('GET')).statusCode, 405)
    const badJson = await call('POST', 'not json')
    assert.equal(badJson.statusCode, 400)
    assert.ok(badJson.body.error)
    const noKey = await call('POST', JSON.stringify({ action: 'Apply', state: '' }), plugin.Config({ baseUrl }))
    assert.equal(noKey.statusCode, 400)
    assert.match(noKey.body.error, /No Linear API key is set.*`apiKey` setting under Plugins/)
    assert.equal(noKey.body.rows, undefined)
    assert.equal(noKey.body.summary, undefined)

    // A broken credential reaches the real route and comes back as Linear's message and where to fix it.
    const wrong = await plugin.run({}, plugin.Config({ apiKey: 'wrong-key', baseUrl }))
      .then(() => assert.fail('a wrong key must not produce rows'), error => error)
    assert.match(wrong.message, /"Authentication required - a valid API key is required".*`apiKey` setting under Plugins.*Nothing was listed/)
    assert.equal(wrong.message.includes('wrong-key'), false, 'the key is never echoed into an error')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
