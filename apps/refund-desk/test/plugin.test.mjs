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

/** A charge the local mock account lists for a refund preview or confirmation check. */
const knownCharge = (id, more = {}) => ({
  id,
  object: 'charge',
  amount: 4500,
  amount_refunded: 0,
  currency: 'usd',
  customer: 'cus_test',
  description: 'Test charge',
  refunded: false,
  status: 'succeeded',
  ...more,
})

/** The exact input a user-confirmed refund passes: action, charge id and the preview's code. */
async function confirmedInput(chargeId, cfg = config()) {
  const { fetch } = withAccount([knownCharge(chargeId)])
  const { confirmation } = await plugin.previewRefund(chargeId, cfg, { fetch })
  return { action: 'Refund', chargeId, confirmation }
}

const approve = async () => true
const questions = { ask: async ({ questions }) => ({ answers: [{ id: questions[0].id, selected: ['Confirm refund'] }] }) }

/**
 * A local mock account: GET /v1/charges answers the listing (and any refund preview or
 * confirmation read) with `charges`, while every other request goes to `post`. Only POSTs are
 * collected in `postCalls`, so each existing outcome test keeps counting write attempts.
 */
const withAccount = (charges, post) => {
  const listCalls = []
  const postCalls = []
  const fetch = async (url, init = {}) => {
    const target = new URL(url)
    if ((init.method ?? 'GET') === 'GET' && target.pathname.endsWith('/v1/charges')) {
      listCalls.push({ target, init })
      return jsonResponse(200, { object: 'list', url: '/v1/charges', has_more: false, data: charges })
    }
    postCalls.push({ target, init })
    return post(url, init, { listCalls, postCalls })
  }
  return { fetch, listCalls, postCalls }
}

/** Call the app's route handler directly with local chunks; no server or network is involved. */
async function routeCall(chunks = [], options = {}) {
  const { method = 'POST', cfg = config(), deps = {}, headers = {} } = options
  const list = Array.isArray(chunks) ? chunks : [chunks]
  const req = Object.assign(Readable.from(list), { method, headers })
  const res = {
    statusCode: undefined,
    headers: {},
    setHeader(key, value) { this.headers[key] = value },
    end(text) { this.raw = text; this.body = JSON.parse(text) },
  }
  await plugin.handle(req, res, cfg, deps)
  return res
}

const confirmedClick = { 'x-refund-decision': 'confirm', 'sec-fetch-site': 'same-origin' }

