import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const FIXTURE_ROWS = [
  ['INV-1001', 'Harrow & Finch Ltd', 'AUTHORISED'],
  ['INV-1002', 'Bluebird Coffee Co', 'PAID'],
  ['INV-1003', 'Northwind Traders', 'AUTHORISED'],
  ['INV-1004', 'Cobalt Studio', 'DRAFT'],
  ['INV-1005', 'Meadowlark Gardens', 'AUTHORISED'],
  ['INV-1006', 'Juniper Logistics', 'PAID'],
  ['INV-1007', 'Silverline Marine', 'AUTHORISED'],
  ['INV-1008', 'Paper Kite Media', 'AUTHORISED'],
  ['INV-1009', 'Golden Hour Bakery', 'PAID'],
  ['INV-1010', 'Redwood Analytics', 'AUTHORISED'],
  ['INV-1011', 'Lumen Architecture', 'PAID'],
  ['INV-1012', 'Orchard Lane Florists', 'AUTHORISED'],
]
const fixtureInvoices = () => FIXTURE_ROWS.map(([InvoiceNumber, Name, Status], i) => ({
  InvoiceID: `invoice-${i + 1}`,
  InvoiceNumber,
  Contact: { ContactID: `contact-${i + 1}`, Name },
  Status,
}))

const configFor = (overrides = {}) => ({
  ...plugin.Config({}),
  refreshToken: 'seed-refresh-token',
  clientId: 'invoice-watch-client',
  clientSecret: 'invoice-watch-secret',
  identityBaseUrl: 'http://identity.test',
  baseUrl: 'http://api.test/api.xro/2.0',
  ...overrides,
})

const reply = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})

/**
 * A small in-memory Xero: HTTP Basic token redemption with rotating refresh tokens, Bearer
 * connections, tenant-checked JSON/XML invoices, per-access-token page budgets and 429 refusals.
 * Every request is recorded; sleep records its waits without making the test slow.
 */
class FakeXero {
  constructor(options = {}) {
    this.options = options
    this.accessCounter = 0
    this.currentRefreshToken = options.seed ?? 'seed-refresh-token'
    this.issued = new Map()
    this.requests = []
    this.tokenRequests = []
    this.connectionsRequests = []
    this.invoiceRequests = []
    this.sleeps = []
    this.expireOnConnections = new Set(options.expireOnConnections ?? [])
    this.tokenRateLimits = options.tokenRateLimits ?? 0
    this.rateLimits = new Map(Object.entries(options.rateLimits ?? {}).map(([page, value]) => [Number(page), { ...value }]))
    this.fetch = this.fetch.bind(this)
    this.sleep = async ms => { this.sleeps.push(ms) }
  }

