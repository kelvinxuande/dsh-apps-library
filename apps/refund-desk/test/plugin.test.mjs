import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const KEY = 'sk_test_refund_desk_not_a_real_key'
const BASE = 'https://stripe.example.test'
const config = (more = {}) => ({ apiKey: KEY, baseUrl: BASE, ...more })
const jsonResponse = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})
const charge = (n, more = {}) => ({
  id: `ch_${String(n).padStart(3, '0')}`,
  object: 'charge',
  amount: 1000 + n,
  amount_refunded: 0,
  currency: 'usd',
  customer: `cus_${String(n).padStart(3, '0')}`,
  description: `Order ${n}`,
  refunded: false,
  status: 'succeeded',
  ...more,
})
const charges23 = Array.from({ length: 23 }, (_, at) => charge(23 - at))
charges23[0] = { ...charges23[0], refunded: true, amount_refunded: charges23[0].amount }
charges23[15] = { ...charges23[15], amount: 4500, description: 'Annual plan', customer: 'cus_annual' }
charges23[22] = { ...charges23[22], amount: 5, description: 'Last page sticker', customer: 'cus_last' }

/** A Stripe-like pager: 10 charges a page unless the caller asks for fewer/more. */
function pager(charges, pageSize = 10) {
  const calls = []
  const fetch = async (url, init) => {
    const target = new URL(url)
    calls.push({ target, init })
    const after = target.searchParams.get('starting_after')
    const start = after ? charges.findIndex(item => item.id === after) + 1 : 0
    const data = charges.slice(start, start + pageSize)
    return jsonResponse(200, { object: 'list', url: '/v1/charges', has_more: start + pageSize < charges.length, data })
  }
  return { fetch, calls }
}

const basicOf = init => {
  const [scheme, encoded] = init.headers.Authorization.split(' ')
  assert.equal(scheme, 'Basic')
  return Buffer.from(encoded, 'base64').toString('utf8')
}

test('settings: the key is trimmed; a missing or unusable key is refused in words before any request', async () => {
  assert.equal(plugin.apiKeyOf({ apiKey: `  ${KEY}  ` }), KEY)
  for (const value of [undefined, '', '   ', null]) {
    assert.throws(() => plugin.apiKeyOf({ apiKey: value }), error => {
      assert.equal(error.message, 'No Stripe API key is set. Add your secret key to the `apiKey` setting under Plugins, then reopen Refund Desk.')
      return true
    })
  }
  assert.throws(() => plugin.apiKeyOf({ apiKey: 'sk_test_a b' }), /spaces or control characters/)
  assert.throws(() => plugin.apiKeyOf({ apiKey: 'sk_test_a\nb' }), /spaces or control characters/)
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { data: [], has_more: false }) }
  await assert.rejects(plugin.run({}, { apiKey: '   ', baseUrl: BASE }, { fetch }), /No Stripe API key is set/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, { apiKey: '', baseUrl: BASE }, { fetch }), /No Stripe API key is set/)
  assert.equal(calls, 0, 'nothing may be sent without a key')
})

test('settings: baseUrl defaults to Stripe and accepts a server root, /v1, a path prefix or a trailing slash', () => {
  assert.equal(plugin.DEFAULT_BASE_URL, 'https://api.stripe.com')
  assert.equal(plugin.Config({}).baseUrl, plugin.DEFAULT_BASE_URL)
  assert.equal(plugin.Config({}).apiKey, '')
  assert.equal(plugin.apiRoot({}), 'https://api.stripe.com')
  assert.equal(plugin.apiRoot({ baseUrl: 'https://api.stripe.com/' }), 'https://api.stripe.com')
  assert.equal(plugin.apiRoot({ baseUrl: 'https://api.stripe.com/v1' }), 'https://api.stripe.com')
  assert.equal(plugin.apiRoot({ baseUrl: 'https://api.stripe.com/v1///' }), 'https://api.stripe.com')
  assert.equal(plugin.apiRoot({ baseUrl: 'http://127.0.0.1:4567/' }), 'http://127.0.0.1:4567')
  assert.equal(plugin.apiRoot({ baseUrl: 'http://127.0.0.1:4567/stripe/v1/' }), 'http://127.0.0.1:4567/stripe')
  assert.throws(() => plugin.apiRoot({ baseUrl: 'not a web address' }), /`baseUrl` setting is not a valid web address/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'ftp://stripe.example.test' }), /must be an http or https web address/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'https://user:pass@stripe.example.test' }), /must not contain a username or password/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'https://stripe.example.test?x=1' }), /without a query or fragment/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'https://stripe.example.test#frag' }), /without a query or fragment/)
})