async function routePreview(chargeId, deps) {
  const response = await routeCall(JSON.stringify({ action: 'preview', chargeId }), { deps })
  assert.equal(response.statusCode, 200)
  return response.body.confirmation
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

test('amounts: integer minor units are formatted in the currency Stripe sent, not always USD', () => {
  assert.equal(plugin.formatAmount(4500), '$45.00')
  assert.equal(plugin.formatAmount(5), '$0.05')
  assert.equal(plugin.formatAmount(1), '$0.01')
  assert.equal(plugin.formatAmount(0), '$0.00')
  assert.equal(plugin.formatAmount(100), '$1.00')
  assert.equal(plugin.formatAmount(1099), '$10.99')
  assert.equal(plugin.formatAmount(123456), '$1,234.56')
  assert.equal(plugin.formatAmount(999999999), '$9,999,999.99')
  assert.equal(plugin.formatAmount(4500, 'usd'), '$45.00')
  assert.equal(plugin.formatAmount(4500, 'USD'), '$45.00')
  assert.equal(plugin.formatAmount(4500, 'eur'), '€45.00', 'euros do not become dollars')
  assert.equal(plugin.formatAmount(4500, 'gbp'), '£45.00')
  assert.equal(plugin.formatAmount(123456, 'eur'), '€1,234.56')
  assert.equal(plugin.formatAmount(4500, 'jpy'), '¥4,500', 'JPY has no minor unit, so 4500 is 4500 yen')
  assert.equal(plugin.formatAmount(4500, 'krw'), '₩4,500')
  assert.equal(plugin.formatAmount(4500, 'kwd'), 'KWD\u00a04.500', 'three-decimal currencies keep three digits')
  assert.equal(plugin.formatAmount(5, 'jpy'), '¥5')
  assert.equal(plugin.normalizeCurrency(' EUR '), 'eur')
  // Stripe's minor unit wins over whatever a locale table happens to report. Some ICU data says
  // these have no minor unit; Stripe charges them in hundredths, so 4500 is 45.00, never 4500.
  assert.equal(plugin.formatAmount(4500, 'cop'), 'COP\u00a045.00')
  assert.equal(plugin.formatAmount(4500, 'huf'), 'HUF\u00a045.00')
  assert.equal(plugin.formatAmount(4500, 'idr'), 'IDR\u00a045.00')
  assert.equal(plugin.formatAmount(4500, 'twd'), 'NT$45.00')
  assert.equal(plugin.formatAmount(4500, 'vnd'), '₫4,500')
  // ISK and UGX are refused rather than guessed: neither normalizeCurrency nor formatAmount may
  // pick a minor unit for them, whatever Intl would format.
  for (const refused of ['isk', 'ISK', ' Isk ', 'ugx', 'UGX', ' UgX ']) {
    assert.throws(() => plugin.normalizeCurrency(refused), /not supported for amounts.*minor unit/i, refused)
    assert.throws(() => plugin.formatAmount(4500, refused), /not supported for amounts.*minor unit/i, refused)
  }
  for (const bad of [45.5, '4500', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => plugin.formatAmount(bad), /whole|integer number of cents/)
  }
  for (const badCurrency of [undefined, null, '', 'us', 'dollars', 'zzz', 840]) {
    if (badCurrency === undefined) continue
    assert.throws(() => plugin.formatAmount(100, badCurrency), /three-letter|supported ISO currency|currency must be/i)
  }
})

test('rows: description, customer id and amount in the charge currency; refunded in full means Refunded', () => {
  const plain = plugin.chargeToRow(charge(7, { amount: 4500, description: 'Annual plan', customer: 'cus_abc' }))
  assert.deepEqual(plain, { id: 'ch_007', Description: 'Annual plan', 'Customer ID': 'cus_abc', Amount: '$45.00', Status: 'Not refunded', refunded: false, currency: 'usd' })
  const euros = plugin.chargeToRow(charge(20, { amount: 4500, currency: 'eur' }))
  assert.equal(euros.Amount, '€45.00')
  assert.equal(euros.currency, 'eur')
  const pounds = plugin.chargeToRow(charge(21, { amount: 1099, currency: 'GBP' }))
  assert.equal(pounds.Amount, '£10.99')
  assert.equal(pounds.currency, 'gbp')
  const yen = plugin.chargeToRow(charge(22, { amount: 4500, currency: 'jpy' }))
  assert.equal(yen.Amount, '¥4,500')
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
  assert.throws(() => plugin.chargeToRow({ id: 'ch_x', amount: 10 }), /missing currency/)
  assert.throws(() => plugin.chargeToRow({ id: 'ch_x', amount: 10, currency: '' }), /missing currency/)
  assert.throws(() => plugin.chargeToRow({ id: 'ch_x', amount: 10, currency: 'dollars' }), /currency is not a supported three-letter code/)
  assert.throws(() => plugin.chargeToRow({ id: 'ch_x', amount: 10, currency: 'zzz' }), /currency is not a supported three-letter code/)
  for (const refused of ['isk', 'ugx']) {
    assert.throws(() => plugin.chargeToRow(charge(30, { currency: refused })), /not supported for amounts.*minor unit/i, refused)
  }
  // A malformed refunded amount is refused, not read as zero.
  for (const badRefunded of [-1, 1.5, '100', Number.NaN, 5000]) {
    assert.throws(() => plugin.chargeToRow(charge(31, { amount_refunded: badRefunded })), /amount_refunded/, String(badRefunded))
  }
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
  assert.deepEqual(result.rows[15], { id: charges23[15].id, Description: 'Annual plan', 'Customer ID': 'cus_annual', Amount: '$45.00', Status: 'Not refunded', refunded: false, currency: 'usd' })
  assert.equal(result.rows[0].Status, 'Refunded')
  assert.equal(result.rows[0].refunded, true)
  assert.deepEqual(result.rows[22], { id: charges23[22].id, Description: 'Last page sticker', 'Customer ID': 'cus_last', Amount: '$0.05', Status: 'Not refunded', refunded: false, currency: 'usd' })
})

test('listing: a mixed-currency account shows each charge in its own currency on the rows and in agent text', async () => {
  const mixed = [
    charge(1, { amount: 4500, currency: 'eur', description: 'Berlin order' }),
    charge(2, { amount: 4500, currency: 'jpy', description: 'Tokyo order' }),
    charge(3, { amount: 1250, currency: 'gbp', description: 'London order' }),
    charge(4, { amount: 999, currency: 'usd', description: 'New York order' }),
  ]
  const result = await plugin.run({}, config(), { fetch: pager(mixed, 10).fetch })
  assert.equal(result.summary, '4 charges')
  assert.deepEqual(result.rows.map(row => [row.id, row.currency, row.Amount]), [
    ['ch_001', 'eur', '€45.00'],
    ['ch_002', 'jpy', '¥4,500'],
    ['ch_003', 'gbp', '£12.50'],
    ['ch_004', 'usd', '$9.99'],
  ])
  const text = plugin.agentText(result)
  assert.match(text, /^4 charges\n/)
  assert.match(text, /ch_001: Berlin order .* — €45\.00 — Not refunded/)
  assert.match(text, /ch_002: Tokyo order .* — ¥4,500 — Not refunded/)
  assert.match(text, /ch_003: London order .* — £12\.50 — Not refunded/)
  assert.doesNotMatch(text, /\$45\.00/, 'a euro amount must not be shown as dollars')
})

test('listing: one malformed currency refuses the whole listing rather than showing a guessed currency', async () => {
  const broken = [charge(1, { currency: 'eur' }), charge(2, { currency: '' })]
  await assert.rejects(plugin.run({}, config(), { fetch: pager(broken, 10).fetch }), /unexpected shape \(missing currency\)/)
  const unknown = [charge(1, { currency: 'zzz' })]
  await assert.rejects(plugin.run({}, config(), { fetch: pager(unknown, 10).fetch }), /currency is not a supported three-letter code/)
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
  const { fetch, listCalls, postCalls } = withAccount([knownCharge('ch_later')], async () =>
    jsonResponse(200, { id: 're_123', object: 'refund', amount: 4500, charge: 'ch_later', currency: 'usd', status: 'succeeded' }))
  const result = await plugin.run(await confirmedInput('ch_later'), config(), { approve, fetch, sleep: async () => {} })
  assert.deepEqual(result, { summary: 'Refunded ch_later in full.', refundedId: 'ch_later', refundId: 're_123', alreadyRefunded: false })
  assert.equal(listCalls.length, 1, 'the charge is read again before the confirmed write')
  assert.equal(listCalls[0].init.method, 'GET')
  assert.equal(listCalls[0].init.body, undefined)
  assert.equal(postCalls.length, 1, 'exactly one write request is sent')
  const { target, init } = postCalls[0]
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
  const saved = new Map()
  let refunds = 0
  const { fetch, listCalls, postCalls } = withAccount([knownCharge('ch_015')], async (url, init) => {
    const key = init.headers['Idempotency-Key']
    if (saved.has(key)) return jsonResponse(200, saved.get(key))
    const body = new URLSearchParams(init.body)
    assert.equal(body.get('charge'), 'ch_015')
    assert.equal(body.has('amount'), false)
    const payload = { id: 're_once', object: 'refund', amount: 4500, charge: 'ch_015', currency: 'usd', status: 'succeeded' }
    saved.set(key, payload)
    refunds += 1
    return jsonResponse(200, payload)
  })
  const first = await plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch })
  const second = await plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch })
  assert.equal(refunds, 1)
  assert.equal(listCalls.length, 2)
  assert.equal(postCalls.length, 2)
  assert.equal(postCalls[0].init.headers['Idempotency-Key'], postCalls[1].init.headers['Idempotency-Key'])
  assert.equal(postCalls[0].init.body, postCalls[1].init.body)
  assert.equal(first.refundId, 're_once')
  assert.equal(second.refundId, 're_once')
  assert.match(first.summary, /^Refunded ch_015 in full\./)
  assert.match(second.summary, /^Refunded ch_015 in full\./)
})

test('refund: simultaneous presses for one charge share one in-flight request', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let stored = null
  const { fetch, listCalls, postCalls } = withAccount([knownCharge('ch_015')], async () => {
    if (stored) return jsonResponse(200, stored)
    await gate
    stored = { id: 're_shared', object: 'refund', amount: 4500, charge: 'ch_015', status: 'succeeded' }
    return jsonResponse(200, stored)
  })
  const first = plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch })
  const second = plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch })
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(postCalls.length, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.refundId, 're_shared')
  assert.equal(b.refundId, 're_shared')
  assert.equal(listCalls.length, 2, 'each confirmed request checks the charge as it stands now')
  assert.equal(postCalls.length, 1)
  assert.equal(a.refundedId, 'ch_015')
  assert.equal(b.refundedId, 'ch_015')
})