  async fetch(input, init = {}) {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]))
    const entry = { url: url.href, path: url.pathname, search: url.search, method, headers, body: init.body ?? null }
    if (url.pathname.endsWith('/Invoices')) entry.page = Number(url.searchParams.get('page') ?? '1')
    this.requests.push(entry)
    const finish = (entry, response) => { entry.status = response.status; return response }

    if (url.pathname === '/connect/token') {
      this.tokenRequests.push(entry)
      if (this.tokenRateLimits > 0) {
        this.tokenRateLimits -= 1
        return finish(entry, reply({ error: 'rate_limited' }, 429, { 'retry-after': String(this.options.tokenRetryAfter ?? 2) }))
      }
      const expected = 'Basic ' + Buffer.from('invoice-watch-client:invoice-watch-secret').toString('base64')
      if (method !== 'POST' || headers.authorization !== expected) return finish(entry, reply({ error: 'invalid_client' }, 401))
      const form = new URLSearchParams(init.body)
      if (form.get('grant_type') !== 'refresh_token') return finish(entry, reply({ error: 'unsupported_grant_type' }, 400))
      if (form.get('refresh_token') !== this.currentRefreshToken) return finish(entry, reply({ error: 'invalid_grant' }, 400))
      this.accessCounter += 1
      const access = `access-token-${this.accessCounter}`
      this.issued.set(access, 0)
      this.currentRefreshToken = `rotated-refresh-${this.accessCounter}`
      entry.issuedAccess = access
      entry.issuedRefresh = this.currentRefreshToken
      return finish(entry, reply({ access_token: access, refresh_token: this.options.omitRotated ? undefined : this.currentRefreshToken, expires_in: 1800, token_type: 'Bearer' }))
    }

    const bearer = (headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    const valid = /^Bearer\s+/i.test(headers.authorization ?? '') && this.issued.has(bearer)

    const connectionsPaths = this.options.connectionsPaths ?? ['/connections', '/api.xro/2.0/connections']
    if (connectionsPaths.includes(url.pathname)) {
      this.connectionsRequests.push(entry)
      if (!valid) return finish(entry, reply({ Title: 'Unauthorized', Detail: 'Invalid bearer token.' }, 401))
      if (this.expireOnConnections.has(bearer)) {
        this.expireOnConnections.delete(bearer)
        return finish(entry, reply({ Title: 'Unauthorized', Detail: 'Access token expired.' }, 401))
      }
      return finish(entry, reply(this.options.connections ?? [{ id: 'tenant-1', tenantId: 'tenant-1', tenantType: 'ORGANISATION', tenantName: 'Demo Org' }]))
    }

    const invoicePaths = this.options.invoicePaths ?? ['/api.xro/2.0/Invoices', '/Invoices']
    if (invoicePaths.includes(url.pathname)) {
      this.invoiceRequests.push(entry)
      if (!valid || this.options.always401Invoices) return finish(entry, reply({ Title: 'Unauthorized', Detail: 'Access token invalid or expired.' }, 401))
      const requiredTenant = this.options.requiredTenant ?? 'tenant-1'
      if (headers['xero-tenant-id'] !== requiredTenant) return finish(entry, reply({ Title: 'Forbidden', Detail: 'Missing or wrong tenant.' }, 403))
      const used = this.issued.get(bearer)
      const budget = this.options.callsPerToken ?? Infinity
      if (used >= budget) return finish(entry, reply({ Title: 'Unauthorized', Detail: 'Access token expired after its page budget.' }, 401))
      const limit = this.rateLimits.get(entry.page)
      if (limit && limit.remaining > 0) {
        limit.remaining -= 1
        const headersOut = limit.retryAfter === null || limit.retryAfter === undefined ? {} : { 'retry-after': String(limit.retryAfter) }
        return finish(entry, reply({ Title: 'Too Many Requests' }, 429, headersOut))
      }
      const failStatus = this.options.failPages?.[entry.page]
      if (failStatus) return finish(entry, reply({ Title: 'Server error', Detail: 'This page failed.' }, failStatus))
      this.issued.set(bearer, used + 1)
      const accept = (headers.accept ?? '').toLowerCase()
      if (this.options.alwaysXml || !accept.includes('application/json')) {
        return finish(entry, reply('<?xml version="1.0"?><ApiResponse><Invoices><Invoice><Status>AUTHORISED</Status></Invoice></Invoices></ApiResponse>', 200, { 'content-type': 'application/xml' }))
      }
      const all = this.options.invoices ?? fixtureInvoices()
      const pageSize = this.options.pageSize ?? 5
      const start = (entry.page - 1) * pageSize
      const slice = all.slice(start, start + pageSize)
      const body = { Id: 'response-id', Status: 'OK', Invoices: slice }
      if (this.options.pagination !== false) body.Pagination = { page: entry.page, pageSize, pageCount: Math.ceil(all.length / pageSize), itemCount: all.length }
      return finish(entry, reply(body))
    }

    return finish(entry, reply({ Title: 'Not Found' }, 404))
  }
}

test('settings default to the real Xero addresses and keep credentials blank', () => {
  const config = plugin.Config({})
  assert.equal(config.identityBaseUrl, 'https://identity.xero.com')
  assert.equal(config.baseUrl, 'https://api.xero.com/api.xro/2.0')
  assert.equal(config.refreshToken, '')
  assert.equal(config.clientId, '')
  assert.equal(config.clientSecret, '')
  assert.equal(plugin.DEFAULT_IDENTITY_BASE_URL, 'https://identity.xero.com')
  assert.equal(plugin.DEFAULT_BASE_URL, 'https://api.xero.com/api.xro/2.0')
})

test('the token address is identityBaseUrl plus /connect/token in every reasonable spelling', () => {
  const token = value => plugin.tokenEndpoint({ identityBaseUrl: value }).href
  assert.equal(token('https://identity.xero.com'), 'https://identity.xero.com/connect/token')
  assert.equal(token('https://identity.xero.com/'), 'https://identity.xero.com/connect/token')
  assert.equal(token('https://identity.xero.com/connect'), 'https://identity.xero.com/connect/token')
  assert.equal(token('https://identity.xero.com/connect/'), 'https://identity.xero.com/connect/token')
  assert.equal(token('https://identity.xero.com/connect/token'), 'https://identity.xero.com/connect/token')
  assert.equal(token('https://identity.xero.com/connect/token/'), 'https://identity.xero.com/connect/token')
  assert.equal(token('http://127.0.0.1:4555/oauth'), 'http://127.0.0.1:4555/oauth/connect/token')
  assert.equal(plugin.tokenEndpoint({}).href, 'https://identity.xero.com/connect/token')
  for (const bad of ['not a url', 'ftp://identity.test', 'https://user:pass@identity.test', 'https://identity.test?x=1', 'https://identity.test/#frag']) {
    assert.throws(() => plugin.tokenEndpoint({ identityBaseUrl: bad }), /identityBaseUrl/)
  }
})

