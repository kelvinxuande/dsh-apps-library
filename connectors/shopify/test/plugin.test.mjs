import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

/** What the plugin provided, by service name, as cordis keeps it for the apps that ask. */
const provided = {}
const provide = (name, value) => { provided[name] = value; return () => {} }

/** A credential store as dsh's is used here: describe says whether one is set, never its value. */
const store = () => {
  const kept = new Map()
  return { kept, resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined, describe: async ref => ({ configured: kept.has(ref), writable: true }), set: async (ref, value) => { kept.set(ref, value) }, unset: async ref => { kept.delete(ref) } }
}
const ctxWith = credentials => ({ get: name => name === 'credentials' ? credentials : undefined })

const TOKEN = 'shpat_unit_test_token_never_print'
const BASE = 'http://shopify.test'

function clock(start = 100000) {
  return {
    t: start,
    waits: [],
    now() { return this.t },
    async sleep(ms) { this.waits.push(ms); this.t += ms },
    advance(ms) { this.t += ms },
  }
}

function reply(status, payload, headers = {}) {
  return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function cost(requested = 252, actual = requested, available = 1800, maximum = 2000, rate = 100) {
  return { requestedQueryCost: requested, actualQueryCost: actual, throttleStatus: { maximumAvailable: maximum, currentlyAvailable: available, restoreRate: rate } }
}

function page(nodes, cursor, hasNext, pageCost = cost()) {
  return { data: { products: { nodes, pageInfo: { hasNextPage: hasNext, endCursor: cursor } } }, extensions: { cost: pageCost } }
}

function fixture(count = 1001) {
  return Array.from({ length: count }, (_, k) => ({ id: 'gid://shopify/Product/' + (100000 + k), title: `Unit Product ${k + 1}`, totalInventory: k + 1 === count ? 0 : (k * 7) % 61 }))
}

test('the plugin registers shopify_list_products and its credential route, and provides the service its tool calls', () => {
  const tools = [], routes = []
  plugin.apply({ provide,
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    get: () => undefined,
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }, plugin.Config({}))
  assert.deepEqual(tools.map(t => t.name), ['shopify_list_products'])
  assert.deepEqual(routes.map(r => r.path), ['/shopify/credential'])
  assert.equal(typeof provided[plugin.SERVICE]?.listProducts, 'function')
  assert.deepEqual(tools[0].parameters, { type: 'object', properties: {} })
  assert.deepEqual(plugin.Config({}), { accessToken: '', baseUrl: plugin.DEFAULT_BASE_URL })
  assert.equal(plugin.DEFAULT_BASE_URL, 'https://your-store.myshopify.com')
})

test('the token is the saved one, a trial setting wins over it, and with neither the user is told where to enter accessToken', async () => {
  const credentials = store()
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), undefined)
  await assert.rejects(plugin.listProducts({ token: undefined, baseUrl: BASE, fetch: async () => { throw new Error('must not be called') } }), error => /accessToken/.test(error.message) && /Plugins/.test(error.message) && /read_products/.test(error.message))
  let called = false
  await assert.rejects(plugin.listProducts({ token: '   ', baseUrl: BASE, fetch: async () => { called = true; return reply(200, {}) } }), /No Shopify accessToken/)
  assert.equal(called, false, 'a missing token is refused before any request')
  credentials.kept.set(plugin.CREDENTIAL, 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ accessToken: 'trial-token' })), 'trial-token')
  await assert.rejects(plugin.listProducts({ token: '\t ', baseUrl: BASE, fetch: async () => { throw new Error('must not be called') } }), /Open Plugins/)
})

test('baseUrl: a store address gets the Admin GraphQL path, full test addresses are kept, trailing slashes and whitespace are trimmed', () => {
  assert.equal(plugin.graphqlEndpoint('https://acme-rocks.myshopify.com'), 'https://acme-rocks.myshopify.com/admin/api/2026-10/graphql.json')
  assert.equal(plugin.graphqlEndpoint('  https://acme-rocks.myshopify.com///  '), 'https://acme-rocks.myshopify.com/admin/api/2026-10/graphql.json')
  assert.equal(plugin.graphqlEndpoint('http://127.0.0.1:43120/graphql'), 'http://127.0.0.1:43120/graphql')
  assert.equal(plugin.graphqlEndpoint('http://127.0.0.1:43120/graphql.json/'), 'http://127.0.0.1:43120/graphql.json')
  assert.equal(plugin.graphqlEndpoint('http://127.0.0.1:43120/admin/api/2026-10/graphql.json'), 'http://127.0.0.1:43120/admin/api/2026-10/graphql.json')
  assert.throws(() => plugin.graphqlEndpoint(''), /baseUrl is missing/)
  assert.throws(() => plugin.graphqlEndpoint('ftp://store'), /must start with https/)
  assert.throws(() => plugin.graphqlEndpoint('not a url'), /not a valid/)
})

