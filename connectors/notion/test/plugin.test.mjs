import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

const settings = { token: 'notion-test-token', baseUrl: 'http://127.0.0.1:4123/', dataSourceId: 'tasks-source-test' }

const json = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })

function rawTask(id, title, createdTime, extra = {}) {
  return {
    object: 'page', id, created_time: createdTime, archived: false, url: `https://www.notion.so/${id}`,
    properties: {
      title: { type: 'title', title: [{ plain_text: title }] },
      Status: { type: 'status', status: { name: 'In progress' } },
      Owner: { type: 'people', people: [{ name: 'Maya Chen', person: { email: 'maya@example.test' } }] },
      'Due date': { type: 'date', date: { start: '2026-07-01' } },
      ...extra,
    },
  }
}

test('registers notion_count_tasks and provides the service over the same configured operations', () => {
  const tools = []
  const provided = {}
  plugin.apply({
    provide: (serviceName, value) => { provided[serviceName] = value; return () => {} },
    effect: fn => fn(),
    tools: { register: tool => { tools.push(tool); return () => {} } },
  }, plugin.Config({ ...settings, baseUrl: plugin.DEFAULT_BASE_URL }))
  assert.deepEqual(tools.map(tool => tool.name), ['notion_count_tasks'])
  assert.equal(typeof provided[plugin.SERVICE].readTasks, 'function')
  assert.equal(typeof provided[plugin.SERVICE].countTasks, 'function')
  assert.deepEqual(plugin.Config({}), { token: '', baseUrl: plugin.DEFAULT_BASE_URL, dataSourceId: '' })
})

test('builds the query address with repeated property selection and accepts a baseUrl ending in /v1', () => {
  const url = plugin.queryUrl(settings)
  assert.equal(url.origin + url.pathname, 'http://127.0.0.1:4123/v1/data_sources/tasks-source-test/query')
  assert.deepEqual(url.searchParams.getAll('filter_properties'), ['title', 'Status', 'Owner', 'Due date'])
  const alreadyV1 = plugin.queryUrl({ ...settings, baseUrl: 'http://127.0.0.1:4123/v1/' })
  assert.equal(alreadyV1.pathname, '/v1/data_sources/tasks-source-test/query')
  assert.equal(plugin.apiRoot({}), 'https://api.notion.com')
  assert.equal(plugin.apiRoot({ baseUrl: 'https://api.notion.com/v1///' }), 'https://api.notion.com/v1')
  assert.throws(() => plugin.apiRoot({ baseUrl: 'ftp://example.test' }), /`baseUrl` setting must be an http or https/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'not a url' }), /`baseUrl` setting is not a valid/)
  assert.equal(plugin.queryUrl({ ...settings, dataSourceId: 'a/b' }).pathname, '/v1/data_sources/a%2Fb/query')
})

test('refuses missing token or data source before making a request, naming the setting', async () => {
  let called = false
  const fetch = async () => { called = true; return json(200, {}) }
  await assert.rejects(plugin.readTasks({ ...settings, token: '  ' }, { fetch }), /`token` setting/)
  await assert.rejects(plugin.readTasks({ ...settings, dataSourceId: '' }, { fetch }), /`dataSourceId` setting/)
  assert.equal(called, false)
  assert.throws(() => plugin.tokenOf({ token: '   ' }), /`token` setting/)
})