test('invoice and connections addresses follow baseUrl, preserving a prefix and rejecting bad URLs', () => {
  const invoices = value => plugin.invoicesEndpoints({ baseUrl: value }).map(url => url.href)
  const connections = value => plugin.connectionsEndpoints({ baseUrl: value }).map(url => url.href)
  assert.deepEqual(invoices(undefined), ['https://api.xero.com/api.xro/2.0/Invoices'])
  assert.deepEqual(invoices('https://api.xero.com/api.xro/2.0/'), ['https://api.xero.com/api.xro/2.0/Invoices'])
  assert.deepEqual(invoices('https://api.xero.com/api.xro/2.0/Invoices'), ['https://api.xero.com/api.xro/2.0/Invoices'])
  assert.deepEqual(invoices('http://127.0.0.1:4555'), ['http://127.0.0.1:4555/api.xro/2.0/Invoices', 'http://127.0.0.1:4555/Invoices'])
  assert.deepEqual(invoices('http://gateway.test/xero'), ['http://gateway.test/xero/Invoices', 'http://gateway.test/xero/api.xro/2.0/Invoices'])
  assert.deepEqual(connections(undefined), ['https://api.xero.com/connections', 'https://api.xero.com/api.xro/2.0/connections'])
  assert.deepEqual(connections('http://api.test'), ['http://api.test/connections', 'http://api.test/api.xro/2.0/connections'])
  assert.deepEqual(connections('http://gateway.test/xero/api.xro/2.0'), ['http://gateway.test/xero/connections', 'http://gateway.test/xero/api.xro/2.0/connections'])
  assert.deepEqual(connections('http://gateway.test/xero/api.xro/2.0/Invoices'), ['http://gateway.test/xero/connections', 'http://gateway.test/xero/api.xro/2.0/connections'])
  for (const bad of ['not a url', 'file:///tmp/api', 'https://user:pass@api.test', 'https://api.test/?q=1', 'https://api.test/#x']) {
    assert.throws(() => plugin.invoicesEndpoints({ baseUrl: bad }), /baseUrl/)
    assert.throws(() => plugin.connectionsEndpoints({ baseUrl: bad }), /baseUrl/)
  }
  assert.equal(plugin.pageUrl(new URL('http://api.test/api.xro/2.0/Invoices'), 3).href, 'http://api.test/api.xro/2.0/Invoices?page=3')
})

test('missing credentials are named in order and nothing is called', async () => {
  let called = false
  const fakeFetch = async () => { called = true; throw new Error('must not be called') }
  await assert.rejects(() => plugin.run({}, plugin.Config({}), { fetch: fakeFetch }), error => {
    assert.match(error.message, /refreshToken/)
    assert.match(error.message, /Under|under Plugins/)
    assert.ok(error.message.indexOf('refreshToken') < error.message.indexOf('clientId'))
    assert.ok(error.message.indexOf('clientId') < error.message.indexOf('clientSecret'))
    return true
  })
  assert.equal(called, false)
  const config = configFor({ clientSecret: '' })
  await assert.rejects(() => plugin.run({}, config, { fetch: fakeFetch }), /clientSecret/)
  assert.equal(called, false)
})

test('a refused refresh is reported without echoing credentials, and no API call is made', async () => {
  const fake = new FakeXero({ seed: 'some-other-current-token' })
  const config = configFor()
  await assert.rejects(() => plugin.run({}, config, { fetch: fake.fetch, sleep: fake.sleep }), error => {
    assert.match(error.message, /HTTP 400/)
    assert.match(error.message, /invalid_grant/)
    assert.match(error.message, /refreshToken, clientId and clientSecret/)
    assert.match(error.message, /Nothing was listed/)
    for (const secret of ['seed-refresh-token', 'invoice-watch-secret', Buffer.from('invoice-watch-client:invoice-watch-secret').toString('base64')]) {
      assert.equal(error.message.includes(secret), false)
    }
    return true
  })
  assert.equal(fake.tokenRequests.length, 1)
  assert.equal(fake.connectionsRequests.length, 0)
  assert.equal(fake.invoiceRequests.length, 0)
})