test('amounts: integer cents become exact dollars and cents', () => {
  assert.equal(plugin.formatAmount(4500), '$45.00')
  assert.equal(plugin.formatAmount(5), '$0.05')
  assert.equal(plugin.formatAmount(1), '$0.01')
  assert.equal(plugin.formatAmount(0), '$0.00')
  assert.equal(plugin.formatAmount(100), '$1.00')
  assert.equal(plugin.formatAmount(1099), '$10.99')
  assert.equal(plugin.formatAmount(123456), '$1,234.56')
  assert.equal(plugin.formatAmount(999999999), '$9,999,999.99')
  for (const bad of [45.5, '4500', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => plugin.formatAmount(bad), /whole|integer number of cents/)
  }
})

test('rows: description, customer id and formatted amount; refunded in full means Refunded', () => {
  const plain = plugin.chargeToRow(charge(7, { amount: 4500, description: 'Annual plan', customer: 'cus_abc' }))
  assert.deepEqual(plain, { id: 'ch_007', Description: 'Annual plan', 'Customer ID': 'cus_abc', Amount: '$45.00', Status: 'Not refunded', refunded: false })
  const refunded = plugin.chargeToRow(charge(8, { refunded: true }))
  assert.equal(refunded.Status, 'Refunded')
  assert.equal(refunded.refunded, true)
  assert.equal(plugin.chargeToRow(charge(9, { amount_refunded: 1009 })).refunded, true, 'a full amount_refunded is also fully refunded')
  assert.equal(plugin.chargeToRow(charge(10, { amount_refunded: 100 })).refunded, false, 'a partial refund is still refundable')
  assert.equal(plugin.chargeToRow(charge(11, { description: null })).Description, 'No description')
  assert.equal(plugin.chargeToRow(charge(12, { customer: null }))['Customer ID'], 'No customer')
  assert.equal(plugin.chargeToRow(charge(13, { customer: { id: 'cus_expanded', object: 'customer' } }))['Customer ID'], 'cus_expanded')
  assert.equal(plugin.chargeToRow(charge(14, { amount: 0, amount_refunded: 0 })).refunded, false, 'a zero-amount charge is not mistaken for refunded')
  assert.throws(() => plugin.chargeToRow(null), /unexpected shape \(not an object\)/)
  assert.throws(() => plugin.chargeToRow({ amount: 10 }), /missing charge id/)
  assert.throws(() => plugin.chargeToRow({ id: 'ch_x', amount: 10.5 }), /whole number of cents/)
})

test('counts: singular and plural wording', () => {
  assert.equal(plugin.summaryFor(23), '23 charges')
  assert.equal(plugin.summaryFor(12), '12 charges')
  assert.equal(plugin.summaryFor(1), '1 charge')
  assert.equal(plugin.summaryFor(0), '0 charges')
})