test('maps title, status, owner and due date variants, falling back to email and skipping archived pages', () => {
  const status = plugin.normalizeTask(rawTask('a', 'Send launch email', '2026-01-02T00:00:00.000Z'))
  assert.deepEqual(status, {
    id: 'a', title: 'Send launch email', status: 'In progress', owner: 'Maya Chen', dueDate: '2026-07-01',
    url: 'https://www.notion.so/a', createdTime: '2026-01-02T00:00:00.000Z',
  })
  const variants = plugin.normalizeTask({
    id: 'b', created_time: '2026-01-03T00:00:00.000Z', url: 'https://www.notion.so/b',
    properties: {
      Name: { type: 'title', title: [{ plain_text: '  Fix ' }, { text: { content: 'billing' } }] },
      State: { type: 'select', select: { name: 'In review' } },
      Assignees: { type: 'people', people: [{ name: null, person: { email: 'first@example.test' } }, { name: 'Second Person', person: { email: 'second@example.test' } }] },
      Deadline: { type: 'date', date: { start: '2026-08-09T12:30:00.000Z' } },
    },
  })
  assert.equal(variants.title, 'Fix billing')
  assert.equal(variants.status, 'In review')
  assert.equal(variants.owner, 'first@example.test, Second Person')
  assert.equal(variants.dueDate, '2026-08-09T12:30:00.000Z')
  const textFields = plugin.normalizeTask({
    id: 'c', created_time: '2026-01-04T00:00:00.000Z', url: 'https://www.notion.so/c',
    properties: {
      title: { type: 'title', title: [{ plain_text: 'Text fields' }] },
      Status: { type: 'rich_text', rich_text: [{ plain_text: 'Waiting' }] },
      Owner: { type: 'select', select: { name: 'Noah Williams' } },
      'Due date': { type: 'date', date: null },
    },
  })
  assert.equal(textFields.status, 'Waiting')
  assert.equal(textFields.owner, 'Noah Williams')
  assert.equal(textFields.dueDate, '')
  assert.equal(plugin.normalizeTask({ ...rawTask('d', 'Archived', '2026-01-01T00:00:00.000Z'), archived: true }), null)
  assert.equal(plugin.normalizeTask({ ...rawTask('e', 'Trashed', '2026-01-01T00:00:00.000Z'), in_trash: true }), null)
  assert.throws(() => plugin.normalizeTask({ id: 'f', properties: {} }), /without a readable id or created_time/)
})

test('reads every page while has_more is true, sends the cursor unchanged, and sorts newest first locally', async () => {
  const calls = []
  const pages = [
    { results: [rawTask('old', 'Oldest', '2026-01-01T00:00:00.000Z'), rawTask('newest', 'Newest', '2026-03-01T00:00:00.000Z')], has_more: true, next_cursor: 'opaque+/=1' },
    { results: [{ ...rawTask('archived', 'Archived', '2026-02-01T00:00:00.000Z'), archived: true }, rawTask('middle', 'Middle', '2026-02-01T00:00:00.000Z')], has_more: true, next_cursor: 'cursor-2' },
    { results: [rawTask('oldest', 'Oldest', '2026-01-01T00:00:00.000Z')], has_more: false, next_cursor: null },
  ]
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    return json(200, pages[calls.length - 1])
  }
  const tasks = await plugin.readTasks(settings, { fetch })
  assert.deepEqual(tasks.map(task => task.id), ['newest', 'middle', 'old', 'oldest'])
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.map(call => call.body), [
    { page_size: 100 }, { page_size: 100, start_cursor: 'opaque+/=1' }, { page_size: 100, start_cursor: 'cursor-2' },
  ])
  for (const call of calls) {
    assert.equal(call.url, 'http://127.0.0.1:4123/v1/data_sources/tasks-source-test/query?filter_properties=title&filter_properties=Status&filter_properties=Owner&filter_properties=Due+date')
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.headers.Authorization, 'Bearer notion-test-token')
    assert.equal(call.init.headers['Notion-Version'], '2025-09-03')
    assert.equal(call.init.headers['Content-Type'], 'application/json')
  }
})

