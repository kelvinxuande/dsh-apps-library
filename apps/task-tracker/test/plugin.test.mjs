import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

/** What the connector's notion service returns: normalized active tasks, already newest first. */
const tasks = [
  { id: 't3', title: 'Prepare launch checklist', status: 'In progress', owner: 'Maya Chen', dueDate: '2026-07-03', url: 'https://www.notion.so/t3', createdTime: '2026-03-03T00:00:00.000Z' },
  { id: 't2', title: 'Review pricing page', status: 'In review', owner: 'Priya Shah', dueDate: '2026-07-02', url: 'https://www.notion.so/t2', createdTime: '2026-03-02T00:00:00.000Z' },
  { id: 't1', title: 'Send launch email', status: 'In progress', owner: 'Noah Williams', dueDate: '2026-07-01', url: 'https://www.notion.so/t1', createdTime: '2026-03-01T00:00:00.000Z' },
]

function sourceOf(list = tasks) {
  const calls = []
  return {
    calls,
    async readTasks() { calls.push('readTasks'); return list },
  }
}

test('shows every active task, newest first as read, with count and the five row headings', async () => {
  const source = sourceOf()
  const result = await plugin.run({ action: 'Apply', status: '', source })
  assert.deepEqual(source.calls, ['readTasks'])
  assert.equal(result.summary, '3 tasks')
  assert.deepEqual(result.rows, [
    { Title: 'Prepare launch checklist', Status: 'In progress', Owner: 'Maya Chen', 'Due date': '2026-07-03', Link: 'https://www.notion.so/t3' },
    { Title: 'Review pricing page', Status: 'In review', Owner: 'Priya Shah', 'Due date': '2026-07-02', Link: 'https://www.notion.so/t2' },
    { Title: 'Send launch email', Status: 'In progress', Owner: 'Noah Williams', 'Due date': '2026-07-01', Link: 'https://www.notion.so/t1' },
  ])
  assert.deepEqual(Object.keys(result.rows[0]), ['Title', 'Status', 'Owner', 'Due date', 'Link'])
})

test('narrows the rows to the typed Status, ignoring case and outer whitespace, and the count follows', async () => {
  const source = sourceOf()
  const narrowed = await plugin.run({ status: '  in PROGRESS  ', source })
  assert.equal(narrowed.summary, '2 tasks')
  assert.deepEqual(narrowed.rows.map(row => row.Title), ['Prepare launch checklist', 'Send launch email'])
  assert.ok(narrowed.rows.every(row => row.Status === 'In progress'))

  const none = await plugin.run({ status: 'Blocked', source })
  assert.deepEqual(none, { summary: '0 tasks', rows: [] })

  const partial = await plugin.run({ status: 'In prog', source })
  assert.deepEqual(partial, { summary: '0 tasks', rows: [] })

  const cleared = await plugin.run({ status: '   ', source })
  assert.equal(cleared.summary, '3 tasks')
  assert.equal(cleared.rows.length, 3)
  assert.equal(source.calls.length, 4)
})

test('uses the singular for exactly one task, overall and after filtering', async () => {
  const one = [tasks[1]]
  assert.equal((await plugin.run({ source: sourceOf(one) })).summary, '1 task')
  assert.equal((await plugin.run({ status: 'in review', source: sourceOf(one) })).summary, '1 task')
  assert.equal((await plugin.run({ source: sourceOf([]) })).summary, '0 tasks')
  assert.equal(plugin.countLabel(1), '1 task')
  assert.equal(plugin.countLabel(12), '12 tasks')
})

test('refuses an unknown action, a missing connector, and an unreadable reply; a connector error is not an empty list', async () => {
  await assert.rejects(plugin.run({ action: 'Explode', source: sourceOf() }), /is not one of Apply/)
  await assert.rejects(plugin.run({ status: '' }), /Notion connector is not available/)
  await assert.rejects(plugin.run({ source: { readTasks: async () => null } }), /unreadable task list/)
  const failing = { async readTasks() { throw new Error('Notion refused the integration token (HTTP 401). Check the `token` setting.') } }
  await assert.rejects(plugin.run({ status: 'Blocked', source: failing }), /HTTP 401.*`token` setting/)
})

test('registers task_tracker_run and its route while the Notion connector service is available', () => {
  const tools = [], routes = []
  const source = sourceOf()
  const ctx = {
    inject(names, use) {
      if (!names.includes('notion')) return
      use({
        notion: source,
        effect: start => start(),
        tools: { register: tool => { tools.push(tool); return () => {} } },
        webServer: { register: route => { routes.push(route); return () => {} } },
      })
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(tool => tool.name), ['task_tracker_run'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
})

test('task_tracker_run calls the same operation against the connector service and renders count, rows and links', async () => {
  const tools = []
  const source = sourceOf()
  plugin.apply({
    inject: (_names, use) => use({
      notion: source,
      effect: start => start(),
      tools: { register: tool => { tools.push(tool); return () => {} } },
      webServer: { register: () => () => {} },
    }),
  })
  const result = await tools[0].execute({ status: 'In progress' })
  assert.deepEqual(result, await plugin.run({ status: 'In progress', source }))
  const rendered = tools[0].output.render({}, result)[0].text
  assert.match(rendered, /^2 tasks\n/)
  assert.match(rendered, /Prepare launch checklist — Status: In progress — Owner: Maya Chen — Due date: 2026-07-03 — https:\/\/www\.notion\.so\/t3/)
  assert.doesNotMatch(rendered, /Review pricing page/)
})

test('the route gives the screen the same answer as the operation, and a reason when it fails', async () => {
  const source = sourceOf()
  const call = async (method, body, passed = source) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, passed)
    return res
  }
  const ok = await call('POST', JSON.stringify({ action: 'Apply', status: 'In progress' }))
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, await plugin.run({ action: 'Apply', status: 'In progress', source }))
  const get = await call('GET', '')
  assert.equal(get.statusCode, 405)
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  const refused = await call('POST', JSON.stringify({ status: '' }), { async readTasks() { throw new Error('Notion is still limiting requests. Nothing was returned; try again later.') } })
  assert.equal(refused.statusCode, 400)
  assert.match(refused.body.error, /still limiting requests/)
  assert.equal(refused.body.rows, undefined)
})