test('listing: reads every page with the default page size and starting_after, preserving Stripe order', async () => {
  const { fetch, calls } = pager(charges23, 10)
  const result = await plugin.run({}, config(), { fetch, sleep: async () => {} })
  assert.equal(result.summary, '23 charges')
  assert.equal(result.rows.length, 23)
  assert.deepEqual(result.rows.map(row => row.id), charges23.map(item => item.id))
  assert.equal(calls.length, 3)
  assert.equal(calls[0].target.origin + calls[0].target.pathname, `${BASE}/v1/charges`)
  assert.equal(calls[0].target.searchParams.has('limit'), false, 'Stripe default page of 10 is used')
  assert.equal(calls[0].target.searchParams.has('starting_after'), false)
  assert.equal(calls[1].target.searchParams.get('starting_after'), charges23[9].id)
  assert.equal(calls[2].target.searchParams.get('starting_after'), charges23[19].id)
  for (const call of calls) {
    assert.equal(call.init.method, 'GET')
    assert.equal(basicOf(call.init), `${KEY}:`, 'Basic username is the key with an empty password')
    assert.equal(call.init.headers.Accept, 'application/json')
    assert.equal(call.init.body, undefined)
    assert.equal(call.target.href.includes(KEY), false, 'the key never travels in the address')
  }
  assert.deepEqual(result.rows[15], { id: charges23[15].id, Description: 'Annual plan', 'Customer ID': 'cus_annual', Amount: '$45.00', Status: 'Not refunded', refunded: false })
  assert.equal(result.rows[0].Status, 'Refunded')
  assert.equal(result.rows[0].refunded, true)
  assert.deepEqual(result.rows[22], { id: charges23[22].id, Description: 'Last page sticker', 'Customer ID': 'cus_last', Amount: '$0.05', Status: 'Not refunded', refunded: false })
})

test('listing: one charge, no charges, and a final page that says has_more false', async () => {
  const single = await plugin.run({}, config(), { fetch: pager([charge(1)], 10).fetch })
  assert.equal(single.summary, '1 charge')
  assert.equal(single.rows.length, 1)
  const none = await plugin.run({ action: 'list' }, config(), { fetch: pager([], 10).fetch })
  assert.deepEqual(none, { summary: '0 charges', rows: [] })
})

test('listing: a refused key shows nothing and names the apiKey setting; the key is never echoed', async () => {
  const secret = 'sk_test_super_secret_do_not_echo'
  let calls = 0
  const fetch = async (url, init) => {
    calls += 1
    assert.equal(basicOf(init), `${secret}:`)
    return jsonResponse(401, { error: { type: 'invalid_request_error', message: `Invalid API Key provided: ${secret}` } })
  }
  await assert.rejects(plugin.run({}, { apiKey: secret, baseUrl: BASE }, { fetch, sleep: async () => {} }), error => {
    assert.equal(error.message, 'Stripe refused the API key (HTTP 401). Check the `apiKey` setting under Plugins, then reopen Refund Desk.')
    assert.equal(error.message.includes(secret), false)
    return true
  })
  assert.equal(calls, 1, 'a refused key is not retried')
})

test('listing: 403, 404 and 500 are reported clearly, and only 429 is retried', async () => {
  for (const [status, pattern] of [[403, /refused access to the charges \(HTTP 403\)/], [404, /could not find the charges list at the configured `baseUrl` \(HTTP 404\)/], [500, /HTTP 500 while reading charges/]]) {
    let calls = 0
    const fetch = async () => { calls += 1; return jsonResponse(status, { error: { type: 'api_error', message: 'service said no' } }) }
    await assert.rejects(plugin.run({}, config(), { fetch, sleep: async () => {} }), error => {
      assert.match(error.message, pattern)
      assert.equal(error.message.includes(KEY), false)
      return true
    })
    assert.equal(calls, 1, `HTTP ${status} is not retried as throttling`)
  }
})