test('it reads every page at first: 250 with the token header, returning all 1001 titles and quantities in order', async () => {
  const clockState = clock()
  const pacer = new plugin.CostPacer({ now: () => clockState.now(), sleep: ms => clockState.sleep(ms) })
  const all = fixture()
  const sizes = [250, 250, 250, 250, 1]
  const requests = []
  const doFetch = async (url, init) => {
    requests.push({ url, init })
    const index = requests.length - 1
    const offset = sizes.slice(0, index).reduce((a, b) => a + b, 0)
    const rows = all.slice(offset, offset + sizes[index])
    return reply(200, page(rows, 'opaque-cursor-' + (offset + rows.length), index < sizes.length - 1))
  }
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE + '/', fetch: doFetch, pacer })
  assert.equal(result.count, 1001)
  assert.equal(result.pages, 5)
  assert.equal(result.products.length, 1001)
  assert.deepEqual(result.products[0], { title: 'Unit Product 1', inStock: 0 })
  assert.deepEqual(result.products[999], { title: 'Unit Product 1000', inStock: (999 * 7) % 61 })
  assert.deepEqual(result.products[1000], { title: 'Unit Product 1001', inStock: 0 })
  assert.equal(requests.length, 5)
  for (const [index, request] of requests.entries()) {
    assert.equal(request.url, BASE + '/admin/api/2026-10/graphql.json')
    assert.equal(request.init.method, 'POST')
    assert.equal(request.init.headers['X-Shopify-Access-Token'], TOKEN)
    assert.equal(request.init.headers['Content-Type'], 'application/json')
    assert.equal(request.init.headers.Authorization, undefined)
    const sent = JSON.parse(request.init.body)
    assert.deepEqual(sent.variables, { cursor: index === 0 ? null : 'opaque-cursor-' + (index * 250) })
    for (const part of ['first: 250', 'after: $cursor', 'nodes', 'id', 'title', 'totalInventory', 'pageInfo', 'hasNextPage', 'endCursor']) assert.ok(sent.query.includes(part), part)
    assert.ok(!/mutation/i.test(sent.query))
  }
  assert.deepEqual(clockState.waits, [], 'a full bucket needs no waiting')
  assert.equal(plugin.countLabel(1001), '1001 products')
  assert.equal(plugin.countLabel(1), '1 product')
  assert.equal(plugin.countLabel(0), '0 products')
  const text = plugin.formatProducts(result)
  assert.ok(text.startsWith('1001 products\n'))
  assert.ok(text.includes('Unit Product 1 | 0 in stock'))
  assert.ok(text.includes('Unit Product 1001 | 0 in stock'))
  assert.equal(text.split('\n').length, 1002)
})

test('a short page is not treated as the end: it follows hasNextPage until false', async () => {
  const bodies = [page([{ id: '1', title: 'One', totalInventory: 4 }], 'c1', true), page([{ id: '2', title: 'Two', totalInventory: 0 }], 'c2', false)]
  let calls = 0
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(200, bodies[calls++]) })
  assert.equal(calls, 2)
  assert.deepEqual(result.products, [{ title: 'One', inStock: 4 }, { title: 'Two', inStock: 0 }])
})

test('401, 403 and GraphQL ACCESS_DENIED name accessToken and Plugins, and never echo the token', async () => {
  for (const [status, body, pattern] of [
    [401, { errors: [{ message: 'Invalid token ' + TOKEN }] }, /refused the access token \(HTTP 401\).*accessToken.*Plugins/],
    [403, { errors: [{ message: 'Denied', extensions: { code: 'ACCESS_DENIED' } }] }, /denied access \(HTTP 403, ACCESS_DENIED\).*read_products.*accessToken.*Plugins/],
    [200, { errors: [{ message: 'Denied for ' + TOKEN, extensions: { code: 'ACCESS_DENIED' } }] }, /denied access.*ACCESS_DENIED.*read_products.*accessToken.*Plugins/],
  ]) {
    await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(status, body) }), error => {
      assert.ok(pattern.test(error.message), error.message)
      assert.ok(!error.message.includes(TOKEN), 'the token is not echoed')
      return true
    })
  }
})

