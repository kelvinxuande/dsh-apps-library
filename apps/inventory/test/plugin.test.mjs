import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

// The shape of the agreed fixture: five pages folded into one connector answer, with zero
// quantities spread through the list and the only unfinished part on the last page.
function stockRecords() {
  const zeros = new Set([2, 35, 64, 95, 137])
  return Array.from({ length: 137 }, (_, at) => {
    const n = at + 1
    const fields = { Name: 'Part ' + String(n).padStart(3, '0'), Quantity: zeros.has(n) ? 0 : ((n * 7) % 23) + 1 }
    if (n !== 137) fields.Done = true
    return { id: 'rec' + String(n).padStart(4, '0'), fields }
  })
}

function sourceOf(records) {
  const calls = []
  return {
    calls,
    async listStockRecords(...args) {
      calls.push(args)
      return { count: records.length, pages: 1, records: structuredClone(records) }
    },
  }
}

function oneRecord(fields) {
  return sourceOf([{ id: 'recOne', fields }])
}

test('counts are plain digits and parts is singular only for one', () => {
  assert.equal(plugin.countLabel(0), '0 parts')
  assert.equal(plugin.countLabel(1), '1 part')
  assert.equal(plugin.countLabel(2), '2 parts')
  assert.equal(plugin.countLabel(137), '137 parts')
})

test('reads every part, counts zero quantities, and shows the three columns', async () => {
  const source = sourceOf(stockRecords())
  const result = await plugin.run({ source })
  assert.equal(source.calls.length, 1)
  assert.deepEqual(source.calls[0], [])
  assert.equal(result.summary, '137 parts')
  assert.equal(result.outOfStock, '5 out of stock')
  assert.equal(result.rows.length, 137)
  assert.deepEqual(result.rows[0], { Name: 'Part 001', Quantity: 8, Done: 'Done' })
  assert.deepEqual(result.rows[1], { Name: 'Part 002', Quantity: 0, Done: 'Done' })
  assert.deepEqual(result.rows.at(-1), { Name: 'Part 137', Quantity: 0, Done: 'Not done' })
  assert.equal(result.rows.filter(row => row.Done === 'Done').length, 136)
  assert.equal(result.rows.filter(row => row.Done === 'Not done').length, 1)
  assert.equal(result.rows.filter(row => row.Quantity === 0).length, 5)
  for (const row of result.rows) assert.deepEqual(Object.keys(row), ['Name', 'Quantity', 'Done'])
})

test('Only unfinished narrows the rows and recalculates both counts; pressing again restores all', async () => {
  const source = sourceOf(stockRecords())
  const only = await plugin.run({ onlyUnfinished: true, source })
  assert.equal(only.summary, '1 part')
  assert.equal(only.outOfStock, '1 out of stock')
  assert.deepEqual(only.rows, [{ Name: 'Part 137', Quantity: 0, Done: 'Not done' }])
  const all = await plugin.run({ onlyUnfinished: false, source })
  assert.equal(all.summary, '137 parts')
  assert.equal(all.outOfStock, '5 out of stock')
  assert.equal(all.rows.length, 137)
  assert.equal(source.calls.length, 2)

  const finished = sourceOf([{ fields: { Name: 'Finished', Quantity: 4, Done: true } }])
  const none = await plugin.run({ onlyUnfinished: true, source: finished })
  assert.equal(none.summary, '0 parts')
  assert.equal(none.outOfStock, '0 out of stock')
  assert.deepEqual(none.rows, [])
  assert.equal(plugin.formatResult(none), '0 parts\n0 out of stock\nNo parts to show.')
})

test('only an explicit true is done; an omitted or other Done value is not done', async () => {
  const source = sourceOf([
    { fields: { Name: 'True', Quantity: 1, Done: true } },
    { fields: { Name: 'False', Quantity: 1, Done: false } },
    { fields: { Name: 'Omitted', Quantity: 1 } },
    { fields: { Name: 'Null', Quantity: 1, Done: null } },
    { fields: { Name: 'String', Quantity: 1, Done: 'true' } },
    { fields: { Name: 'Number', Quantity: 1, Done: 1 } },
  ])
  const result = await plugin.run({ source })
  assert.deepEqual(result.rows.map(row => row.Done), ['Done', 'Not done', 'Not done', 'Not done', 'Not done', 'Not done'])
  const only = await plugin.run({ onlyUnfinished: true, source })
  assert.equal(only.summary, '5 parts')
  assert.deepEqual(only.rows.map(row => row.Name), ['False', 'Omitted', 'Null', 'String', 'Number'])
})