test('refund: a dropped connection after Stripe applied the refund is retried with the same Idempotency-Key and refunds once', async () => {
  const sleeps = []
  let refunds = 0
  let saved = null
  const { fetch, listCalls, postCalls: calls } = withAccount([knownCharge('ch_015')], async () => {
    if (!saved) {
      saved = { id: 're_dropped', object: 'refund', amount: 4500, charge: 'ch_015', currency: 'usd', status: 'succeeded' }
      refunds += 1
      const error = new TypeError('fetch failed')
      error.cause = { code: 'ECONNRESET' }
      throw error
    }
    return jsonResponse(200, saved)
  })
  const result = await plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(listCalls.length, 1)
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

test('refund: if every retry is lost the outcome is reported as unknown, separate from pending, and pressing Refund again is safe', async () => {
  const sleeps = []
  const keys = []
  const { fetch: broken, listCalls, postCalls } = withAccount([knownCharge('ch_015')], async (url, init) => {
    keys.push(init.headers['Idempotency-Key'])
    const error = new TypeError('fetch failed')
    error.cause = { code: 'ECONNRESET' }
    throw error
  })
  await assert.rejects(plugin.run(await confirmedInput('ch_015'), config(), { approve, fetch: broken, sleep: async ms => { sleeps.push(ms) } }), error => {
    assert.match(error.message, /Could not reach Stripe at https:\/\/stripe\.example\.test \(ECONNRESET\)/)
    assert.match(error.message, /refund outcome for ch_015 is unknown/)
    assert.match(error.message, /refund was not confirmed; press Refund again to retry safely/)
    assert.match(error.message, /same Idempotency-Key is reused/)
    assert.equal(error.outcome, 'unknown')
    assert.doesNotMatch(error.message, /pending/i)
    assert.doesNotMatch(error.message, /^Refunded/)
    assert.equal(error.message.includes(KEY), false)
    return true
  })
  assert.equal(listCalls.length, 1)
  assert.equal(postCalls.length, 5)
  assert.deepEqual(sleeps, [200, 400, 800, 1600])
  assert.equal(new Set(keys).size, 1)
  assert.equal(keys[0], 'refund-desk-full-ch_015')
})

test('refund: HTTP 429 waits Retry-After and repeats the identical idempotent POST', async () => {
  const sleeps = []
  let saved = null
  const { fetch, listCalls, postCalls: calls } = withAccount([knownCharge('ch_015')], async () => {
    if (!saved) return jsonResponse(429, { error: { type: 'rate_limit_error', message: 'Too many requests' } }, { 'retry-after': '1' })
    return jsonResponse(200, saved)
  })
  // First reply is a 429 and creates nothing; the second creates the refund and returns it.
  const result = await plugin.run(await confirmedInput('ch_015'), config(), { approve,
    fetch,
    sleep: async ms => {
      sleeps.push(ms)
      if (sleeps.length === 1) saved = { id: 're_throttled', object: 'refund', amount: 4500, charge: 'ch_015', status: 'succeeded' }
    },
  })
  assert.equal(listCalls.length, 1)
  assert.deepEqual(sleeps, [1000])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key'])
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(result.refundId, 're_throttled')
})

test('refund: a charge Stripe says was already refunded is reported as refunded, without a second refund', async () => {
  const { fetch, postCalls } = withAccount([knownCharge('ch_old')], async () => {
    return jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge ch_old has already been refunded.' } })
  })
  const result = await plugin.run(await confirmedInput('ch_old'), config(), { approve, fetch, sleep: async () => {} })
  assert.equal(result.refundedId, 'ch_old')
  assert.equal(result.alreadyRefunded, true)
  assert.match(result.summary, /^Refunded ch_old in full\./)
  assert.match(result.summary, /already refunded/)
  assert.equal(postCalls.length, 1)
})

test('refund: refusals keep the charge unmarked and explain why; the key is never echoed', async () => {
  const secret = 'sk_test_refund_secret_never_echo'
  const cfg = { apiKey: secret, baseUrl: BASE }
  const account = post => withAccount([knownCharge('ch_1')], post)
  const unauthorized = account(async (url, init) => { assert.equal(basicOf(init), `${secret}:`); return jsonResponse(401, { error: { message: `Invalid API Key provided: ${secret}` } }) })
  await assert.rejects(plugin.run(await confirmedInput('ch_1', cfg), cfg, { approve, fetch: unauthorized.fetch, sleep: async () => {} }), error => {
    assert.equal(error.message, 'Stripe refused the API key (HTTP 401). Check the `apiKey` setting under Plugins, then reopen Refund Desk.')
    assert.equal(error.message.includes(secret), false)
    return true
  })
  assert.equal(unauthorized.postCalls.length, 1)
  const forbidden = account(async () => jsonResponse(403, { error: { type: 'invalid_request_error', message: 'Restricted key lacks refunds write' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1', cfg), cfg, { approve, fetch: forbidden.fetch }), /refused permission to create this refund \(HTTP 403\).*can read charges and create refunds/)
  // A real refusal is not mistaken for success.
  const refused = account(async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'parameter_invalid_empty', message: 'You must provide a charge.' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1', cfg), cfg, { approve, fetch: refused.fetch }), error => {
    assert.match(error.message, /Stripe refused the refund for ch_1 \(HTTP 400\): parameter_invalid_empty: You must provide a charge\./)
    assert.match(error.message, /was not marked as refunded; try again/)
    assert.equal(error.message.includes(secret), false)
    return true
  })
  const failedBody = account(async () => jsonResponse(200, { id: 're_failed', object: 'refund', status: 'failed', charge: 'ch_1' }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1', cfg), cfg, { approve, fetch: failedBody.fetch }), error => {
    assert.match(error.message, /did not complete the refund for ch_1 \(refund status: failed\)/)
    assert.equal(error.outcome, 'failed')
    return true
  })
  const conflict = account(async () => jsonResponse(409, { error: { type: 'idempotency_error', code: 'idempotency_key_in_use', message: 'Keys for idempotent requests can only be used with the same parameters.' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1', cfg), cfg, { approve, fetch: conflict.fetch }), /idempotency conflict while refunding ch_1 \(HTTP 409\)/)
  assert.equal(forbidden.postCalls.length, 1)
  assert.equal(refused.postCalls.length, 1)
  assert.equal(failedBody.postCalls.length, 1)
  assert.equal(conflict.postCalls.length, 1)
})

test('refund: the charge id is validated locally before any request is made', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { id: 're_2', object: 'refund', status: 'succeeded', charge: 'ch_1' }) }
  await assert.rejects(plugin.run({ action: 'Refund' }, config(), { fetch }), /No charge was chosen for a refund/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: '' }, config(), { fetch }), /No charge was chosen for a refund/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: '   ' }, config(), { fetch }), /No charge was chosen for a refund/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1\nX-Evil: 1' }, config(), { fetch }), /control characters/)
  await assert.rejects(plugin.run({ action: 'Refund', chargeId: 'ch_1 X-Evil' }, config(), { fetch }), /whitespace/)
  for (const wrongType of [42, true, ['ch_1'], { id: 'ch_1' }, null]) {
    await assert.rejects(plugin.run({ action: 'Refund', chargeId: wrongType }, config(), { fetch }), /No charge was chosen|must be a single charge id string/)
  }
  assert.equal(calls, 0)
})

test('refund: only a succeeded refund object, with its own id and the requested charge, confirms; every other reply is unknown', async () => {
  const good = { id: 're_good', object: 'refund', amount: 4500, charge: 'ch_1', currency: 'usd', status: 'succeeded' }
  const okFetch = withAccount([knownCharge('ch_1')], async () => jsonResponse(200, good))
  const confirmed = await plugin.run({ action: 'refund', ...await confirmedInput('ch_1') }, config(), { approve, fetch: okFetch.fetch })
  assert.deepEqual(confirmed, { summary: 'Refunded ch_1 in full.', refundedId: 'ch_1', refundId: 're_good', alreadyRefunded: false })

  const badReplies = [
    [{ id: 're_1', object: 'charge', charge: 'ch_1', status: 'succeeded' }, /not a refund object/],
    [{ id: 're_1', charge: 'ch_1', status: 'succeeded' }, /not a refund object/],
    [{ object: 'refund', charge: 'ch_1', status: 'succeeded' }, /refund id was missing or unreadable/],
    [{ id: '', object: 'refund', charge: 'ch_1', status: 'succeeded' }, /refund id was missing or unreadable/],
    [{ id: '   ', object: 'refund', charge: 'ch_1', status: 'succeeded' }, /refund id was missing or unreadable/],
    [{ id: 42, object: 'refund', charge: 'ch_1', status: 'succeeded' }, /refund id was missing or unreadable/],
    [{ id: 're_1', object: 'refund', charge: 'ch_other', status: 'succeeded' }, /does not name the requested charge/],
    [{ id: 're_1', object: 'refund', status: 'succeeded' }, /does not name the requested charge/],
    [{ id: 're_1', object: 'refund', charge: { id: 'ch_1' }, status: 'succeeded' }, /does not name the requested charge/],
    [{ id: 're_1', object: 'refund', charge: 'ch_1' }, /refund status was missing or unreadable/],
    [{ id: 're_1', object: 'refund', charge: 'ch_1', status: '' }, /refund status was missing or unreadable/],
    [{ id: 're_1', object: 'refund', charge: 'ch_1', status: 'processing' }, /unrecognized refund status "processing"/],
    [{ id: 're_1', object: 'refund', charge: 'ch_1', status: 1 }, /refund status was missing or unreadable/],
  ]
  for (const [payload, pattern] of badReplies) {
    const { fetch, postCalls } = withAccount([knownCharge('ch_1')], async () => jsonResponse(200, payload))
    await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch }), error => {
      assert.equal(error.outcome, 'unknown', `outcome for ${JSON.stringify(payload)}`)
      assert.match(error.message, pattern)
      assert.match(error.message, /The refund outcome is unknown/)
      assert.match(error.message, /was not marked as refunded/)
      assert.doesNotMatch(error.message, /^Refunded/)
      assert.doesNotMatch(error.message, /pending/i)
      return true
    })
    assert.equal(postCalls.length, 1)
  }
  // A reply that echoes the key where a refund id belongs is refused without echoing it back.
  const leaky = withAccount([knownCharge('ch_1')], async () => jsonResponse(200, { id: `re_${KEY}`, object: 'refund', charge: 'ch_1', status: 'requires_action' }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: leaky.fetch }), error => {
    assert.equal(error.outcome, 'unknown')
    assert.equal(error.message.includes(KEY), false)
    return true
  })
})