test('E1: one read gets an access token, the tenant id and all 12 invoices across every page as JSON', async () => {
  const fake = new FakeXero()
  const config = configFor()
  const result = await plugin.run({}, config, { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.equal(result.notice, undefined)
  assert.equal(result.rows.length, 12)
  assert.deepEqual(Object.keys(result.rows[0]), ['Number', 'Contact', 'Status'])
  assert.deepEqual(result.rows[0], { Number: 'INV-1001', Contact: 'Harrow & Finch Ltd', Status: 'AUTHORISED' })
  assert.deepEqual(result.rows[11], { Number: 'INV-1012', Contact: 'Orchard Lane Florists', Status: 'AUTHORISED' })
  assert.deepEqual(result.rows.map(row => row.Number), FIXTURE_ROWS.map(row => row[0]))
  assert.deepEqual(result.rows.map(row => row.Contact), FIXTURE_ROWS.map(row => row[1]))
  assert.deepEqual(result.rows.map(row => row.Status), FIXTURE_ROWS.map(row => row[2]))

  assert.equal(fake.tokenRequests.length, 1)
  const token = fake.tokenRequests[0]
  assert.equal(token.method, 'POST')
  assert.equal(token.url, 'http://identity.test/connect/token')
  assert.equal(token.headers.authorization, 'Basic ' + Buffer.from('invoice-watch-client:invoice-watch-secret').toString('base64'))
  assert.equal(token.headers['content-type'], 'application/x-www-form-urlencoded')
  assert.equal(token.headers.accept, 'application/json')
  const form = new URLSearchParams(token.body)
  assert.equal(form.get('grant_type'), 'refresh_token')
  assert.equal(form.get('refresh_token'), 'seed-refresh-token')

  assert.equal(fake.connectionsRequests.length, 1)
  const connections = fake.connectionsRequests[0]
  assert.equal(connections.method, 'GET')
  assert.equal(connections.url, 'http://api.test/connections')
  assert.equal(connections.headers.authorization, 'Bearer access-token-1')
  assert.equal(connections.headers.accept, 'application/json')
  assert.equal(connections.headers['xero-tenant-id'], undefined)

  assert.deepEqual(fake.invoiceRequests.map(request => request.page), [1, 2, 3])
  assert.deepEqual(fake.invoiceRequests.map(request => request.url), [
    'http://api.test/api.xro/2.0/Invoices?page=1',
    'http://api.test/api.xro/2.0/Invoices?page=2',
    'http://api.test/api.xro/2.0/Invoices?page=3',
  ])
  for (const request of fake.invoiceRequests) {
    assert.equal(request.method, 'GET')
    assert.equal(request.headers.authorization, 'Bearer access-token-1')
    assert.equal(request.headers['xero-tenant-id'], 'tenant-1')
    assert.equal(request.headers.accept, 'application/json')
  }
  assert.deepEqual(fake.sleeps, [])
})

test('without pagination metadata the read follows pages until the empty page after a full last page', async () => {
  const fake = new FakeXero({ pagination: false })
  const result = await plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.equal(result.rows.length, 12)
  assert.deepEqual(fake.invoiceRequests.map(request => request.page), [1, 2, 3, 4])
  assert.equal(result.rows[11].Number, 'INV-1012')
})

test('an organisation with no invoices says 0 invoices and gives no rows', async () => {
  const fake = new FakeXero({ invoices: [] })
  const result = await plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  assert.deepEqual(result, { summary: '0 invoices', rows: [], notice: plugin.NO_INVOICES })
  assert.deepEqual(fake.invoiceRequests.map(request => request.page), [1])
})

test('E2: filtering by status ignores case and spaces, keeps all pages, and changes the count', async () => {
  const fake = new FakeXero()
  const session = plugin.createSession(configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  const ask = status => plugin.run(status === undefined ? {} : { status }, configFor(), { session })

  const authorised = await ask('AUTHORISED')
  assert.equal(authorised.summary, '7 invoices')
  assert.equal(authorised.rows.length, 7)
  assert.ok(authorised.rows.every(row => row.Status === 'AUTHORISED'))
  assert.deepEqual(authorised.rows.map(row => row.Number), ['INV-1001', 'INV-1003', 'INV-1005', 'INV-1007', 'INV-1008', 'INV-1010', 'INV-1012'])
  assert.equal(authorised.notice, undefined)

  const draft = await ask('DRAFT')
  assert.equal(draft.summary, '1 invoice')
  assert.deepEqual(draft.rows, [{ Number: 'INV-1004', Contact: 'Cobalt Studio', Status: 'DRAFT' }])

  const paid = await ask('  pAiD  ')
  assert.equal(paid.summary, '4 invoices')
  assert.ok(paid.rows.every(row => row.Status === 'PAID'))

  const cleared = await ask('')
  assert.equal(cleared.summary, '12 invoices')
  assert.equal(cleared.rows.length, 12)
  assert.equal((await ask('   ')).summary, '12 invoices')
  assert.equal((await ask(undefined)).rows.length, 12)

  const none = await ask('VOIDED')
  assert.deepEqual(none, { summary: '0 invoices', rows: [], notice: 'No invoices match this status.' })
  assert.equal(plugin.NO_MATCHES, 'No invoices match this status.')
  assert.equal(plugin.summaryFor(0), '0 invoices')
  assert.equal(plugin.summaryFor(1), '1 invoice')
  assert.equal(plugin.summaryFor(2), '2 invoices')
})

test('E3: two 401s during one read each refresh, using the seed first and then each rotated refresh token', async () => {
  const fake = new FakeXero({ callsPerToken: 1 })
  const config = configFor()
  const session = plugin.createSession(config, { fetch: fake.fetch, sleep: fake.sleep })
  const result = await plugin.run({}, config, { session })
  assert.equal(result.summary, '12 invoices')
  assert.equal(result.rows.length, 12)
  assert.deepEqual(result.rows.map(row => row.Number), FIXTURE_ROWS.map(row => row[0]))

  assert.equal(fake.tokenRequests.length, 3)
  assert.deepEqual(fake.tokenRequests.map(request => new URLSearchParams(request.body).get('refresh_token')), [
    'seed-refresh-token', 'rotated-refresh-1', 'rotated-refresh-2',
  ])
  for (const request of fake.tokenRequests) {
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('invoice-watch-client:invoice-watch-secret').toString('base64'))
    assert.equal(new URLSearchParams(request.body).get('grant_type'), 'refresh_token')
  }
  assert.deepEqual(fake.tokenRequests.map(request => request.issuedRefresh), ['rotated-refresh-1', 'rotated-refresh-2', 'rotated-refresh-3'])
  assert.equal(session.state.refreshToken, 'rotated-refresh-3')
  assert.equal(session.state.accessToken, 'access-token-3')

  // Page 1: first token. Page 2: 401 with token 1, refreshed to token 2, retried. Page 3: 401 with token 2, refreshed to token 3, retried.
  assert.deepEqual(fake.invoiceRequests.map(request => [request.page, request.headers.authorization.replace('Bearer ', ''), request.status]), [
    [1, 'access-token-1', 200],
    [2, 'access-token-1', 401],
    [2, 'access-token-2', 200],
    [3, 'access-token-2', 401],
    [3, 'access-token-3', 200],
  ])
  assert.equal(fake.invoiceRequests.filter(request => request.status === 401).length, 2)
  assert.deepEqual(fake.sleeps, [])

  // The newest refresh token, not the seed, is what a later refresh uses too.
  await session.refreshAccessToken()
  assert.equal(fake.tokenRequests.length, 4)
  assert.equal(new URLSearchParams(fake.tokenRequests[3].body).get('refresh_token'), 'rotated-refresh-3')
  assert.equal(session.state.refreshToken, 'rotated-refresh-4')
  assert.equal(session.state.accessToken, 'access-token-4')
})

test('concurrent refreshes share one exchange, so a rotated refresh token is never spent twice', async () => {
  const fake = new FakeXero()
  const session = plugin.createSession(configFor(), { fetch: fake.fetch })
  const [first, second] = await Promise.all([session.refreshAccessToken(), session.refreshAccessToken()])
  assert.equal(first, 'access-token-1')
  assert.equal(second, 'access-token-1')
  assert.equal(fake.tokenRequests.length, 1)
  assert.equal(session.state.refreshToken, 'rotated-refresh-1')
})

test('a 401 from connections also refreshes and retries that request', async () => {
  const fake = new FakeXero({ expireOnConnections: ['access-token-1'] })
  const session = plugin.createSession(configFor(), { fetch: fake.fetch })
  const result = await plugin.run({ status: 'DRAFT' }, configFor(), { session })
  assert.equal(result.summary, '1 invoice')
  assert.deepEqual(result.rows, [{ Number: 'INV-1004', Contact: 'Cobalt Studio', Status: 'DRAFT' }])
  assert.equal(fake.tokenRequests.length, 2)
  assert.equal(new URLSearchParams(fake.tokenRequests[1].body).get('refresh_token'), 'rotated-refresh-1')
  assert.deepEqual(fake.connectionsRequests.map(request => [request.headers.authorization, request.status]), [
    ['Bearer access-token-1', 401], ['Bearer access-token-2', 200],
  ])
  assert.ok(fake.invoiceRequests.every(request => request.headers.authorization === 'Bearer access-token-2'))
})

test('a token that stays refused is reported after bounded refreshes, with no infinite loop', async () => {
  const fake = new FakeXero({ always401Invoices: true })
  const session = plugin.createSession(configFor(), { fetch: fake.fetch })
  await assert.rejects(() => plugin.run({}, configFor(), { session }), /kept refusing access tokens \(HTTP 401\)/)
  assert.equal(fake.tokenRequests.length, 1 + plugin.MAX_AUTH_RETRIES)
  assert.equal(fake.invoiceRequests.length, 1 + plugin.MAX_AUTH_RETRIES)
  assert.deepEqual(fake.tokenRequests.map(request => new URLSearchParams(request.body).get('refresh_token')), [
    'seed-refresh-token', 'rotated-refresh-1', 'rotated-refresh-2', 'rotated-refresh-3',
  ])
})

test('E4: the tenant id comes from connections as an organisation and travels on every invoice call; XML is never accepted', async () => {
  const fake = new FakeXero({
    connections: [
      { id: 'practice-1', tenantId: 'practice-1', tenantType: 'PRACTICE_MANAGER', tenantName: 'Not the organisation' },
      { id: 'org-row', tenantId: 'org-tenant-42', tenantType: 'ORGANISATION', tenantName: 'Invoice Watch Demo Org' },
    ],
    requiredTenant: 'org-tenant-42',
  })
  const result = await plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.equal(result.rows.length, 12)
  assert.equal(fake.connectionsRequests.length, 1)
  assert.equal(fake.connectionsRequests[0].headers['xero-tenant-id'], undefined)
  assert.ok(fake.invoiceRequests.length >= 3)
  for (const request of fake.invoiceRequests) {
    assert.equal(request.headers['xero-tenant-id'], 'org-tenant-42')
    assert.equal(request.headers.authorization, 'Bearer access-token-1')
    assert.equal(request.headers.accept, 'application/json')
  }
  assert.equal(fake.tokenRequests.length, 1)
})

test('E4: a 403 is explained as an access or tenant problem and never triggers a refresh', async () => {
  const fake = new FakeXero({ requiredTenant: 'some-other-tenant' })
  const session = plugin.createSession(configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  await session.refreshAccessToken()
  assert.equal(fake.tokenRequests.length, 1)
  await assert.rejects(() => plugin.run({}, configFor(), { session }), error => {
    assert.match(error.message, /HTTP 403/)
    assert.match(error.message, /access or tenant problem/)
    assert.match(error.message, /organisation/)
    assert.match(error.message, /Xero-Tenant-Id/)
    assert.match(error.message, /not refreshed/)
    assert.match(error.message, /Nothing was listed/)
    for (const secret of ['seed-refresh-token', 'rotated-refresh-1', 'access-token-1', 'invoice-watch-secret']) assert.equal(error.message.includes(secret), false)
    return true
  })
  assert.equal(fake.tokenRequests.length, 1)
  assert.equal(fake.connectionsRequests.length, 1)
  assert.equal(fake.invoiceRequests.length, 1)
  assert.equal(fake.invoiceRequests[0].status, 403)
})

test('a reply that is XML despite asking for JSON is a readable error, never rows', async () => {
  const fake = new FakeXero({ alwaysXml: true })
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep }), /did not answer with JSON/)
  assert.equal(fake.tokenRequests.length, 1)
})