test('other GraphQL errors, HTTP errors and malformed replies reject the whole read', async () => {
  const bad = [
    [{ errors: [{ message: 'Field does not exist', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] }, /GRAPHQL_VALIDATION_FAILED: Field does not exist/],
    [{ data: { products: { nodes: [{ id: '1', title: 'Partial', totalInventory: 1 }], pageInfo: { hasNextPage: false, endCursor: null } } } }, /without extensions\.cost/],
    [{ data: { products: { nodes: [{ id: '1', title: 'Bad qty', totalInventory: 1.5 }], pageInfo: { hasNextPage: false, endCursor: null } } }, extensions: { cost: cost() } }, /integer totalInventory/],
    [{ data: { products: { nodes: [{ id: '1', title: null, totalInventory: 1 }], pageInfo: { hasNextPage: false, endCursor: null } } }, extensions: { cost: cost() } }, /malformed product/],
    [{ data: { products: { nodes: [], pageInfo: { hasNextPage: 'yes', endCursor: null } } }, extensions: { cost: cost() } }, /hasNextPage is not a boolean/],
    [{ data: { products: {} }, extensions: { cost: cost() } }, /nodes or pageInfo are missing/],
    [{ data: {}, extensions: { cost: cost() } }, /products are missing/],
  ]
  for (const [body, pattern] of bad) {
    await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(200, body) }), pattern)
  }
  await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(200, '<html>not json</html>') }), /malformed reply.*not JSON/)
  await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(500, { errors: [{ message: 'Internal error' }] }) }), /HTTP 500: Internal error/)
  const network = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => { throw new Error('socket closed for ' + TOKEN) } }).catch(error => error)
  assert.match(network.message, /Could not reach Shopify/)
  assert.ok(!network.message.includes(TOKEN))
})

test('a failure on a later page rejects the whole read instead of returning the pages already seen', async () => {
  let calls = 0
  await assert.rejects(plugin.listProducts({
    token: TOKEN, baseUrl: BASE,
    fetch: async () => {
      calls++
      if (calls === 1) return reply(200, page([{ id: '1', title: 'First page', totalInventory: 3 }], 'next', true))
      return reply(200, { errors: [{ message: 'Something went wrong' }] })
    },
  }), /Something went wrong/)
  assert.equal(calls, 2)
})

test('pagination guards reject a missing cursor or a repeated cursor', async () => {
  await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: async () => reply(200, page([{ id: '1', title: 'One', totalInventory: 1 }], null, true)) }), /gave no endCursor/)
  let calls = 0
  await assert.rejects(plugin.listProducts({
    token: TOKEN, baseUrl: BASE,
    fetch: async () => {
      calls++
      return reply(200, page([{ id: String(calls), title: 'Product ' + calls, totalInventory: calls }], 'same-cursor', true))
    },
  }), /repeated an endCursor/)
  assert.equal(calls, 2)
})

test('THROTTLED in HTTP 200: reads extensions.cost, waits points/restoreRate plus its safety margin, then resends the same page', async () => {
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  const requests = []
  const doFetch = async (_url, init) => {
    requests.push(JSON.parse(init.body))
    if (requests.length === 1) {
      const throttledCost = cost(252, null, 30, 2000, 100)
      return reply(200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED', cost: throttledCost } }], extensions: { cost: throttledCost } })
    }
    return reply(200, page([{ id: '1', title: 'After waiting', totalInventory: 7 }], null, false, cost(252, 252, 2000, 2000, 100)))
  }
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1], 'the identical page is resent')
  assert.deepEqual(result.products, [{ title: 'After waiting', inStock: 7 }])
  assert.deepEqual(c.waits, [2320], '222 missing points at 100/s = 2220ms, plus 100ms safety')
  assert.equal(c.t, 102320)
})

test('a THROTTLED answer with cost only inside errors[].extensions is still honoured, and no positive wait falls back to a full second', async () => {
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  let calls = 0
  const throttledCost = cost(252, null, 900, 2000, 100)
  const doFetch = async () => {
    calls++
    if (calls === 1) return reply(200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED', cost: throttledCost } }] })
    return reply(200, page([], null, false))
  }
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  assert.equal(calls, 2)
  assert.deepEqual(c.waits, [1000], 'the cost cannot show a positive wait, so it backs off a full second')
  assert.equal(result.count, 0)
})

test('persistent throttling is retried only after waits and is bounded', async () => {
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  let calls = 0
  const throttledCost = cost(252, null, 0, 2000, 100)
  const doFetch = async () => {
    calls++
    return reply(200, { errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }], extensions: { cost: throttledCost } })
  }
  await assert.rejects(plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer }), /kept throttling.*after 13 tries/)
  assert.equal(calls, plugin.MAX_THROTTLE_RETRIES + 1)
  assert.equal(c.waits.length, plugin.MAX_THROTTLE_RETRIES)
  assert.ok(c.waits.every(ms => ms >= 2620), 'every retry waited for the reported refill')
})