test('refund: pending and requires_action outcomes are reported as pending, separately from confirmed and unknown', async () => {
  for (const status of ['pending', 'requires_action']) {
    const { fetch, postCalls } = withAccount([knownCharge('ch_1')], async () => jsonResponse(200, { id: 're_wait', object: 'refund', amount: 4500, charge: 'ch_1', currency: 'usd', status }))
    await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch }), error => {
      assert.equal(error instanceof plugin.RefundOutcomeError, true)
      assert.equal(error.outcome, 'pending')
      assert.equal(error.chargeId, 'ch_1')
      assert.equal(error.refundId, 're_wait')
      assert.equal(error.status, status)
      assert.match(error.message, new RegExp(`^Refund for ch_1 is pending at Stripe \\(refund status: ${status}, refund id: re_wait\\)`))
      assert.match(error.message, /has not succeeded, so the charge was not marked as refunded/)
      assert.doesNotMatch(error.message, /^Refunded/)
      assert.doesNotMatch(error.message, /outcome is unknown/)
      assert.doesNotMatch(error.message, /in full\./)
      return true
    })
    assert.equal(postCalls.length, 1)
  }
})

test('refund: failed, canceled and cancelled statuses are known failures, not pending or unknown', async () => {
  for (const status of ['failed', 'canceled', 'cancelled']) {
    const { fetch, postCalls } = withAccount([knownCharge('ch_1')], async () => jsonResponse(200, { id: 're_no', object: 'refund', charge: 'ch_1', status }))
    await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch }), error => {
      assert.equal(error.outcome, 'failed')
      assert.equal(error.status, status)
      assert.match(error.message, new RegExp(`^Stripe did not complete the refund for ch_1 \\(refund status: ${status}\\)`))
      assert.doesNotMatch(error.message, /pending|unknown/i)
      return true
    })
    assert.equal(postCalls.length, 1)
  }
})

test('refund: an empty, unreadable or non-object 2xx reply is unknown and never a confirmation', async () => {
  const replies = [
    [async () => new Response('', { status: 200 }), /reply was empty/],
    [async () => new Response('   \n', { status: 200 }), /reply was empty/],
    [async () => new Response('<html>gateway</html>', { status: 200 }), /not valid JSON/],
    [async () => jsonResponse(200, null), /not a refund object/],
    [async () => jsonResponse(200, []), /not a refund object/],
    [async () => jsonResponse(200, 'refund'), /not a refund object/],
    [async () => ({ ok: true, status: 200, text: async () => { throw new Error('connection lost while reading') } }), /reply body could not be read/],
  ]
  for (const [fetch, pattern] of replies) {
    const { fetch: accountFetch, postCalls } = withAccount([knownCharge('ch_1')], fetch)
    await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: accountFetch }), error => {
      assert.equal(error.outcome, 'unknown')
      assert.match(error.message, pattern)
      assert.match(error.message, /refund outcome is unknown/)
      assert.doesNotMatch(error.message, /^Refunded/)
      assert.doesNotMatch(error.message, /pending/i)
      return true
    })
    assert.equal(postCalls.length, 1)
  }
})