test('E5: a 429 waits the Retry-After interval, then retries the same page and keeps every row', async () => {
  const fake = new FakeXero({ rateLimits: { 2: { remaining: 1, retryAfter: '1' } } })
  const result = await plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.equal(result.rows.length, 12)
  assert.deepEqual(result.rows.map(row => row.Number), FIXTURE_ROWS.map(row => row[0]))
  assert.deepEqual(fake.invoiceRequests.map(request => [request.page, request.status]), [
    [1, 200], [2, 429], [2, 200], [3, 200],
  ])
  assert.deepEqual(fake.sleeps, [1000])
  assert.equal(fake.tokenRequests.length, 1, 'a 429 is not an auth failure')
})

test('429 without a usable Retry-After backs off, retries, and finally reports exhaustion', async () => {
  const once = new FakeXero({ rateLimits: { 1: { remaining: 1, retryAfter: null } } })
  const result = await plugin.run({}, configFor(), { fetch: once.fetch, sleep: once.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.deepEqual(once.sleeps, [plugin.RETRY_BASE_MS])
  assert.deepEqual(once.invoiceRequests.map(request => [request.page, request.status]), [[1, 429], [1, 200], [2, 200], [3, 200]])

  const always = new FakeXero({ rateLimits: { 1: { remaining: 100, retryAfter: '0' } } })
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: always.fetch, sleep: always.sleep }), /still limiting requests.*after 10 retries/)
  assert.equal(always.sleeps.length, plugin.MAX_RATE_LIMIT_RETRIES)
  assert.equal(always.invoiceRequests.length, plugin.MAX_RATE_LIMIT_RETRIES + 1)

  const tooLong = new FakeXero({ rateLimits: { 1: { remaining: 1, retryAfter: '9999' } } })
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: tooLong.fetch, sleep: tooLong.sleep }), /asked us to wait 9999 seconds/)
  assert.deepEqual(tooLong.sleeps, [])
})