test('listing: a throttled page waits Retry-After and is retried identically; the full list is returned', async () => {
  const { fetch: normal, calls: normalCalls } = pager(charges23, 10)
  const calls = []
  const sleeps = []
  const fetch = async (url, init) => {
    calls.push({ target: new URL(url), init })
    if (calls.length === 1) return jsonResponse(429, { error: { type: 'rate_limit_error', message: 'Too many requests' } }, { 'retry-after': '2' })
    return normal(url, init)
  }
  const result = await plugin.run({}, config(), { fetch, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(result.summary, '23 charges')
  assert.equal(result.rows.length, 23)
  assert.equal(calls.length, 4, 'one refused page plus three pages read')
  assert.deepEqual(sleeps, [2000])
  assert.equal(calls[0].target.href, calls[1].target.href)
  assert.equal(calls[1].target.searchParams.has('starting_after'), false)
  for (const call of calls) assert.equal(basicOf(call.init), `${KEY}:`)
  assert.equal(normalCalls.length, 3)
})

test('rate limits: Retry-After accepts seconds or an HTTP-date, falls back to backoff, and stops after the budget', async () => {
  const now = Date.parse('2026-12-20T10:00:00Z')
  assert.equal(plugin.retryDelayMs({ 'Retry-After': '3' }, () => now), 3000)
  assert.equal(plugin.retryDelayMs({ 'retry-after': '0.25' }, () => now), 250)
  assert.equal(plugin.retryDelayMs(new Headers({ 'Retry-After': 'Sun, 20 Dec 2026 10:00:05 GMT' }), () => now), 5000)
  assert.equal(plugin.retryDelayMs({ 'Retry-After': 'long ago' }, () => now), null)
  assert.equal(plugin.retryDelayMs({}, () => now), null)
  assert.equal(plugin.rateLimitBackoffMs(0), 500)
  assert.equal(plugin.rateLimitBackoffMs(2), 2000)
  let calls = 0
  const always = async () => { calls += 1; return jsonResponse(429, { error: { type: 'rate_limit_error' } }) }
  const sleeps = []
  await assert.rejects(plugin.run({}, config(), { fetch: always, sleep: async ms => { sleeps.push(ms) } }), /still rate-limiting requests \(HTTP 429\) after 8 retries/)
  assert.equal(calls, 9)
  assert.deepEqual(sleeps, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000])
})

test('listing: malformed or incomplete replies never become a partial list', async () => {
  const badJson = async () => new Response('<html>gateway</html>', { status: 200 })
  await assert.rejects(plugin.listCharges(config(), { fetch: badJson }), /could not be read as JSON/)
  const noList = async () => jsonResponse(200, { object: 'list', data: 'oops' })
  await assert.rejects(plugin.listCharges(config(), { fetch: noList }), /expected a list with a data array/)
  const noMoreButEmpty = async () => jsonResponse(200, { data: [], has_more: true })
  await assert.rejects(plugin.listCharges(config(), { fetch: noMoreButEmpty }), /did not include the last charge id/)
  const badCharge = async () => jsonResponse(200, { data: [charge(1), { object: 'charge' }], has_more: false })
  await assert.rejects(plugin.listCharges(config(), { fetch: badCharge }), /unexpected shape \(missing charge id\)/)
  let calls = 0
  const repeated = async () => { calls += 1; return jsonResponse(200, { data: [charge(1)], has_more: true }) }
  await assert.rejects(plugin.listCharges(config(), { fetch: repeated }), /repeated a pagination cursor/)
  assert.equal(calls, 2)
})

test('dropped connections while listing are retried with backoff; exhausted retries name the server and setting', async () => {
  const { fetch: normal } = pager(charges23, 10)
  let calls = 0
  const sleeps = []
  const flaky = async (url, init) => {
    calls += 1
    if (calls === 1) { const error = new TypeError('fetch failed'); error.cause = { code: 'ECONNRESET' }; throw error }
    return normal(url, init)
  }
  const result = await plugin.listCharges(config(), { fetch: flaky, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(result.length, 23)
  assert.equal(calls, 4)
  assert.deepEqual(sleeps, [200])

  let attempts = 0
  const sleeps2 = []
  const broken = async () => { attempts += 1; const error = new TypeError('fetch failed'); error.cause = { code: 'ECONNREFUSED' }; throw error }
  await assert.rejects(plugin.listCharges(config(), { fetch: broken, sleep: async ms => { sleeps2.push(ms) } }), error => {
    assert.match(error.message, /Could not reach Stripe at https:\/\/stripe\.example\.test \(ECONNREFUSED\)/)
    assert.match(error.message, /`baseUrl` setting/)
    assert.equal(error.message.includes(KEY), false)
    return true
  })
  assert.equal(attempts, 5, 'first attempt plus four retries')
  assert.deepEqual(sleeps2, [200, 400, 800, 1600])
})

test('refund: POSTs a form-encoded full refund with Basic auth and an Idempotency-Key, then reports Refunded', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ target: new URL(url), init })
    return jsonResponse(200, { id: 're_123', object: 'refund', amount: 4500, charge: 'ch_later', currency: 'usd', status: 'succeeded' })
  }
  const result = await plugin.run({ action: 'Refund', chargeId: 'ch_later' }, config(), { fetch, sleep: async () => {} })
  assert.deepEqual(result, { summary: 'Refunded ch_later in full.', refundedId: 'ch_later', refundId: 're_123', alreadyRefunded: false })
  assert.equal(calls.length, 1)
  const { target, init } = calls[0]
  assert.equal(target.href, `${BASE}/v1/refunds`)
  assert.equal(init.method, 'POST')
  assert.equal(basicOf(init), `${KEY}:`)
  assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded')
  assert.equal(init.headers['Idempotency-Key'], 'refund-desk-full-ch_later')
  assert.equal(init.headers['Idempotency-Key'].length <= 255, true)
  assert.equal(init.headers['Idempotency-Key'].includes(KEY), false)
  assert.equal(init.body, 'charge=ch_later', 'form encoded, only the charge: no amount means refund in full')
  assert.equal(init.body.includes('amount'), false)
  assert.equal(init.body.trim().startsWith('{'), false, 'never JSON')
  assert.equal(plugin.idempotencyKeyFor('ch_later'), init.headers['Idempotency-Key'])
  assert.notEqual(plugin.idempotencyKeyFor('ch_other'), init.headers['Idempotency-Key'])
})