test('refund: exhausted 429 retries and 5xx replies are reported as unknown; a 4xx refusal stays a known refusal', async () => {
  const sleeps = []
  const throttled = withAccount([knownCharge('ch_1')], async () => jsonResponse(429, { error: { type: 'rate_limit_error', message: 'Too many requests' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: throttled.fetch, sleep: async ms => { sleeps.push(ms) } }), error => {
    assert.equal(error.outcome, 'unknown')
    assert.match(error.message, /still rate-limiting requests \(HTTP 429\) after 8 retries/)
    assert.match(error.message, /refund outcome for ch_1 is unknown: the refund was not confirmed; press Refund again to retry safely/)
    assert.match(error.message, /same Idempotency-Key is reused/)
    assert.doesNotMatch(error.message, /^Refunded/)
    return true
  })
  assert.equal(throttled.postCalls.length, 9)
  assert.deepEqual(sleeps, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000])

  const unavailable = withAccount([knownCharge('ch_1')], async () => jsonResponse(503, { error: { type: 'api_error', code: 'api_error', message: 'The server had an error while processing your request.' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: unavailable.fetch }), error => {
    assert.equal(error.outcome, 'unknown')
    assert.match(error.message, /while refunding ch_1 \(HTTP 503\): api_error: The server had an error/)
    assert.match(error.message, /refund outcome is unknown/)
    assert.match(error.message, /was not marked as refunded/)
    assert.equal(unavailable.postCalls.length, 1, 'a 5xx is not retried as a dropped connection or throttling')
    return true
  })

  const declined = withAccount([knownCharge('ch_1')], async () => jsonResponse(402, { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: declined.fetch }), error => {
    assert.equal(error.outcome, undefined)
    assert.match(error.message, /Stripe refused the refund for ch_1 \(HTTP 402\): card_declined: Your card was declined/)
    assert.doesNotMatch(error.message, /unknown|pending/i)
    assert.equal(declined.postCalls.length, 1)
    return true
  })
})

test('refund: an already-refunded error that names a different charge does not mark this charge refunded', async () => {
  const different = withAccount([knownCharge('ch_1')], async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'Charge ch_other has already been refunded.' } }))
  await assert.rejects(plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: different.fetch }), error => {
    assert.match(error.message, /Stripe refused the refund for ch_1 \(HTTP 400\): charge_already_refunded: Charge ch_other has already been refunded\./)
    assert.equal(error.outcome, undefined)
    assert.equal(error.refundedId, undefined)
    return true
  })
  assert.equal(different.postCalls.length, 1)
  const generic = withAccount([knownCharge('ch_1')], async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'This charge has already been refunded.' } }))
  const result = await plugin.run(await confirmedInput('ch_1'), config(), { approve, fetch: generic.fetch })
  assert.equal(result.refundedId, 'ch_1')
  assert.equal(result.alreadyRefunded, true)
  assert.equal(result.refundId, '')
  assert.equal(generic.postCalls.length, 1)
})

test('actions: listing is the default only when no charge is named; refund works only with an explicit refund action', async () => {
  let gets = 0
  const posts = []
  const fetch = async (url, init) => {
    if (init.method === 'POST') {
      posts.push({ target: new URL(url), init })
      const charged = new URLSearchParams(init.body).get('charge')
      return jsonResponse(200, { id: 're_1', object: 'refund', charge: charged, status: 'succeeded' })
    }
    gets += 1
    return jsonResponse(200, { data: [charge(1)], has_more: false })
  }
  const listed = await plugin.run({}, config(), { fetch })
  assert.equal(listed.summary, '1 charge')
  const explicitList = await plugin.run({ action: '  LiSt  ' }, config(), { fetch })
  assert.equal(explicitList.summary, '1 charge')
  const blankAction = await plugin.run({ action: '   ' }, config(), { fetch })
  assert.equal(blankAction.summary, '1 charge')
  assert.equal(posts.length, 0)
  const withAction = await plugin.run({ chargeId: 'ch_001', action: '  ReFuNd  ', confirmation: (await plugin.previewRefund('ch_001', config(), { fetch })).confirmation }, config(), { fetch, approve })
  assert.equal(withAction.refundedId, 'ch_001')
  assert.equal(withAction.refundId, 're_1')
  assert.deepEqual(posts.map(post => post.init.body), ['charge=ch_001'])
  await assert.rejects(plugin.run({ action: 'Explode' }, config(), { fetch }), /is not one of Refund, nor listing the charges/)
  await assert.rejects(plugin.run({ action: 42 }, config(), { fetch }), /is not one of Refund, nor listing the charges/)
  assert.equal(gets, 5, 'three listings, a preview and one confirmation check of the charge as it stands now')
  assert.equal(posts.length, 1)
})

test('actions: ambiguous or unsupported input is refused before any request is sent', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { data: [charge(1)], has_more: false }) }
  const refused = [
    [{ chargeId: 'ch_001' }, /without an explicit action.*ambiguous/s],
    [{ id: 'ch_001' }, /Unexpected input field: "id"/],
    [{ chargeId: 'ch_001', id: 'ch_001' }, /Unexpected input field: "id"/],
    [{ action: 'refund', id: 'ch_001' }, /Unexpected input field: "id"/],
    [{ action: 'refund', chargeId: 'ch_001', id: 'ch_002' }, /Unexpected input field: "id"/],
    [{ action: 'list', chargeId: 'ch_001' }, /Ambiguous input: action "list" cannot be combined with a chargeId/],
    [{ action: 'list', chargeId: 123 }, /Ambiguous input: action "list" cannot be combined with a chargeId/],
    [{ action: 'refund', chargeId: 'ch_001', amount: 100 }, /Unexpected input field: "amount"/],
    [{ action: 'refund', chargeId: 'ch_001', amount: '4500' }, /Unexpected input field: "amount"/],
    [{ action: 'refund', chargeId: 'ch_001', currency: 'eur' }, /Unexpected input field: "currency"/],
    [{ action: 'refund', chargeId: 'ch_001', reason: 'duplicate' }, /Unexpected input field: "reason"/],
    [{ action: 'refund', chargeId: 'ch_001', charge: 'ch_002' }, /Unexpected input field: "charge"/],
    [{ action: 'refund', chargeId: 'ch_001', partial: true }, /Unexpected input field: "partial"/],
    [{ action: 'refund', charge: 'ch_001' }, /Unexpected input field: "charge"/],
    [{ refund: true, chargeId: 'ch_001' }, /Unexpected input field: "refund"/],
    [{ action: 'refund', chargeId: 'ch_001', confirmation: 'refund-desk:confirm:ch_001:usd:USD:1001', amount: 100 }, /Unexpected input field: "amount"/],
    [{ action: 'preview', chargeId: 'ch_001', confirmation: 'unissued-code' }, /preview.*confirmation|confirmation.*preview/is],
    [{ action: 'list', confirmation: 'unissued-code' }, /Ambiguous input: action "list" cannot be combined with a confirmation/],
    [{ confirmation: 'unissued-code' }, /without an explicit action.*ambiguous/s],
    [{ action: 'preview' }, /No charge was chosen for a refund preview/],
    [{ action: 'preview', chargeId: '' }, /No charge was chosen for a refund preview/],
    [{ action: 'preview', chargeId: 'ch_001\nX-Evil: 1' }, /control characters/],
  ]
  for (const [input, pattern] of refused) {
    await assert.rejects(plugin.run(input, config(), { fetch }), pattern, `expected refusal for ${JSON.stringify(input)}`)
  }
  for (const input of [null, [], 'refund', 42, true]) {
    await assert.rejects(plugin.run(input, config(), { fetch }), /expects an input object/)
  }
  assert.equal(calls, 0, 'no request of any kind may be sent for ambiguous input')
  // A refund action without a confirmation never reaches the network either.
  for (const confirmation of [undefined, '', '   ', null, false, 42, ['refund-desk:confirm:ch_001:usd:USD:1001']]) {
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_001', ...(confirmation === undefined ? {} : { confirmation }) }, config(), { fetch }), /has not been confirmed|exact confirmation code|No refund was sent/)
  }
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_001' }, config(), { fetch }), /has not been confirmed/)
  assert.equal(calls, 0, 'an unconfirmed refund sends no request of any kind')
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
  assert.match(tools[0].description, /must pass both action "refund".*and its chargeId explicitly/i)
  assert.match(tools[0].description, /charge's own currency/i)
  assert.match(tools[0].description, /pending and unknown outcomes are reported separately/i)
  assert.match(tools[0].description, /preview/i)
  assert.match(tools[0].description, /confirm/i)
  assert.match(tools[0].description, /user/i)
  assert.match(tools[0].description, /confirmation/i)
  assert.equal(tools[0].parameters.properties.confirmation.type, 'string')
  assert.match(tools[0].parameters.properties.action.description, /preview/)
  assert.match(tools[0].parameters.properties.confirmation.description, /exact confirmation code/i)
  assert.deepEqual(Object.keys(tools[0].output.schema.properties).includes('outcome'), true)
  for (const field of ['confirmation', 'remainingAmount', 'currency', 'remaining', 'remainingMinorUnits', 'requiresConfirmation']) {
    assert.equal(Object.keys(tools[0].output.schema.properties).includes(field), true, `output schema names ${field}`)
  }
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
    return jsonResponse(200, { object: 'list', data: [charges23[0], charges23[15], knownCharge('ch_015')], has_more: false })
  }
  const deps = { fetch, sleep: async () => {} }
  const call = async (method, body, cfg = config(), handlerDeps = deps) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: confirmedClick })
    const res = { headers: {}, setHeader(key, value) { this.headers[key] = value }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, cfg, handlerDeps)
    return res
  }
  const listed = await call('POST', JSON.stringify({ action: 'list' }))
  assert.equal(listed.statusCode, 200)
  assert.equal(listed.body.summary, '3 charges')
  assert.equal(listed.body.rows.length, 3)
  assert.equal(listed.body.rows[0].Status, 'Refunded')
  assert.equal(listed.body.rows[1].Amount, '$45.00')
  assert.equal(listed.body.rows[2].id, 'ch_015')
  assert.equal(listed.body.rows[2].Status, 'Not refunded')
  const preview = await call('POST', JSON.stringify({ action: 'preview', chargeId: 'ch_015' }))
  const refunded = await call('POST', JSON.stringify({ action: 'Refund', chargeId: 'ch_015', confirmation: preview.body.confirmation }))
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