test('proactive pacing sleeps until the next requested query is affordable, using reported cost instead of request count', async () => {
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  const sentAt = []
  let calls = 0
  const doFetch = async () => {
    sentAt.push(c.t)
    calls++
    if (calls === 1) return reply(200, page([{ id: '1', title: 'First', totalInventory: 10 }], 'next', true, cost(252, 252, 10, 2000, 100)))
    return reply(200, page([{ id: '2', title: 'Second', totalInventory: 20 }], null, false, cost(252, 252, 1800, 2000, 100)))
  }
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  assert.equal(result.count, 2)
  assert.deepEqual(sentAt, [100000, 102520], '242 missing points at 100/s = 2420ms, plus 100ms safety')
  assert.deepEqual(c.waits, [2520])
  assert.ok(pacer.available() > 2000 - 252)
})

test('a later call on the same connector waits for the remembered bucket, and calls are serialized', async () => {
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  const sentAt = []
  let active = 0, maxActive = 0
  const doFetch = async () => {
    active++
    maxActive = Math.max(maxActive, active)
    sentAt.push(c.t)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    return reply(200, page([{ id: '1', title: 'Paced', totalInventory: 1 }], null, false, cost(252, 252, 2, 2000, 100)))
  }
  const first = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  const second = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  assert.equal(first.count, 1)
  assert.equal(second.count, 1)
  assert.equal(maxActive, 1)
  assert.equal(c.waits.length, 1)
  assert.equal(c.waits[0], 2600, '250 missing points at 100/s = 2500ms, plus 100ms safety')
  const times = clock()
  const serial = new plugin.CostPacer({ now: () => times.now(), sleep: ms => times.sleep(ms) })
  let inflight = 0, peak = 0
  const slow = async () => { inflight++; peak = Math.max(peak, inflight); await new Promise(r => setTimeout(r, 10)); inflight--; return reply(200, page([], null, false, cost(252, 252, 1800))) }
  await Promise.all([
    plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: slow, pacer: serial }),
    plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: slow, pacer: serial }),
  ])
  assert.equal(peak, 1, 'two calls on one connector never overlap')
})

test('unexpected 429 and 503 honour Retry-After (seconds or HTTP date), with a bounded one-second fallback when absent', async () => {
  assert.equal(plugin.retryAfterMs('2', 1000), 2000)
  assert.equal(plugin.retryAfterMs('0.5', 1000), 500)
  assert.equal(plugin.retryAfterMs(new Date(100000).toUTCString(), 97000), 3000)
  assert.equal(plugin.retryAfterMs('soon', 1000), undefined)
  assert.equal(plugin.retryAfterMs(undefined, 1000), undefined)
  const c = clock()
  const pacer = new plugin.CostPacer({ now: () => c.now(), sleep: ms => c.sleep(ms) })
  let calls = 0
  const doFetch = async () => {
    calls++
    if (calls === 1) return reply(429, { errors: [{ message: 'slow down' }] }, { 'Retry-After': '2' })
    if (calls === 2) return reply(503, 'unavailable', { 'Retry-After': new Date(c.t + 4000).toUTCString() })
    if (calls === 3) return reply(503, 'still unavailable')
    return reply(200, page([{ id: '1', title: 'After retry', totalInventory: 3 }], null, false))
  }
  const result = await plugin.listProducts({ token: TOKEN, baseUrl: BASE, fetch: doFetch, pacer })
  assert.equal(result.count, 1)
  assert.deepEqual(c.waits, [2000, 4000, 1000])
})

test('the form route saves, reports and removes the access token, and never returns it', async () => {
  const credentials = store()
  const handle = plugin.credentialRoute(ctxWith(credentials))
  const call = async (method, body, type = 'application/json') => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: { 'content-type': type } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handle(req, res)
    return res
  }
  assert.deepEqual((await call('GET')).body, { saved: false })
  const saved = await call('POST', JSON.stringify({ value: ' my-secret-token ' }))
  assert.deepEqual(saved.body, { saved: true })
  assert.equal(credentials.kept.get(plugin.CREDENTIAL), 'my-secret-token')
  const read = await call('GET')
  assert.deepEqual(read.body, { saved: true })
  assert.ok(!read.text.includes('my-secret-token'))
  assert.equal((await call('POST', JSON.stringify({ value: '' }))).statusCode, 400)
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415, 'a form of another page cannot save a token')
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(credentials.kept.size, 0)
})