test('refund: a second call for the same charge reuses the key and Stripe records exactly one refund', async () => {
  const calls = []
  const saved = new Map()
  let refunds = 0
  const fetch = async (url, init) => {
    calls.push({ target: new URL(url), init })
    const key = init.headers['Idempotency-Key']
    if (saved.has(key)) return jsonResponse(200, saved.get(key))
    const body = new URLSearchParams(init.body)
    assert.equal(body.get('charge'), 'ch_015')
    assert.equal(body.has('amount'), false)
    const payload = { id: 're_once', object: 'refund', amount: 4500, charge: 'ch_015', currency: 'usd', status: 'succeeded' }
    saved.set(key, payload)
    refunds += 1
    return jsonResponse(200, payload)
  }
  const first = await plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch })
  const second = await plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch })
  assert.equal(refunds, 1)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key'])
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(first.refundId, 're_once')
  assert.equal(second.refundId, 're_once')
  assert.match(first.summary, /^Refunded ch_015 in full\./)
  assert.match(second.summary, /^Refunded ch_015 in full\./)
})

test('refund: simultaneous presses for one charge share one in-flight request', async () => {
  let calls = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  let stored = null
  const fetch = async (url, init) => {
    calls += 1
    if (stored) return jsonResponse(200, stored)
    await gate
    stored = { id: 're_shared', object: 'refund', amount: 4500, charge: 'ch_015', status: 'succeeded' }
    return jsonResponse(200, stored)
  }
  const first = plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch })
  const second = plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.refundId, 're_shared')
  assert.equal(b.refundId, 're_shared')
  assert.equal(calls, 1)
  assert.equal(a.refundedId, 'ch_015')
  assert.equal(b.refundedId, 'ch_015')
})