test('route: a JSON body split inside multi-byte UTF-8 characters is decoded once and the exact charge id is refunded', async () => {
  const chargeId = 'ch_é€😀'
  const confirmation = await routePreview(chargeId, { fetch: withAccount([knownCharge(chargeId)]).fetch })
  const body = JSON.stringify({ action: 'refund', chargeId, confirmation })
  const bytes = Buffer.from(body, 'utf8')
  assert.equal(bytes.includes(Buffer.from([0xc3, 0xa9])), true, 'the body holds a two-byte character')
  assert.equal(bytes.includes(Buffer.from([0xe2, 0x82, 0xac])), true, 'the body holds a three-byte character')
  assert.equal(bytes.includes(Buffer.from([0xf0, 0x9f, 0x98, 0x80])), true, 'the body holds a four-byte character')
  // One byte per chunk: every multi-byte character is split across chunk boundaries.
  const oneByteChunks = Array.from(bytes, byte => Buffer.from([byte]))
  const seen = []
  const fetch = async (url, init) => {
    if (init.method === 'GET') return jsonResponse(200, { object: 'list', data: [knownCharge(chargeId)], has_more: false })
    const charged = new URLSearchParams(init.body).get('charge')
    seen.push({ url: new URL(url).href, charged })
    return jsonResponse(200, { id: 're_utf8', object: 'refund', charge: charged, status: 'succeeded' })
  }
  const res = await routeCall(oneByteChunks, { headers: confirmedClick, deps: { fetch, sleep: async () => {} } })
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.refundedId, chargeId)
  assert.equal(res.body.refundId, 're_utf8')
  assert.equal(res.body.summary, `Refunded ${chargeId} in full.`)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].charged, chargeId, 'the charge id reached the refund request intact, with no U+FFFD replacements')
  assert.equal(seen[0].charged.includes('\ufffd'), false)
  assert.equal(seen[0].url, `${BASE}/v1/refunds`)
  assert.equal(res.raw.includes('\\ufffd'), false)

  // Every possible single split point gives the same result as one unsplit body.
  for (let at = 1; at < bytes.length; at += 1) {
    const calls = []
    const splitFetch = async (url, init) => {
      if (init.method === 'GET') return jsonResponse(200, { object: 'list', data: [knownCharge(chargeId)], has_more: false })
      const charged = new URLSearchParams(init.body).get('charge')
      calls.push(charged)
      return jsonResponse(200, { id: 're_split', object: 'refund', charge: charged, status: 'succeeded' })
    }
    const code = await routePreview(chargeId, { fetch: splitFetch })
    const request = Buffer.from(body.replace(confirmation, code))
    const split = await routeCall([request.subarray(0, at), request.subarray(at)], { headers: confirmedClick, deps: { fetch: splitFetch, sleep: async () => {} } })
    assert.equal(split.statusCode, 200, `split at byte ${at}`)
    assert.equal(split.body.refundedId, chargeId, `split at byte ${at}`)
    assert.deepEqual(calls, [chargeId], `split at byte ${at}`)
  }
})

