import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const provided = {}
const provide = (name, value) => { provided[name] = value; return () => {} }

const store = () => {
  const kept = new Map()
  return {
    kept,
    resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined,
    describe: async ref => ({ configured: kept.has(ref), writable: true }),
    set: async (ref, value) => { kept.set(ref, value) },
    unset: async ref => { kept.delete(ref) },
  }
}
const ctxWith = credentials => ({ get: name => name === 'credentials' ? credentials : undefined })

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const rec = (id, fields) => ({ id, createdTime: '2026-01-01T00:00:00.000Z', fields })
const token = 'pat-for-unit-tests-only'

/** A fake clock: sleeps advance time and are recorded, so no test waits in real time. */
function clock(start = Date.UTC(2026, 0, 1, 0, 0, 0, 0)) {
  const state = { now: start, sleeps: [] }
  state.sleep = async ms => { state.sleeps.push(ms); state.now += ms }
  return state
}

test('the plugin registers its Stock tool and service, and its credential route when dsh has a web server', () => {
  const tools = [], routes = []
  plugin.apply({
    provide,
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    get: () => undefined,
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }, plugin.Config({}))
  assert.deepEqual(tools.map(t => t.name), ['airtable_list_stock_records'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(typeof provided[plugin.SERVICE]?.listStockRecords, 'function')
  assert.equal(plugin.Config({}).baseUrl, 'https://api.airtable.com')
  assert.equal(plugin.Config({}).token, '')
})

test('the token is the saved one, a trial setting wins over it, and a missing token is refused before any request', async () => {
  const credentials = store()
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), undefined)
  let called = false
  const doFetch = async () => { called = true; throw new Error('must not be called') }
  await assert.rejects(plugin.listStockRecords({ token: '   ', baseId: 'appTest', fetch: doFetch }), error => {
    assert.match(error.message, /token/i)
    assert.match(error.message, /Plugins/)
    return true
  })
  await assert.rejects(plugin.listStockRecords({ token: undefined, baseId: 'appTest', fetch: doFetch }), /personal access token/)
  assert.equal(called, false)
  credentials.kept.set(plugin.CREDENTIAL, 'saved-pat')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), 'saved-pat')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ token: 'trial-pat' })), 'trial-pat')
})

test('the endpoint defaults to the real API, encodes base IDs, and refuses a blank baseId or a non-http origin', () => {
  assert.equal(plugin.recordsEndpoint(undefined, 'appTest'), 'https://api.airtable.com/v0/appTest/Stock')
  assert.equal(plugin.recordsEndpoint('https://api.airtable.com/', 'appTest'), 'https://api.airtable.com/v0/appTest/Stock')
  assert.equal(plugin.recordsEndpoint('https://api.airtable.com/v0/', 'appTest'), 'https://api.airtable.com/v0/appTest/Stock')
  assert.equal(plugin.recordsEndpoint('http://127.0.0.1:1/prefix', 'app Test/1'), 'http://127.0.0.1:1/prefix/v0/app%20Test%2F1/Stock')
  assert.throws(() => plugin.recordsEndpoint('https://api.airtable.com', '   '), /baseId is missing/)
  assert.throws(() => plugin.recordsEndpoint('ftp://example.test', 'appTest'), /must start with https/)
  assert.throws(() => plugin.recordsEndpoint('not an address', 'appTest'), /not a valid http\(s\) address/)
})