test('fields match trimmed and case-insensitively, and extra fields are ignored', async () => {
  const source = oneRecord({ ' Name ': 'Bracket', ' quantity ': '12.5', DONE: true, Notes: 'ignored', Nested: { any: ['thing'] } })
  const result = await plugin.run({ source })
  assert.deepEqual(result.rows, [{ Name: 'Bracket', Quantity: 12.5, Done: 'Done' }])
  assert.equal(result.outOfStock, '0 out of stock')
})

test('missing, null, blank or zero Quantity is zero and counts as out of stock; numeric strings are read', async () => {
  const source = sourceOf([
    { fields: {} },
    { fields: { Quantity: null } },
    { fields: { Quantity: '' } },
    { fields: { Quantity: '   ' } },
    { fields: { Quantity: '0' } },
    { fields: { Quantity: 0 } },
    { fields: { Quantity: ' 3.5 ' } },
    { fields: { Quantity: '-2' } },
    { fields: { Quantity: 1000 } },
    { fields: { Quantity: '1e2' } },
  ])
  const result = await plugin.run({ source })
  assert.equal(result.summary, '10 parts')
  assert.deepEqual(result.rows.map(row => row.Quantity), [0, 0, 0, 0, 0, 0, 3.5, -2, 1000, 100])
  assert.equal(result.outOfStock, '6 out of stock')
})

test('a Quantity that is not a finite number rejects the whole read with a readable reason', async () => {
  for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 'many', '12abc', 'Infinity', true, false, [], {}]) {
    const source = sourceOf([
      { fields: { Name: 'Good', Quantity: 2, Done: true } },
      { id: 'recBad', fields: { Name: 'Bad', Quantity: bad } },
    ])
    await assert.rejects(plugin.run({ source }), /Airtable returned a Quantity Inventory could not read for "Bad"\. Use a finite number for Quantity, or leave it empty to count it as 0\./)
  }
})