test('a rate-limited token endpoint is also waited out and retried', async () => {
  const fake = new FakeXero({ tokenRateLimits: 1, tokenRetryAfter: 2 })
  const result = await plugin.run({}, configFor(), { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.deepEqual(fake.tokenRequests.map(request => request.status), [429, 200])
  assert.deepEqual(fake.sleeps, [2000])
})

test('a malformed or failed later page rejects the whole read without returning partial rows', async () => {
  const failed = new FakeXero({ failPages: { 3: 500 } })
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: failed.fetch, sleep: failed.sleep }), /HTTP 500 while reading Xero invoices: This page failed/)
  assert.ok(failed.invoiceRequests.some(request => request.status === 500))

  const bad = fixtureInvoices()
  delete bad[10].Status
  const malformed = new FakeXero({ invoices: bad })
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: malformed.fetch, sleep: malformed.sleep }), /unexpected shape \(missing status\)/)

  const notList = new FakeXero()
  const original = notList.fetch
  notList.fetch = async (input, init) => {
    const response = await original(input, init)
    if (String(input).includes('/Invoices?')) return reply({ Pagination: { pageCount: 1 } })
    return response
  }
  await assert.rejects(() => plugin.run({}, configFor(), { fetch: notList.fetch, sleep: notList.sleep }), /expected a list of invoices/)
})