test('refund: a dropped connection after Stripe applied the refund is retried with the same Idempotency-Key and refunds once', async () => {
  const calls = []
  const sleeps = []
  let refunds = 0
  let saved = null
  const fetch = async (url, init) => {
    calls.push({ target: new URL(url), init })
    if (!saved) {
      saved = { id: 're_dropped', object: 'refund', amount: 4500, charge: 'ch_015', currency: 'usd', status: 'succeeded' }
      refunds += 1
      const error = new TypeError('fetch failed')
      error.cause = { code: 'ECONNRESET' }
      throw error
    }
    return jsonResponse(200, saved)
  }
  const result = await plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(calls.length, 2)
  assert.equal(refunds, 1)
  assert.deepEqual(sleeps, [200])
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'refund-desk-full-ch_015')
  assert.equal(calls[1].init.headers['Idempotency-Key'], calls[0].init.headers['Idempotency-Key'])
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(result.refundId, 're_dropped')
  assert.equal(result.refundedId, 'ch_015')
  assert.match(result.summary, /^Refunded ch_015 in full\./)
})

test('refund: if every retry is lost the error says the refund is unconfirmed and pressing Refund again is safe', async () => {
  let calls = 0
  const sleeps = []
  const keys = []
  const broken = async (url, init) => {
    calls += 1
    keys.push(init.headers['Idempotency-Key'])
    const error = new TypeError('fetch failed')
    error.cause = { code: 'ECONNRESET' }
    throw error
  }
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch: broken, sleep: async ms => { sleeps.push(ms) } }), error => {
    assert.match(error.message, /Could not reach Stripe at https:\/\/stripe\.example\.test \(ECONNRESET\)/)
    assert.match(error.message, /refund was not confirmed; press Refund again to retry safely/)
    assert.match(error.message, /same Idempotency-Key is reused/)
    assert.equal(error.message.includes(KEY), false)
    return true
  })
  assert.equal(calls, 5)
  assert.deepEqual(sleeps, [200, 400, 800, 1600])
  assert.equal(new Set(keys).size, 1)
  assert.equal(keys[0], 'refund-desk-full-ch_015')
})

test('refund: HTTP 429 waits Retry-After and repeats the identical idempotent POST', async () => {
  const calls = []
  const sleeps = []
  let saved = null
  const fetch = async (url, init) => {
    calls.push({ target: new URL(url), init })
    if (!saved) return jsonResponse(429, { error: { type: 'rate_limit_error', message: 'Too many requests' } }, { 'retry-after': '1' })
    return jsonResponse(200, saved)
  }
  const original = async (url, init) => {
    if (!saved) { saved = { id: 're_throttled', object: 'refund', amount: 4500, charge: 'ch_015', status: 'succeeded' }; return jsonResponse(429, {}, { 'retry-after': '1' }) }
    return jsonResponse(200, saved)
  }
  // First reply is the 429 from `fetch`; the second creates the refund and returns it.
  const fetchThenCreate = async (url, init) => {
    const reply = await fetch(url, init)
    if (reply.status === 429) { saved = { id: 're_throttled', object: 'refund', amount: 4500, charge: 'ch_015', status: 'succeeded' }; return reply }
    return reply
  }
  void original
  const result = await plugin.run({ action: 'Refund', chargeId: 'ch_015' }, config(), { fetch: fetchThenCreate, sleep: async ms => { sleeps.push(ms) } })
  assert.deepEqual(sleeps, [1000])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key'])
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(result.refundId, 're_throttled')
})

test('refund: a charge Stripe says was already refunded is reported as refunded, without a second refund', async () => {
  let calls = 0
  const fetch = async () => {
    calls += 1
    return jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge ch_old has already been refunded.' } })
  }
  const result = await plugin.run({ action: 'Refund', chargeId: 'ch_old' }, config(), { fetch, sleep: async () => {} })
  assert.equal(result.refundedId, 'ch_old')
  assert.equal(result.alreadyRefunded, true)
  assert.match(result.summary, /^Refunded ch_old in full\./)
  assert.match(result.summary, /already refunded/)
  assert.equal(calls, 1)
})