test('unreadable records and connector failures reject rather than returning partial counts', async () => {
  await assert.rejects(plugin.run({ source: sourceOf([null]) }), /every record needs a fields object/)
  await assert.rejects(plugin.run({ source: sourceOf([{ fields: [] }]) }), /every record needs a fields object/)
  await assert.rejects(plugin.run({ source: oneRecord({ Name: { not: 'text' } }) }), /Name Inventory could not read/)
  await assert.rejects(plugin.run({ source: oneRecord({ Name: 'Odd', Quantity: { amount: 1 } }) }), /Quantity Inventory could not read for "Odd"/)
  await assert.rejects(plugin.run({ source: { async listStockRecords() { throw new Error('Airtable refused the personal access token (HTTP 401).') } } }), /refused the personal access token/)
  await assert.rejects(plugin.run({ source: { async listStockRecords() { return { records: 'not a list' } } } }), /stock list Inventory could not read/)
  await assert.rejects(plugin.run({ source: { listStockRecords: 'not a function' } }), new RegExp(plugin.NO_CONNECTOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  await assert.rejects(plugin.run({ onlyUnfinished: 'yes', source: sourceOf(stockRecords()) }), /onlyUnfinished must be true or false/)
})

test('the tool text carries both figures, the rows, or the empty notice', () => {
  const text = plugin.formatResult({ summary: '1 part', outOfStock: '1 out of stock', rows: [{ Name: 'Part 137', Quantity: 0, Done: 'Not done' }] })
  assert.equal(text, '1 part\n1 out of stock\nPart 137 | 0 | Not done')
  assert.equal(plugin.formatResult({ summary: '0 parts', outOfStock: '0 out of stock', rows: [] }), '0 parts\n0 out of stock\nNo parts to show.')
})

test('the route returns the same answer as run, for both filter states, and errors carry only a reason', async () => {
  const source = sourceOf(stockRecords())
  const handler = plugin.createHandler(source)
  const call = async (method, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await handler(req, res)
    return res
  }
  const ok = await call('POST', JSON.stringify({ onlyUnfinished: false }))
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['content-type'], 'application/json')
  assert.deepEqual(ok.body, await plugin.run({ onlyUnfinished: false, source }))
  const only = await call('POST', JSON.stringify({ onlyUnfinished: true }))
  assert.equal(only.statusCode, 200)
  assert.deepEqual(only.body, { summary: '1 part', outOfStock: '1 out of stock', rows: [{ Name: 'Part 137', Quantity: 0, Done: 'Not done' }] })

  const get = await call('GET')
  assert.equal(get.statusCode, 405)
  assert.deepEqual(get.body, { error: 'use POST' })
  for (const body of ['not json', '[]', 'null', '"text"']) {
    const bad = await call('POST', body)
    assert.equal(bad.statusCode, 400)
    assert.deepEqual(bad.body, { error: 'Inventory could not read that request. Try again.' })
  }
  const huge = await call('POST', JSON.stringify({ padding: 'x'.repeat(2_000_001) }))
  assert.equal(huge.statusCode, 413)
  assert.deepEqual(huge.body, { error: 'the request is too large' })

  const failed = plugin.createHandler({ async listStockRecords() { throw new Error('Airtable refused the personal access token (HTTP 401). Check the token setting for the Airtable connector under Plugins.') } })
  const req = Object.assign(Readable.from(['{}']), { method: 'POST' })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
  await failed(req, res)
  assert.equal(res.statusCode, 400)
  assert.deepEqual(Object.keys(res.body), ['error'])
  assert.match(res.body.error, /refused the personal access token \(HTTP 401\)/)
})

test('registers inventory_run and the route only while the Airtable service is mounted', async () => {
  const make = services => {
    const tools = [], routes = [], injected = []
    const ctx = {
      inject(names, use) {
        injected.push(names)
        if (names.every(name => name in services)) use({ ...services, effect: start => start() })
      },
    }
    plugin.apply(ctx)
    return { tools, routes, injected }
  }
  const bare = make({})
  assert.deepEqual(bare.tools, [])
  assert.deepEqual(bare.routes, [])
  assert.deepEqual(bare.injected, [['airtable'], ['airtable', 'webServer']])

  const source = sourceOf(stockRecords())
  const tools = [], routes = []
  make({
    airtable: source,
    tools: { register(tool) { tools.push(tool); return () => {} } },
    webServer: { register(route) { routes.push(route); return () => {} } },
  })
  assert.deepEqual(tools.map(t => t.name), ['inventory_run'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  const [tool] = tools
  const [route] = routes
  assert.equal(tool.name, 'inventory_run')
  assert.match(tool.description, /every record in the Stock table/)
  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual(Object.keys(tool.parameters.properties), ['onlyUnfinished'])
  assert.equal(tool.parameters.properties.onlyUnfinished.type, 'boolean')
  const result = await tool.execute({ onlyUnfinished: true })
  assert.deepEqual(result, { summary: '1 part', outOfStock: '1 out of stock', rows: [{ Name: 'Part 137', Quantity: 0, Done: 'Not done' }] })
  assert.deepEqual(tool.output.render({}, result), [{ type: 'text', text: '1 part\n1 out of stock\nPart 137 | 0 | Not done' }])
  assert.deepEqual(await tool.execute({}), await plugin.run({ source }))
  assert.equal(route.kind, 'exact')
  assert.equal(route.match, 'exact')
  assert.equal(typeof route.handler, 'function')

  const toolOnly = [], routeOnly = []
  make({ airtable: source, tools: { register(tool) { toolOnly.push(tool); return () => {} } } })
  assert.deepEqual(toolOnly.map(t => t.name), ['inventory_run'])
  make({ airtable: source, tools: { register() { return () => {} } }, webServer: { register(route) { routeOnly.push(route); return () => {} } } })
  assert.deepEqual(routeOnly.map(r => r.path), [plugin.ROUTE])
})
