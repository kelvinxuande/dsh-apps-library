import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const CATALOG = [
  { title: 'Zero Stock Kettle', inStock: 0 },
  { title: 'Almost There Apron', inStock: 19 },
  { title: 'At The Threshold Mug', inStock: 20 },
  { title: 'Low Stock Notebook', inStock: 5 },
  { title: 'Well Stocked Backpack', inStock: 100 },
]

function sourceOf(products = CATALOG) {
  return {
    calls: 0,
    async listProducts() {
      this.calls++
      return { count: products.length, pages: 1, products: products.map(product => ({ ...product })) }
    },
  }
}

test('opens the list with all rows, a plain-digit count, and the two named columns', async () => {
  const source = sourceOf()
  const result = await plugin.run({ action: 'Apply', below: '', source })
  assert.equal(source.calls, 1)
  assert.equal(result.summary, '5 products')
  assert.deepEqual(result.rows, [
    { Title: 'Zero Stock Kettle', 'In stock': 0 },
    { Title: 'Almost There Apron', 'In stock': 19 },
    { Title: 'At The Threshold Mug', 'In stock': 20 },
    { Title: 'Low Stock Notebook', 'In stock': 5 },
    { Title: 'Well Stocked Backpack', 'In stock': 100 },
  ])
  assert.deepEqual(Object.keys(result.rows[0]), ['Title', 'In stock'])
  assert.equal(typeof result.rows[0]['In stock'], 'number')
  assert.equal(result.notice, undefined)
  const noAction = await plugin.run({ below: undefined, source })
  assert.equal(noAction.summary, '5 products', 'the tool may omit below and action for the whole list')
})

test('Below keeps only stock strictly less than the level, including zero, and updates the count', async () => {
  const source = sourceOf()
  const at20 = await plugin.run({ below: '20', source })
  assert.equal(at20.summary, '3 products')
  assert.deepEqual(at20.rows.map(row => row.Title), ['Zero Stock Kettle', 'Almost There Apron', 'Low Stock Notebook'])
  assert.ok(!at20.rows.some(row => row['In stock'] >= 20), 'stock equal to or above the level is gone')
  assert.ok(at20.rows.some(row => row['In stock'] === 0), 'zero stock is below any positive level')
  assert.equal(source.calls, 1)

  const at1 = await plugin.run({ below: '1', source })
  assert.equal(at1.summary, '1 product')
  assert.deepEqual(at1.rows, [{ Title: 'Zero Stock Kettle', 'In stock': 0 }])
})

test('the count is plain digits without thousands separators, and singular only for one', async () => {
  assert.equal(plugin.countLabel(1001), '1001 products')
  assert.equal(plugin.countLabel(1), '1 product')
  assert.equal(plugin.countLabel(0), '0 products')
  assert.equal(plugin.countLabel(20000), '20000 products')
  const big = Array.from({ length: 1001 }, (_, k) => ({ title: 'Product ' + (k + 1), inStock: k === 1000 ? 0 : k + 1 }))
  const result = await plugin.run({ below: '', source: sourceOf(big) })
  assert.equal(result.summary, '1001 products')
  assert.equal(result.rows.length, 1001)
  assert.equal(result.rows[0]['In stock'], 1)
  assert.equal(result.rows[1000].Title, 'Product 1001')
  assert.equal(result.rows[1000]['In stock'], 0)
  const low = await plugin.run({ below: '1', source: sourceOf(big) })
  assert.equal(low.summary, '1 product')
  assert.deepEqual(low.rows, [{ Title: 'Product 1001', 'In stock': 0 }])
})

test('a level can be a decimal or a number; empty means every product', async () => {
  const source = sourceOf()
  assert.deepEqual((await plugin.run({ below: '2.5', source })).rows, [{ Title: 'Zero Stock Kettle', 'In stock': 0 }])
  assert.equal((await plugin.run({ below: 20, source })).summary, '3 products')
  assert.equal((await plugin.run({ below: ' 20.0 ', source })).summary, '3 products')
  assert.equal((await plugin.run({ below: '   ', source })).summary, '5 products')
  assert.equal((await plugin.run({ below: null, source })).summary, '5 products')
  assert.equal((await plugin.run({ below: '.5', source })).summary, '1 product')
  assert.equal((await plugin.run({ below: 0, source })).summary, '0 products')
})

test('a level that matches nothing shows zero products and the empty-state wording', async () => {
  for (const below of ['0', '0.00', -0]) {
    const result = await plugin.run({ below, source: sourceOf() })
    assert.equal(result.summary, '0 products')
    assert.deepEqual(result.rows, [])
    assert.equal(result.notice, 'No products are below this level.')
  }
  const text = plugin.formatResult(await plugin.run({ below: '0', source: sourceOf() }))
  assert.equal(text, '0 products\nNo products are below this level.')
})