test('refund: refusals keep the charge unmarked and explain why; the key is never echoed', async () => {
  const secret = 'sk_test_refund_secret_never_echo'
  const cfg = { apiKey: secret, baseUrl: BASE }
  let calls = 0
  const unauthorized = async (url, init) => { calls += 1; assert.equal(basicOf(init), `${secret}:`); return jsonResponse(401, { error: { message: `Invalid API Key provided: ${secret}` } }) }
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, cfg, { fetch: unauthorized, sleep: async () => {} }), error => {
    assert.equal(error.message, 'Stripe refused the API key (HTTP 401). Check the `apiKey` setting under Plugins, then reopen Refund Desk.')
    assert.equal(error.message.includes(secret), false)
    return true
  })
  assert.equal(calls, 1)
  const forbidden = async () => jsonResponse(403, { error: { type: 'invalid_request_error', message: 'Restricted key lacks refunds write' } })
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, cfg, { fetch: forbidden }), /refused permission to create this refund \(HTTP 403\).*can read charges and create refunds/)
  const insufficient = async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge ch_1 has already been refunded.' } })
  // A real refusal is not mistaken for success.
  const refused = async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'parameter_invalid_empty', message: 'You must provide a charge.' } })
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, cfg, { fetch: refused }), error => {
    assert.match(error.message, /Stripe refused the refund for ch_1 \(HTTP 400\): parameter_invalid_empty: You must provide a charge\./)
    assert.match(error.message, /was not marked as refunded; try again/)
    assert.equal(error.message.includes(secret), false)
    return true
  })
  void insufficient
  const failedBody = async () => jsonResponse(200, { id: 're_failed', object: 'refund', status: 'failed', charge: 'ch_1' })
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, cfg, { fetch: failedBody }), /did not complete the refund for ch_1 \(refund status: failed\)/)
  const conflict = async () => jsonResponse(409, { error: { type: 'idempotency_error', code: 'idempotency_key_in_use', message: 'Keys for idempotent requests can only be used with the same parameters.' } })
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1' }, cfg, { fetch: conflict }), /idempotency conflict while refunding ch_1 \(HTTP 409\)/)
})

test('refund: a 2xx with an unreadable or minimal body still confirms; the key and charge are validated locally', async () => {
  const bare = async () => new Response('', { status: 200 })
  const result = await plugin.run({ action: 'Refund', chargeId: 'ch_1' }, config(), { fetch: bare })
  assert.deepEqual(result, { summary: 'Refunded ch_1 in full.', refundedId: 'ch_1', refundId: '', alreadyRefunded: false })
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { id: 're_2', object: 'refund', status: 'pending' }) }
  await assert.rejects(plugin.run({ action: 'Refund' }, config(), { fetch }), /No charge was chosen for a refund/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1\nX-Evil: 1' }, config(), { fetch }), /control characters/)
  assert.equal(calls, 0)
  const pending = await plugin.run({ action: 'Refund', chargeId: 'ch_1' }, config(), { fetch })
  assert.equal(pending.refundId, 're_2')
})

test('actions: listing is the default; Refund accepts a chargeId alone or with the action; unknown actions are refused', async () => {
  const fetch = async (url, init) => {
    if (init.method === 'POST') return jsonResponse(200, { id: 're_1', object: 'refund', status: 'succeeded' })
    return jsonResponse(200, { data: [charge(1)], has_more: false })
  }
  const listed = await plugin.run({}, config(), { fetch })
  assert.equal(listed.summary, '1 charge')
  const withAction = await plugin.run({ chargeId: 'ch_001', action: 'refund' }, config(), { fetch })
  assert.equal(withAction.refundedId, 'ch_001')
  const idOnly = await plugin.run({ chargeId: 'ch_001' }, config(), { fetch })
  assert.equal(idOnly.refundedId, 'ch_001')
  const idAlias = await plugin.run({ action: 'Refund', id: 'ch_001' }, config(), { fetch })
  assert.equal(idAlias.refundedId, 'ch_001')
  await assert.rejects(plugin.run({ action: 'Explode' }, config(), { fetch }), /is not one of Refund, nor listing the charges/)
})