test('every page is read with GET, pageSize 100 and each opaque offset unchanged; short pages do not stop the read', async () => {
  const opaque = 'itr+Q/7=='
  const first = [rec('rec1', { Name: 'Bolt', Quantity: 4, Done: true, Notes: 'extra field' }), rec('rec2', { Name: 'Nut', Quantity: 0 })]
  const second = [rec('rec3', { Name: 'Washer', Quantity: 2, Done: true })]
  const seen = []
  const doFetch = async (url, init) => {
    seen.push({ url, init })
    return new URL(url).searchParams.get('offset') === opaque ? json({ records: second }) : json({ records: first, offset: opaque })
  }
  const state = clock()
  const result = await plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep })
  assert.equal(seen.length, 2)
  assert.equal(result.count, 3)
  assert.equal(result.pages, 2)
  assert.deepEqual(result.records, [...first, ...second])
  for (const call of seen) {
    assert.equal(call.init.method, 'GET')
    assert.equal(call.init.headers.Authorization, 'Bearer ' + token)
    assert.equal(call.init.body, undefined)
    assert.equal(new URL(call.url).pathname, '/v0/appTest/Stock')
    assert.equal(new URL(call.url).searchParams.get('pageSize'), '100')
  }
  assert.equal(new URL(seen[0].url).searchParams.has('offset'), false)
  assert.equal(new URL(seen[1].url).searchParams.get('offset'), opaque)
  assert.match(seen[1].url, /offset=itr%2BQ%2F7%3D%3D/)
  // Omitted Done stays omitted; numeric zero stays present as zero; extra fields pass through untouched.
  assert.equal('Done' in result.records[1].fields, false)
  assert.equal(result.records[1].fields.Quantity, 0)
  assert.equal(result.records[0].fields.Notes, 'extra field')
  // Starts are spaced by the pacer; fake fetch answers instantly, so the second start waits 205 ms.
  assert.deepEqual(state.sleeps, [plugin.MIN_REQUEST_INTERVAL_MS])
})

test('a short page with no offset is the last page', async () => {
  const only = [rec('rec1', { Name: 'Bolt', Quantity: 1, Done: true })]
  const result = await plugin.listStockRecords({ token, baseId: 'appTest', fetch: async () => json({ records: only }) })
  assert.deepEqual(result, { count: 1, pages: 1, records: only })
})

test('Retry-After reads delta-seconds including decimals and HTTP-dates, and refuses absent or unreadable values', () => {
  assert.equal(plugin.retryAfterMs('1'), 1000)
  assert.equal(plugin.retryAfterMs('1.5'), 1500)
  assert.equal(plugin.retryAfterMs('0.001'), 1)
  assert.equal(plugin.retryAfterMs('0'), 0)
  assert.equal(plugin.retryAfterMs(undefined), undefined)
  assert.equal(plugin.retryAfterMs(null), undefined)
  assert.equal(plugin.retryAfterMs(''), undefined)
  assert.equal(plugin.retryAfterMs('soon'), undefined)
  assert.equal(plugin.retryAfterMs('-1'), undefined)
  const now = Date.UTC(2026, 0, 1, 0, 0, 0, 0)
  assert.equal(plugin.retryAfterMs(new Date(now + 3000).toUTCString(), now), 3000)
  assert.equal(plugin.retryAfterMs(new Date(now - 3000).toUTCString(), now), 0)
})

for (const [label, header, expected] of [
  ['whole seconds', '1', 1000 + plugin.RETRY_SLACK_MS],
  ['decimal seconds', '0.25', 250 + plugin.RETRY_SLACK_MS],
  ['an HTTP-date', 'date', 2000 + plugin.RETRY_SLACK_MS],
  ['a missing header', undefined, 1000 + plugin.RETRY_SLACK_MS],
  ['an unreadable header', 'soon', 1000 + plugin.RETRY_SLACK_MS],
]) {
  test(`HTTP 429 waits the full Retry-After (${label}) plus slack and retries the identical page request`, async () => {
    const state = clock()
    const urls = []
    const doFetch = async url => {
      urls.push(url)
      if (urls.length === 1) {
        const headers = header === 'date' ? { 'Retry-After': new Date(state.now + 2000).toUTCString() } : header === undefined ? {} : { 'Retry-After': header }
        return json({ error: { type: 'RATE_LIMIT_REACHED', message: 'Wait and retry' } }, 429, headers)
      }
      return json({ records: [rec('rec1', { Name: 'Bolt', Quantity: 0 })] })
    }
    const result = await plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep })
    assert.equal(result.count, 1)
    assert.equal(urls.length, 2)
    assert.equal(urls[1], urls[0], 'the retry is the identical URL, including the same opaque offset')
    assert.equal(state.sleeps[0], expected)
    assert.ok(state.sleeps[0] >= 1000 || expected < 1000)
  })
}