test('a bad level is refused in words before any call to Shopify', async () => {
  for (const below of ['abc', '20 items', '1,000', '2e3', '--1', '.', '+']) {
    const source = sourceOf()
    await assert.rejects(plugin.run({ below, source }), /Enter a number for Below/, JSON.stringify(below))
    assert.equal(source.calls, 0, below)
  }
  for (const below of ['-1', '-0.5', -3]) {
    const source = sourceOf()
    await assert.rejects(plugin.run({ below, source }), /Enter zero or a positive number for Below/, JSON.stringify(below))
    assert.equal(source.calls, 0)
  }
  for (const below of [NaN, Infinity, -Infinity]) {
    const source = sourceOf()
    await assert.rejects(plugin.run({ below, source }), /finite number for Below/)
    assert.equal(source.calls, 0)
  }
  const source = sourceOf()
  await assert.rejects(plugin.run({ below: true, source }), /Enter a number for Below/)
  assert.equal(source.calls, 0)
  await assert.rejects(plugin.run({ below: '9'.repeat(400), source }), /smaller number for Below/)
  assert.equal(source.calls, 0)
})

test('only the Apply action exists; a bad action is refused before reading Shopify', async () => {
  const source = sourceOf()
  assert.equal((await plugin.run({ action: 'Apply', below: '20', source })).summary, '3 products')
  await assert.rejects(plugin.run({ ...{ action: 'Delete' }, source }), /"Delete" is not one of Apply/)
  assert.equal(source.calls, 1)
})

test('without the connector, or when Shopify refuses, run rejects with a readable reason and returns no partial list', async () => {
  await assert.rejects(plugin.run({ below: '20' }), /Restock needs the Shopify connector.*Plugins/)
  const refused = new Error('Shopify refused the access token (HTTP 401). Check the accessToken setting for the Shopify connector under Plugins.')
  const failed = await plugin.run({ below: '20', source: { listProducts: async () => { throw refused } } }).then(() => null, error => error)
  assert.equal(failed, refused)
  await assert.rejects(plugin.run({ source: { listProducts: async () => ({ products: 'not a list' }) } }), /product list Restock could not read/)
  await assert.rejects(plugin.run({ source: { listProducts: async () => ({ products: [{ title: 'Bad', inStock: 1.5 }] }) } }), /whole-number stock quantity/)
  await assert.rejects(plugin.run({ source: { listProducts: async () => ({ products: [{ title: null, inStock: 1 }] }) } }), /every product needs a title/)
})

test('the plugin registers restock_run and its route against the Shopify service, and the tool runs the same operation', async () => {
  const tools = [], routes = [], requested = []
  const connector = sourceOf()
  const fakeCtx = {
    inject(names, use) {
      requested.push(names)
      if (names.includes('shopify')) return use({
        shopify: connector,
        effect: start => start(),
        tools: { register: t => { tools.push(t); return () => {} } },
        webServer: { register: r => { routes.push(r); return () => {} } },
      })
      return () => {}
    },
  }
  plugin.apply(fakeCtx)
  assert.deepEqual(requested, [['shopify'], ['shopify', 'webServer']])
  assert.deepEqual(tools.map(t => t.name), ['restock_run'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(tools[0].parameters.properties.below.type, 'string')
  const throughTool = await tools[0].execute({ below: '20', action: 'Apply' })
  assert.deepEqual(throughTool, await plugin.run({ below: '20', source: sourceOf() }))
  assert.equal(plugin.formatResult(throughTool).split('\n')[0], '3 products')
  assert.ok(plugin.formatResult(throughTool).includes('Almost There Apron | 19 in stock'))
  assert.equal(connector.calls, 1)
})

test('the route answers with the same result and sends only a reason, never rows or a count, on failure', async () => {
  const call = async (handler, method, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handler(req, res)
    return res
  }
  const source = sourceOf()
  const handler = plugin.createHandler(source)
  const ok = await call(handler, 'POST', JSON.stringify({ action: 'Apply', below: '20' }))
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, await plugin.run({ below: '20', source: sourceOf() }))
  assert.equal(ok.headers['content-type'], 'application/json')
  const bad = await call(handler, 'POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  assert.equal('rows' in bad.body, false)
  assert.equal('summary' in bad.body, false)
  const invalid = await call(handler, 'POST', JSON.stringify({ below: 'twenty' }))
  assert.equal(invalid.statusCode, 400)
  assert.match(invalid.body.error, /Enter a number for Below/)
  assert.deepEqual(Object.keys(invalid.body), ['error'])
  const refused = plugin.createHandler({ listProducts: async () => { throw new Error('Shopify refused the access token (HTTP 401). Check the accessToken setting for the Shopify connector under Plugins.') } })
  const failed = await call(refused, 'POST', JSON.stringify({ below: '' }))
  assert.equal(failed.statusCode, 400)
  assert.match(failed.body.error, /refused the access token \(HTTP 401\).*accessToken.*Plugins/)
  assert.deepEqual(Object.keys(failed.body), ['error'])
  assert.equal((await call(handler, 'GET')).statusCode, 405)
})