test('the plugin registers refund_desk_run and its route when dsh has a web server', () => {
  const tools = []
  const routes = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(tool => tool.name), ['refund_desk_run'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
  assert.match(tools[0].description, /every page of charges/i)
  assert.match(tools[0].description, /Refund/)
  assert.match(tools[0].description, /idempotent/)
})

test('the tool returns a refusal as readable text rather than an unreadable failed call', async () => {
  const tools = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  }
  plugin.apply(ctx, { apiKey: '', baseUrl: BASE })
  const value = await tools[0].execute({})
  const message = 'No Stripe API key is set. Add your secret key to the `apiKey` setting under Plugins, then reopen Refund Desk.'
  assert.deepEqual(value, { summary: message, rows: [] })
  assert.deepEqual(tools[0].output.render({}, value), [{ type: 'text', text: message }])
})

test('the route gives the screen the same listing and refund answers as the tool, and a reason when it fails', async () => {
  const fetch = async (url, init) => {
    if (init.method === 'POST') return jsonResponse(200, { id: 're_route', object: 'refund', status: 'succeeded', amount: 4500, charge: 'ch_015' })
    return jsonResponse(200, { object: 'list', data: [charges23[0], charges23[15]], has_more: false })
  }
  const deps = { fetch, sleep: async () => {} }
  const call = async (method, body, cfg = config(), handlerDeps = deps) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
    const res = { headers: {}, setHeader(key, value) { this.headers[key] = value }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, cfg, handlerDeps)
    return res
  }
  const listed = await call('POST', JSON.stringify({ action: 'list' }))
  assert.equal(listed.statusCode, 200)
  assert.equal(listed.body.summary, '2 charges')
  assert.equal(listed.body.rows.length, 2)
  assert.equal(listed.body.rows[0].Status, 'Refunded')
  assert.equal(listed.body.rows[1].Amount, '$45.00')
  const refunded = await call('POST', JSON.stringify({ action: 'Refund', chargeId: 'ch_015' }))
  assert.equal(refunded.statusCode, 200)
  assert.equal(refunded.body.refundedId, 'ch_015')
  assert.equal(refunded.body.refundId, 're_route')
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.match(bad.body.error, /not readable as JSON/)
  const noKey = await call('POST', '{}', { apiKey: '', baseUrl: BASE }, { fetch: async () => { throw new Error('must not be called') } })
  assert.equal(noKey.statusCode, 400)
  assert.match(noKey.body.error, /No Stripe API key is set/)
  const wrongMethod = await call('GET')
  assert.equal(wrongMethod.statusCode, 405)
})

test('agent text leads with the count and carries the id needed to refund; a refund answer is its confirmation', () => {
  const listed = {
    summary: '1 charge',
    rows: [{ id: 'ch_007', Description: 'Annual plan', 'Customer ID': 'cus_abc', Amount: '$45.00', Status: 'Not refunded', refunded: false }],
  }
  const text = plugin.agentText(listed)
  assert.match(text, /^1 charge\n/)
  assert.match(text, /ch_007: Annual plan/)
  assert.match(text, /Customer ID: cus_abc/)
  assert.match(text, /\$45\.00/)
  assert.match(text, /Not refunded/)
  assert.equal(plugin.agentText({ summary: 'Refunded ch_007 in full.', refundedId: 'ch_007', refundId: 're_1', alreadyRefunded: false }), 'Refunded ch_007 in full.')
})