test('route: the body limit is counted in UTF-8 bytes, not JavaScript string length; exactly the limit is accepted', async () => {
  assert.equal(plugin.MAX_REQUEST_BYTES, 2_000_000)
  const listFetch = async () => jsonResponse(200, { object: 'list', data: [], has_more: false })
  const base = JSON.stringify({ action: 'list' })
  const atLimit = base + ' '.repeat(plugin.MAX_REQUEST_BYTES - Buffer.byteLength(base))
  assert.equal(Buffer.byteLength(atLimit, 'utf8'), plugin.MAX_REQUEST_BYTES)
  const atLimitBytes = Buffer.from(atLimit, 'utf8')
  const accepted = await routeCall([atLimitBytes.subarray(0, 1_000_001), atLimitBytes.subarray(1_000_001)], { deps: { fetch: listFetch, sleep: async () => {} } })
  assert.equal(accepted.statusCode, 200)
  assert.deepEqual(accepted.body, { summary: '0 charges', rows: [] })

  let overCalls = 0
  const over = await routeCall(atLimit + ' ', { deps: { fetch: async () => { overCalls += 1; return listFetch() }, sleep: async () => {} } })
  assert.equal(over.statusCode, 413)
  assert.deepEqual(over.body, { error: 'the request is too large' })
  assert.equal(overCalls, 0)

  // "é" is one UTF-16 code unit but two UTF-8 bytes. This body's string length is under two
  // million, while its byte length is over it, so only a byte-counting limit refuses it.
  const multibyte = Buffer.from(`{"action":"list","padding":"${'é'.repeat(1_000_000)}"}`, 'utf8')
  assert.equal(multibyte.length > plugin.MAX_REQUEST_BYTES, true)
  assert.equal(multibyte.toString('utf8').length < plugin.MAX_REQUEST_BYTES, true)
  let multibyteCalls = 0
  const splitInsideCharacter = Math.floor(multibyte.length / 2) | 1
  const tooLarge = await routeCall([multibyte.subarray(0, splitInsideCharacter), multibyte.subarray(splitInsideCharacter)], {
    deps: { fetch: async () => { multibyteCalls += 1; return listFetch() }, sleep: async () => {} },
  })
  assert.equal(tooLarge.statusCode, 413)
  assert.deepEqual(tooLarge.body, { error: 'the request is too large' })
  assert.equal(multibyteCalls, 0)
})

test('route: invalid UTF-8 and non-object JSON bodies are refused without calling Stripe', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { object: 'list', data: [], has_more: false }) }
  const deps = { fetch, sleep: async () => {} }
  const badUtf8 = await routeCall([Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])], { deps })
  assert.equal(badUtf8.statusCode, 400)
  assert.match(badUtf8.body.error, /not readable as UTF-8 JSON/)
  for (const body of ['null', '[]', '["list"]', '"refund"', '42', 'true']) {
    const res = await routeCall(body, { deps })
    assert.equal(res.statusCode, 400, `body ${body}`)
    assert.match(res.body.error, /must be a JSON object/, `body ${body}`)
  }
  assert.equal(calls, 0)
  const empty = await routeCall('', { deps })
  assert.equal(empty.statusCode, 200)
  assert.equal(empty.body.summary, '0 charges')
  assert.equal(calls, 1)
})

test('route: ambiguous input and pending, failed or unknown refunds answer with their own outcome and never as Refunded', async () => {
  const seen = []
  const accountIds = ['ch_pending', 'ch_failed', 'ch_wrong', 'ch_ok', 'ch_empty']
  const fetch = async (url, init) => {
    if (init.method === 'GET') return jsonResponse(200, { object: 'list', data: accountIds.map(id => knownCharge(id)), has_more: false })
    const charged = new URLSearchParams(init.body).get('charge')
    seen.push(charged)
    if (charged === 'ch_pending') return jsonResponse(200, { id: 're_p', object: 'refund', amount: 4500, charge: 'ch_pending', currency: 'eur', status: 'pending' })
    if (charged === 'ch_failed') return jsonResponse(200, { id: 're_f', object: 'refund', charge: 'ch_failed', status: 'failed' })
    if (charged === 'ch_wrong') return jsonResponse(200, { id: 're_w', object: 'refund', charge: 'ch_other', status: 'succeeded' })
    if (charged === 'ch_ok') return jsonResponse(200, { id: 're_ok', object: 'refund', charge: 'ch_ok', status: 'succeeded' })
    return new Response('', { status: 200 })
  }
  const deps = { fetch, sleep: async () => {} }
  const confirmed = async chargeId => JSON.stringify({ action: 'refund', chargeId, confirmation: await routePreview(chargeId, deps) })

  const pending = await routeCall(await confirmed('ch_pending'), { headers: confirmedClick, deps })
  assert.equal(pending.statusCode, 400)
  assert.equal(pending.body.outcome, 'pending')
  assert.equal(pending.body.refundedId, undefined)
  assert.match(pending.body.error, /^Refund for ch_pending is pending at Stripe \(refund status: pending, refund id: re_p\)/)
  assert.doesNotMatch(pending.body.error, /^Refunded|in full\./)
  assert.equal(pending.raw.includes('refundedId'), false)

  const failed = await routeCall(await confirmed('ch_failed'), { headers: confirmedClick, deps })
  assert.equal(failed.statusCode, 400)
  assert.equal(failed.body.outcome, 'failed')
  assert.equal(failed.body.refundedId, undefined)
  assert.match(failed.body.error, /did not complete the refund for ch_failed \(refund status: failed\)/)

  const wrongCharge = await routeCall(await confirmed('ch_wrong'), { headers: confirmedClick, deps })
  assert.equal(wrongCharge.statusCode, 400)
  assert.equal(wrongCharge.body.outcome, 'unknown')
  assert.equal(wrongCharge.body.refundedId, undefined)
  assert.match(wrongCharge.body.error, /does not name the requested charge/)
  assert.match(wrongCharge.body.error, /refund outcome is unknown/)

  const emptyReply = await routeCall(await confirmed('ch_empty'), { headers: confirmedClick, deps })
  assert.equal(emptyReply.statusCode, 400)
  assert.equal(emptyReply.body.outcome, 'unknown')
  assert.equal(emptyReply.body.refundedId, undefined)
  assert.match(emptyReply.body.error, /reply was empty/)
  assert.match(emptyReply.body.error, /refund outcome is unknown/)
  assert.notEqual(emptyReply.body.outcome, pending.body.outcome)

  const beforeAmbiguous = seen.length
  const bare = await routeCall(JSON.stringify({ chargeId: 'ch_ok' }), { deps })
  assert.equal(bare.statusCode, 400)
  assert.equal(bare.body.outcome, undefined)
  assert.match(bare.body.error, /without an explicit action/)
  assert.equal(bare.body.refundedId, undefined)
  const listWithCharge = await routeCall(JSON.stringify({ action: 'list', chargeId: 'ch_ok' }), { deps })
  assert.equal(listWithCharge.statusCode, 400)
  assert.match(listWithCharge.body.error, /Ambiguous input: action "list" cannot be combined with a chargeId/)
  const partial = await routeCall(JSON.stringify({ action: 'refund', chargeId: 'ch_ok', amount: 100 }), { deps })
  assert.equal(partial.statusCode, 400)
  assert.match(partial.body.error, /Unexpected input field: "amount"/)
  const alias = await routeCall(JSON.stringify({ action: 'refund', id: 'ch_ok' }), { deps })
  assert.equal(alias.statusCode, 400)
  assert.match(alias.body.error, /Unexpected input field: "id"/)
  const unconfirmed = await routeCall(JSON.stringify({ action: 'refund', chargeId: 'ch_ok' }), { deps })
  assert.equal(unconfirmed.statusCode, 400)
  assert.match(unconfirmed.body.error, /has not been confirmed/)
  assert.equal(unconfirmed.body.refundedId, undefined)
  const forged = await routeCall(JSON.stringify({ action: 'refund', chargeId: 'ch_ok', confirmation: 'refund-desk:confirm:ch_ok:usd:USD:1' }), { deps })
  assert.equal(forged.statusCode, 400)
  assert.match(forged.body.error, /confirmation does not match charge ch_ok as it stands now/)
  assert.equal(forged.body.refundedId, undefined)
  assert.equal(seen.length, beforeAmbiguous, 'none of the ambiguous or unsupported requests reached Stripe')

  const ok = await routeCall(await confirmed('ch_ok'), { headers: confirmedClick, deps })
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, { summary: 'Refunded ch_ok in full.', refundedId: 'ch_ok', refundId: 're_ok', alreadyRefunded: false })
  assert.deepEqual(seen, ['ch_pending', 'ch_failed', 'ch_wrong', 'ch_empty', 'ch_ok'])
})