test('a 429 in the middle of a multi-page read waits, then retries the same offset and completes every page', async () => {
  const state = clock()
  const calls = []
  const doFetch = async url => {
    const offset = new URL(url).searchParams.get('offset')
    calls.push({ offset, at: state.now })
    if (offset === null) return json({ records: [rec('rec1', { Name: 'One', Quantity: 1, Done: true })], offset: 'next-page' })
    if (calls.filter(call => call.offset === 'next-page').length === 1) return json({ error: { type: 'RATE_LIMIT_REACHED' } }, 429, { 'Retry-After': '1' })
    return json({ records: [rec('rec2', { Name: 'Two', Quantity: 0 })] })
  }
  const result = await plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep })
  assert.deepEqual(result.records.map(r => r.id), ['rec1', 'rec2'])
  assert.deepEqual(calls.map(c => c.offset), [null, 'next-page', 'next-page'])
  const refused = calls[1].at
  const retried = calls[2].at
  assert.ok(retried - refused >= 1000, 'retry reached the server at least one full second after the 429')
  assert.ok(state.sleeps.some(ms => ms >= 1000 + plugin.RETRY_SLACK_MS))
})

test('rate-limit retries are bounded per call; exhausting them rejects with no partial records', async () => {
  const state = clock()
  let calls = 0
  const doFetch = async () => {
    calls++
    if (calls === 1) return json({ records: [rec('rec1', { Name: 'Already read', Quantity: 1 })], offset: 'next' })
    return json({ error: { type: 'RATE_LIMIT_REACHED' } }, 429, { 'Retry-After': '0' })
  }
  await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep }), error => {
    assert.match(error.message, /HTTP 429/)
    assert.match(error.message, /after 20 retries/)
    assert.match(error.message, /Nothing was returned/)
    return true
  })
  assert.equal(calls, 1 + 1 + plugin.MAX_RATE_LIMIT_RETRIES)
  assert.equal(state.sleeps.filter(ms => ms === plugin.RETRY_SLACK_MS).length, plugin.MAX_RATE_LIMIT_RETRIES)
})

for (const [status, pattern] of [
  [401, /refused the personal access token \(HTTP 401\).*token setting.*Airtable connector under Plugins/],
  [403, /denied access \(HTTP 403\).*token setting.*data\.records:read/],
  [404, /could not find base "appTest".*HTTP 404.*baseId setting/],
  [422, /answered HTTP 422.*INVALID_REQUEST_UNKNOWN: Could not parse offset/],
  [500, /answered HTTP 500.*server error/],
]) {
  test(`HTTP ${status} rejects the whole read with a readable reason and never echoes the token`, async () => {
    const secret = 'very-secret-pat-value'
    const body = status === 422
      ? { error: { type: 'INVALID_REQUEST_UNKNOWN', message: `Could not parse offset; token was ${secret}` } }
      : { error: { type: 'ERROR', message: 'server error for ' + secret } }
    const doFetch = async () => json(body, status)
    await assert.rejects(plugin.listStockRecords({ token: secret, baseId: 'appTest', fetch: doFetch }), error => {
      assert.match(error.message, pattern)
      assert.equal(error.message.includes(secret), false, 'the token is never part of an error')
      return true
    })
  })
}

test('a network failure, an unreadable error reply, or a malformed success reply rejects without records', async () => {
  const secret = 'network-secret-pat'
  await assert.rejects(plugin.listStockRecords({ token: secret, baseId: 'appTest', fetch: async () => { throw new Error('socket closed while sending ' + secret) } }), error => {
    assert.match(error.message, /Could not reach Airtable: socket closed/)
    assert.equal(error.message.includes(secret), false)
    return true
  })
  await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: async () => new Response('<html>gateway</html>', { status: 502 }) }), /answered HTTP 502/)
  await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: async () => new Response('not json', { status: 200 }) }), /malformed reply.*was not JSON/)
  for (const body of [{}, { records: 'none' }, { records: [null] }, { records: [{ id: 'rec1' }] }, { records: [{ id: 'rec1', fields: [] }] }]) {
    await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: async () => json(body) }), /malformed/)
  }
  for (const offset of [2, null, '', {}, []]) {
    await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: async () => json({ records: [], offset }) }), /malformed page: offset/)
  }
})

test('a repeated opaque offset is refused instead of looping', async () => {
  const state = clock()
  let calls = 0
  const doFetch = async () => {
    calls++
    return json({ records: [rec('rec' + calls, { Name: 'Part ' + calls, Quantity: calls })], offset: 'same-again' })
  }
  await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep }), /repeated an offset/)
  assert.equal(calls, 2)
})