test('waits Retry-After seconds on 429, repeats the same request, and only then accepts the page', async () => {
  const calls = []
  const waits = []
  const fetch = async (url, init) => {
    calls.push(JSON.parse(init.body))
    if (calls.length === 1) return json(200, { results: [], has_more: true, next_cursor: 'next-1' })
    if (calls.length === 2) return json(429, { object: 'error', status: 429, code: 'rate_limited', message: 'slow down' }, { 'Retry-After': '3' })
    return json(200, { results: [rawTask('a', 'After waiting', '2026-01-01T00:00:00.000Z')], has_more: false, next_cursor: null })
  }
  const tasks = await plugin.readTasks(settings, { fetch, sleep: async ms => { waits.push(ms) } })
  assert.deepEqual(waits, [3000])
  assert.deepEqual(calls, [{ page_size: 100 }, { page_size: 100, start_cursor: 'next-1' }, { page_size: 100, start_cursor: 'next-1' }])
  assert.equal(tasks[0].title, 'After waiting')
})

test('uses additional_data.retry_after when the header is absent, and backs off without a hint', async () => {
  let calls = 0
  const waits = []
  const answers = [
    json(529, { code: 'overloaded', additional_data: { retry_after: 2 } }),
    json(503, 'not json'),
    json(429, { code: 'rate_limited' }),
    json(200, { results: [], has_more: false, next_cursor: null }),
  ]
  const fetch = async () => answers[calls++]
  const tasks = await plugin.readTasks(settings, { fetch, sleep: async ms => { waits.push(ms) } })
  assert.deepEqual(tasks, [])
  assert.deepEqual(waits, [2000, 2000, 4000])
  assert.equal(calls, 4)
})

test('reports exhausted rate limits without returning a partial list, and refuses very long waits', async () => {
  let calls = 0
  const waits = []
  const always = async () => { calls++; return json(429, { object: 'error', status: 429, code: 'rate_limited', message: 'slow down' }, { 'Retry-After': '2' }) }
  await assert.rejects(plugin.readTasks(settings, { fetch: always, sleep: async ms => { waits.push(ms) } }), /Notion is still limiting requests after 4 retries/)
  assert.equal(calls, 5)
  assert.deepEqual(waits, [2000, 2000, 2000, 2000])

  let longCalls = 0
  let slept = false
  const long = async () => { longCalls++; return json(429, { code: 'rate_limited' }, { 'Retry-After': '120' }) }
  await assert.rejects(plugin.readTasks(settings, { fetch: long, sleep: async () => { slept = true } }), /asked to wait 120 seconds.*60-second limit/)
  assert.equal(longCalls, 1)
  assert.equal(slept, false)
})

test('turns HTTP failures into readable errors that name settings and never expose the token', async () => {
  const secret = 'super-secret-token-value'
  const fail = (status, body) => plugin.readTasks({ ...settings, token: secret }, { fetch: async () => json(status, body) })
  await assert.rejects(fail(401, { code: 'unauthorized', message: `bad token ${secret}` }), error => /HTTP 401/.test(error.message) && /`token` setting/.test(error.message) && !error.message.includes(secret))
  await assert.rejects(fail(403, { code: 'restricted_resource', message: `echo ${secret}` }), error => /HTTP 403/.test(error.message) && /`token` setting/.test(error.message) && !error.message.includes(secret))
  await assert.rejects(fail(404, { code: 'object_not_found' }), error => /HTTP 404/.test(error.message) && /`dataSourceId` setting/.test(error.message) && error.message.includes('tasks-source-test'))
  await assert.rejects(fail(400, { code: 'public_api_request_blocked', message: `blocked ${secret}` }), error => /not retried/.test(error.message) && !error.message.includes(secret))
  await assert.rejects(fail(500, { code: 'internal_server_error', message: 'oops' }), /HTTP 500 internal_server_error\): oops/)
  await assert.rejects(fail(200, '<html>oops</html>'), /could not be read as JSON/)
  await assert.rejects(plugin.readTasks(settings, { fetch: async () => { throw new TypeError('fetch failed') } }), /Could not reach Notion at http:\/\/127\.0\.0\.1:4123.*`baseUrl` setting/)
})