test('the tool reports pending and unknown refund outcomes separately in readable text, never as a refund confirmation', async () => {
  const tools = []
  const ctx = {
    get: name => name === 'userQuestions' ? questions : undefined,
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  }
  plugin.apply(ctx, config())
  const originalFetch = globalThis.fetch
  let reply = 'pending'
  const listReads = []
  const writeReads = []
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') {
      listReads.push(new URL(url).href)
      return jsonResponse(200, { object: 'list', url: '/v1/charges', has_more: false, data: [knownCharge('ch_9')] })
    }
    writeReads.push(new URL(url).href)
    if (reply === 'pending') return jsonResponse(200, { id: 're_wait', object: 'refund', charge: 'ch_9', status: 'pending' })
    if (reply === 'failed') return jsonResponse(200, { id: 're_no', object: 'refund', charge: 'ch_9', status: 'failed' })
    if (reply === 'succeeded') return jsonResponse(200, { id: 're_yes', object: 'refund', charge: 'ch_9', status: 'succeeded' })
    return new Response('', { status: 200 })
  }
  const refund = async () => {
    const { confirmation } = await tools[0].execute({ action: 'preview', chargeId: 'ch_9' })
    return tools[0].execute({ action: 'refund', chargeId: 'ch_9', confirmation })
  }
  try {
    const pending = await refund()
    assert.equal(pending.outcome, 'pending')
    assert.equal(pending.refundedId, undefined)
    assert.equal(pending.refundId, undefined)
    assert.deepEqual(pending.rows, [])
    assert.match(pending.summary, /^Refund for ch_9 is pending at Stripe/)
    assert.doesNotMatch(pending.summary, /^Refunded|in full\./)
    const pendingText = tools[0].output.render({}, pending)
    assert.deepEqual(pendingText, [{ type: 'text', text: pending.summary }])
    assert.match(pendingText[0].text, /pending/)
    assert.doesNotMatch(pendingText[0].text, /^Refunded/)

    reply = 'empty'
    const unknown = await refund()
    assert.equal(unknown.outcome, 'unknown')
    assert.equal(unknown.refundedId, undefined)
    assert.deepEqual(unknown.rows, [])
    assert.match(unknown.summary, /refund outcome is unknown/)
    assert.match(unknown.summary, /reply was empty/)
    assert.doesNotMatch(unknown.summary, /^Refunded/)
    assert.notEqual(unknown.outcome, pending.outcome)
    assert.equal(tools[0].output.render({}, unknown)[0].text, unknown.summary)

    reply = 'failed'
    const failed = await refund()
    assert.equal(failed.outcome, 'failed')
    assert.equal(failed.refundedId, undefined)
    assert.match(failed.summary, /did not complete the refund for ch_9/)
    assert.doesNotMatch(failed.summary, /pending|unknown/i)

    reply = 'succeeded'
    const ok = await refund()
    assert.deepEqual(ok, { summary: 'Refunded ch_9 in full.', refundedId: 'ch_9', refundId: 're_yes', alreadyRefunded: false })
    assert.deepEqual(tools[0].output.render({}, ok), [{ type: 'text', text: 'Refunded ch_9 in full.' }])
    assert.equal(writeReads.length, 4, 'one write attempt for each confirmed outcome test')
    assert.equal(listReads.length, 8, 'each attempt previews and rechecks the charge')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('the tool refuses ambiguous input in readable text without making any request', async () => {
  const tools = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  }
  plugin.apply(ctx, config())
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return jsonResponse(200, { object: 'list', data: [], has_more: false }) }
  try {
    const bare = await tools[0].execute({ chargeId: 'ch_9' })
    assert.deepEqual(bare.rows, [])
    assert.equal(bare.refundedId, undefined)
    assert.equal(bare.outcome, undefined)
    assert.match(bare.summary, /without an explicit action/)
    assert.deepEqual(tools[0].output.render({}, bare), [{ type: 'text', text: bare.summary }])
    const conflict = await tools[0].execute({ action: 'list', chargeId: 'ch_9' })
    assert.match(conflict.summary, /cannot be combined with a chargeId/)
    const partial = await tools[0].execute({ action: 'refund', chargeId: 'ch_9', amount: 100 })
    assert.match(partial.summary, /Unexpected input field: "amount"/)
    const alias = await tools[0].execute({ action: 'refund', id: 'ch_9' })
    assert.match(alias.summary, /Unexpected input field: "id"/)
    const unknownAction = await tools[0].execute({ action: 'cancel', chargeId: 'ch_9' })
    assert.match(unknownAction.summary, /is not one of Refund, nor listing the charges/)
    const unconfirmed = await tools[0].execute({ action: 'refund', chargeId: 'ch_9' })
    assert.deepEqual(unconfirmed.rows, [])
    assert.equal(unconfirmed.refundedId, undefined)
    assert.match(unconfirmed.summary, /has not been confirmed/)
    assert.match(unconfirmed.summary, /No refund has been sent/)
    assert.deepEqual(tools[0].output.render({}, unconfirmed), [{ type: 'text', text: unconfirmed.summary }])
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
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
  const preview = plugin.agentText({ summary: 'Refund preview for charge ch_007: $45.00 USD ... No refund has been sent.', chargeId: 'ch_007', currency: 'usd', remaining: 4500, remainingAmount: '$45.00', confirmation: 'refund-desk:confirm:ch_007:usd:USD:4500', requiresConfirmation: true })
  assert.equal(preview, 'Refund preview for charge ch_007: $45.00 USD ... No refund has been sent.')
  assert.match(preview, /No refund has been sent/)
})

test('a route preview alone or a cross-origin request cannot approve a refund', async () => {
  const deps = withAccount([knownCharge('ch_1')])
  for (const headers of [{}, { ...confirmedClick, 'sec-fetch-site': 'cross-site' }]) {
    const confirmation = await routePreview('ch_1', deps)
    const body = JSON.stringify({ action: 'refund', chargeId: 'ch_1', confirmation })
    const result = await routeCall(body, { deps, headers })
    assert.equal(result.statusCode, 400)
    assert.match(result.body.error, /has not been confirmed/)
    assert.equal((await routeCall(body, { deps, headers: confirmedClick })).statusCode, 400)
  }
  assert.equal(deps.postCalls.length, 0)
})