test('invoice rows keep Xero order, show a dash for absent optional text, and reject unreadable entries', () => {
  assert.deepEqual(plugin.invoiceFrom({ InvoiceNumber: 'INV-9', Contact: { Name: 'Nine Ltd' }, Status: 'PAID' }), { number: 'INV-9', contact: 'Nine Ltd', status: 'PAID' })
  assert.deepEqual(plugin.invoiceFrom({ Status: 'DRAFT' }), { number: '—', contact: '—', status: 'DRAFT' })
  assert.deepEqual(plugin.invoiceFrom({ InvoiceNumber: '  ', Contact: null, Status: ' DELETED ' }), { number: '—', contact: '—', status: 'DELETED' })
  for (const bad of [null, 'invoice', [], { InvoiceNumber: 'X' }, { Status: '' }, { Status: 'PAID', Contact: 'not an object' }]) {
    assert.throws(() => plugin.invoiceFrom(bad), /unexpected shape/)
  }
  assert.deepEqual(plugin.toRow({ number: 'INV-1', contact: 'One', status: 'PAID', secret: 'ignored' }), { Number: 'INV-1', Contact: 'One', Status: 'PAID' })
})

test('Retry-After is read as seconds, a decimal, or an HTTP date', () => {
  const headers = value => ({ get: name => name === 'retry-after' ? value : null })
  assert.equal(plugin.retryAfterMs(headers('1')), 1000)
  assert.equal(plugin.retryAfterMs(headers(' 2.5 ')), 2500)
  assert.equal(plugin.retryAfterMs(headers('0')), 0)
  const now = Date.parse('2026-12-20T12:00:00.000Z')
  assert.equal(plugin.retryAfterMs(headers('Sun, 20 Dec 2026 12:00:03 GMT'), now), 3000)
  assert.equal(plugin.retryAfterMs(headers('Sun, 20 Dec 2026 11:59:59 GMT'), now), 0)
  assert.equal(plugin.retryAfterMs(headers('soon')), null)
  assert.equal(plugin.retryAfterMs(headers('')), null)
  assert.equal(plugin.retryAfterMs({}), null)
})

test('bare-origin baseUrl falls back on 404 only, then keeps the working connections and invoice addresses', async () => {
  const fake = new FakeXero({ connectionsPaths: ['/api.xro/2.0/connections'], invoicePaths: ['/Invoices'] })
  const result = await plugin.run({}, configFor({ baseUrl: 'http://api.test' }), { fetch: fake.fetch, sleep: fake.sleep })
  assert.equal(result.summary, '12 invoices')
  assert.deepEqual(fake.requests.filter(request => request.path.endsWith('/connections')).map(request => [request.path, request.status]), [['/connections', 404], ['/api.xro/2.0/connections', 200]])
  assert.deepEqual(fake.requests.filter(request => request.path.endsWith('/Invoices')).map(request => [request.path, request.page, request.status]), [
    ['/api.xro/2.0/Invoices', 1, 404], ['/Invoices', 1, 200], ['/Invoices', 2, 200], ['/Invoices', 3, 200],
  ])
  assert.equal(fake.tokenRequests.length, 1)
})

test('bad inputs are refused before any network call', async () => {
  let called = false
  const fakeFetch = async () => { called = true; throw new Error('must not be called') }
  await assert.rejects(() => plugin.run({ status: 42 }, configFor(), { fetch: fakeFetch }), /Status must be text/)
  await assert.rejects(() => plugin.run({ action: 'Explode' }, configFor(), { fetch: fakeFetch }), /"Explode" is not one of Apply/)
  await assert.rejects(() => plugin.run([], configFor(), { fetch: fakeFetch }), /Send the Status/)
  await assert.rejects(() => plugin.run({}, configFor({ baseUrl: 'ftp://api.test' }), { fetch: fakeFetch }), /baseUrl/)
  await assert.rejects(() => plugin.run({}, configFor({ identityBaseUrl: 'nonsense' }), { fetch: fakeFetch }), /identityBaseUrl/)
  assert.equal(called, false)
})

test('the tool text starts with the count, includes a notice, then one invoice per line', () => {
  const text = plugin.agentText({ summary: '1 invoice', rows: [{ Number: 'INV-1004', Contact: 'Cobalt Studio', Status: 'DRAFT' }] })
  assert.equal(text, '1 invoice\nINV-1004 | Cobalt Studio | DRAFT')
  assert.equal(plugin.agentText({ summary: '0 invoices', rows: [], notice: 'No invoices match this status.' }), '0 invoices\nNo invoices match this status.')
})