test('refuses malformed list replies, missing or repeated cursors, and incomplete queries', async () => {
  const answer = body => async () => json(200, body)
  await assert.rejects(plugin.readTasks(settings, { fetch: answer({ results: 'nope', has_more: false }) }), /expected results and has_more/)
  await assert.rejects(plugin.readTasks(settings, { fetch: answer({ results: [], has_more: true, next_cursor: null }) }), /has_more is true.*no next_cursor/)
  // The first page repeats its own next_cursor on the second reply.
  let stuckCalls = 0
  const stuck = async () => { stuckCalls++; return json(200, { results: [], has_more: true, next_cursor: 'stuck' }) }
  await assert.rejects(plugin.readTasks(settings, { fetch: stuck }), /repeated a next_cursor/)
  assert.equal(stuckCalls, 2)
  // A later page points back to a cursor already followed.
  const recent = ['a', 'b', 'a']
  let recentCalls = 0
  const cycling = async () => json(200, { results: [], has_more: true, next_cursor: recent[recentCalls++] })
  await assert.rejects(plugin.readTasks(settings, { fetch: cycling }), /repeated a next_cursor/)
  assert.equal(recentCalls, 3)
  await assert.rejects(plugin.readTasks(settings, { fetch: answer({ results: [], has_more: false, request_status: { type: 'incomplete', incomplete_reason: 'query_result_limit_reached' } }) }), /incomplete \(query_result_limit_reached\)/)
  await assert.rejects(plugin.readTasks(settings, { fetch: answer({ results: [], has_more: false, code: 'query_result_limit_reached' }) }), /incomplete \(query_result_limit_reached\)/)
})

test('counts active tasks overall and by status ignoring case and surrounding whitespace', async () => {
  const pages = [{ results: [
    rawTask('a', 'One', '2026-01-01T00:00:00.000Z'),
    rawTask('b', 'Two', '2026-01-02T00:00:00.000Z'),
    rawTask('c', 'Three', '2026-01-03T00:00:00.000Z', { Status: { type: 'status', status: { name: 'Done' } } }),
  ], has_more: false, next_cursor: null }]
  const fetch = async () => json(200, pages[0])
  const service = plugin.serviceFor(settings, { fetch })
  assert.deepEqual(await service.countTasks(' in PROGRESS '), { count: 2, summary: '2 tasks with status "in PROGRESS"' })
  assert.deepEqual(await service.countTasks('Done'), { count: 1, summary: '1 task with status "Done"' })
  assert.deepEqual(await service.countTasks('Blocked'), { count: 0, summary: '0 tasks with status "Blocked"' })
  assert.deepEqual(await service.countTasks('In prog'), { count: 0, summary: '0 tasks with status "In prog"' })
  assert.deepEqual(await service.countTasks(), { count: 3, summary: '3 tasks' })
  assert.equal(plugin.formatCount(1), '1 task')
  assert.equal(plugin.formatCount(0), '0 tasks')
  assert.equal((await service.readTasks()).length, 3)
})

test('the model-facing tool returns the count and a short summary', async () => {
  const tools = []
  plugin.apply({
    provide: () => () => {},
    effect: fn => fn(),
    tools: { register: tool => { tools.push(tool); return () => {} } },
  }, plugin.Config({ ...settings, baseUrl: 'http://127.0.0.1:4123' }))
  const original = globalThis.fetch
  globalThis.fetch = async () => json(200, { results: [rawTask('a', 'One', '2026-01-01T00:00:00.000Z')], has_more: false, next_cursor: null })
  try {
    const value = await tools[0].execute({ status: 'in progress' })
    assert.deepEqual(value, { count: 1, summary: '1 task with status "in progress"' })
    assert.deepEqual(tools[0].output.render({}, value), [{ type: 'text', text: '1 task with status "in progress"' }])
  } finally {
    globalThis.fetch = original
  }
})