test('an error on a later page rejects the whole read; nothing partial comes back', async () => {
  const state = clock()
  const doFetch = async url => {
    if (new URL(url).searchParams.has('offset')) return json({ error: { type: 'INVALID_REQUEST_UNKNOWN', message: 'bad offset' } }, 422)
    return json({ records: [rec('rec1', { Name: 'Only on page one', Quantity: 3 })], offset: 'page-two' })
  }
  await assert.rejects(plugin.listStockRecords({ token, baseId: 'appTest', fetch: doFetch, now: () => state.now, sleep: state.sleep }), /HTTP 422/)
})

test('reads on one pacer are serialized, and request starts are spaced by about 205 ms', async () => {
  const state = clock()
  const pacer = new plugin.RequestPacer({ now: () => state.now, sleep: state.sleep })
  const order = []
  const first = pacer.run(async () => { order.push('first-start'); await new Promise(resolve => setImmediate(resolve)); order.push('first-end'); return 'A' })
  const second = pacer.run(async () => { order.push('second-start'); return 'B' })
  assert.deepEqual(await Promise.all([first, second]), ['A', 'B'])
  assert.deepEqual(order, ['first-start', 'first-end', 'second-start'])

  const spaced = new plugin.RequestPacer({ now: () => state.now, sleep: state.sleep })
  await spaced.beforeRequest()
  state.now += 100
  await spaced.beforeRequest()
  assert.equal(state.sleeps.at(-1), 105)
  state.now += 300
  const before = state.sleeps.length
  await spaced.beforeRequest()
  assert.equal(state.sleeps.length, before, 'no extra wait when the interval has already passed')
})

test('the provided service reads at each call with the trial token or the saved token, and formats raw records for the tool', async () => {
  const saved = store()
  const tools = []
  const ctx = {
    get: name => name === 'credentials' ? saved : undefined,
    provide,
    effect: start => start(),
    inject: () => {},
    tools: { register: t => { tools.push(t); return () => {} } },
  }
  plugin.apply(ctx, plugin.Config({ baseId: 'appTest', token: 'trial-setting-token' }))
  const originalFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => { seen.push({ url, init }); return json({ records: [rec('rec1', { Name: 'Bolt', Quantity: 0 })] }) }
  try {
    const result = await provided.airtable.listStockRecords()
    assert.equal(result.count, 1)
    assert.equal(seen[0].url, 'https://api.airtable.com/v0/appTest/Stock?pageSize=100')
    assert.equal(seen[0].init.headers.Authorization, 'Bearer trial-setting-token')
    assert.equal(plugin.formatStock(result), '1 part in 1 page of Stock\nrec1 | {"Name":"Bolt","Quantity":0}')
    saved.kept.set(plugin.CREDENTIAL, 'saved-store-token')
    plugin.apply(ctx, plugin.Config({ baseId: 'appTest' }))
    await provided.airtable.listStockRecords()
    assert.equal(seen[1].init.headers.Authorization, 'Bearer saved-store-token')
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(tools.length, 2)
  const rendered = tools[0].output.render({}, { count: 2, pages: 1, records: [rec('rec1', { Name: 'Bolt', Quantity: 4, Done: true }), rec('rec2', { Name: 'Nut', Quantity: 0 })] })
  assert.match(rendered[0].text, /^2 parts in 1 page of Stock/)
  assert.match(rendered[0].text, /"Done":true/)
  assert.match(rendered[0].text, /rec2 \| \{"Name":"Nut","Quantity":0\}/)
})

test('the credential form route saves, reports and removes the token, and never returns it', async () => {
  const credentials = store()
  const handle = plugin.credentialRoute(ctxWith(credentials))
  const call = async (method, body, type = 'application/json') => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: { 'content-type': type } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handle(req, res)
    return res
  }
  assert.deepEqual((await call('GET')).body, { saved: false })
  assert.deepEqual((await call('POST', JSON.stringify({ value: ' pat_saved_by_form ' }))).body, { saved: true })
  assert.equal(credentials.kept.get(plugin.CREDENTIAL), 'pat_saved_by_form')
  const read = await call('GET')
  assert.deepEqual(read.body, { saved: true })
  assert.equal(read.text.includes('pat_saved_by_form'), false)
  assert.equal((await call('POST', JSON.stringify({ value: '' }))).statusCode, 400)
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415)
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(credentials.kept.size, 0)
})