test('the plugin registers invoice_watch_run and its route, with the planned parameters and output', () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
  }
  plugin.apply(ctx, plugin.Config({}))
  assert.deepEqual(tools.map(tool => tool.name), ['invoice_watch_run'])
  assert.deepEqual(routes.map(route => [route.kind, route.path, route.match]), [['exact', '/invoice-watch/run', 'exact']])
  const tool = tools[0]
  assert.match(tool.description, /Every page is read/)
  assert.equal(tool.parameters.type, 'object')
  assert.equal(tool.parameters.properties.status.type, 'string')
  assert.equal(Object.keys(tool.parameters.properties).join(','), 'status')
  assert.equal(tool.output.schema.additionalProperties, false)
  assert.equal(tool.output.schema.properties.notice.type, 'string')
  assert.deepEqual(tool.output.schema.properties.rows.items.additionalProperties, true)
})

test('the route gives the screen the same answer as the operation, and a reason with no rows when it fails', async () => {
  const fake = new FakeXero()
  const config = configFor()
  const session = plugin.createSession(config, { fetch: fake.fetch, sleep: fake.sleep })
  const call = async (method, body) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, config, { session })
    return res
  }
  const ok = await call('POST', JSON.stringify({ action: 'Apply', status: '' }))
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['content-type'], 'application/json')
  assert.deepEqual(ok.body, await plugin.run({ status: '' }, config, { session }))

  const draft = await call('POST', JSON.stringify({ action: 'Apply', status: 'DRAFT' }))
  assert.equal(draft.statusCode, 200)
  assert.equal(draft.body.summary, '1 invoice')
  assert.deepEqual(draft.body.rows, [{ Number: 'INV-1004', Contact: 'Cobalt Studio', Status: 'DRAFT' }])

  for (const [method, body, status, pattern] of [
    ['POST', 'not json', 400, /Send a JSON object/],
    ['POST', '[]', 400, /Send a JSON object/],
    ['POST', JSON.stringify({ status: 5 }), 400, /Status must be text/],
    ['POST', JSON.stringify({ action: 'Explode' }), 400, /not one of Apply/],
    ['GET', '', 405, /use POST/],
  ]) {
    const bad = await call(method, body)
    assert.equal(bad.statusCode, status)
    assert.match(bad.body.error, pattern)
    assert.equal('rows' in bad.body, false)
  }

  const failing = new FakeXero({ requiredTenant: 'nope' })
  const failingSession = plugin.createSession(config, { fetch: failing.fetch, sleep: failing.sleep })
  const failure = { headers: {}, setHeader() {}, end(text) { this.text = text } }
  await plugin.handle(Object.assign(Readable.from([JSON.stringify({ status: '' })]), { method: 'POST' }), failure, config, { session: failingSession })
  assert.equal(failure.statusCode, 400)
  const body = JSON.parse(failure.text)
  assert.match(body.error, /HTTP 403/)
  assert.equal('rows' in body, false)
})

test('the tool can use the credential store after it starts and refuses to redeem a token before then', async t => {
  const fake = new FakeXero()
  t.mock.method(globalThis, 'fetch', fake.fetch)
  let tool, store, saved
  plugin.apply({
    get: name => name === 'credentials' ? store : undefined,
    tools: { register: registered => { tool = registered } },
    effect: start => start(),
    inject: () => {},
  }, configFor())

  await assert.rejects(tool.execute({}), /needs the Harness credential store/)
  assert.equal(fake.requests.length, 0)
  store = {
    resolve: async () => undefined,
    set: async (_, value) => { saved = value },
  }
  assert.equal((await tool.execute({})).summary, '12 invoices')
  assert.equal(saved, fake.currentRefreshToken)
})

test('a new session recovers a rotation and a new seed starts a separate family', async () => {
  const fake = new FakeXero()
  const saved = new Map()
  const credentials = {
    resolve: async name => ({ value: saved.get(name) }),
    set: async (name, value) => saved.set(name, value),
  }
  const deps = { fetch: fake.fetch, credentials, requireStore: true }
  await plugin.createSession(configFor(), deps).refreshAccessToken()
  await plugin.createSession(configFor(), deps).refreshAccessToken()
  assert.equal(new URLSearchParams(fake.tokenRequests[1].body).get('refresh_token'), 'rotated-refresh-1')
  fake.currentRefreshToken = 'new-seed'
  await plugin.createSession(configFor({ refreshToken: 'new-seed' }), deps).refreshAccessToken()
  assert.equal(new URLSearchParams(fake.tokenRequests[2].body).get('refresh_token'), 'new-seed')
})

test('a failed save prevents accounting reads and retries storage before the next exchange', async () => {
  const fake = new FakeXero()
  let saved
  const credentials = {
    resolve: async () => undefined,
    set: async (_, value) => {
      if (!saved) {
        saved = 'retry'
        throw new Error('store unavailable')
      }
      saved = value
    },
  }
  const session = plugin.createSession(configFor(), { fetch: fake.fetch, credentials })
  await assert.rejects(session.readInvoices(), /could not save/)
  assert.equal(fake.requests.length, 1)
  assert.equal(session.state.accessToken, null)
  await session.refreshAccessToken()
  assert.equal(saved, 'rotated-refresh-2')
  assert.equal(new URLSearchParams(fake.tokenRequests[1].body).get('refresh_token'), 'rotated-refresh-1')
})
