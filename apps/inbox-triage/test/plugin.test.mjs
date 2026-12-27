import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const TOKEN = 'test-access-token-not-real'
const BASE = 'https://graph.example.test/v1.0'
const config = (more = {}) => ({ token: TOKEN, baseUrl: BASE, ...more })
const jsonResponse = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})
const mail = ({ id, at, name = 'Sender', subject = 'Subject', read = false, address = 'sender@example.test' }) => ({
  id,
  subject,
  receivedDateTime: at,
  isRead: read,
  sender: { emailAddress: { name, address } },
})
const isoTimes = Array.from({ length: 12 }, (_, at) => new Date(Date.UTC(2026, 11, 1, 8, at)).toISOString())
const twelve = Array.from({ length: 12 }, (_, at) => mail({
  id: `msg-${String(at).padStart(2, '0')}`,
  at: isoTimes[at],
  name: `Sender ${at}`,
  subject: `Subject ${at}`,
}))

test('settings: token is trimmed, missing and unusable tokens are refused in words before any request', async () => {
  assert.equal(plugin.tokenOf({ token: '  abc.def  ' }), 'abc.def')
  for (const value of [undefined, '', '   ', null]) {
    assert.throws(() => plugin.tokenOf({ token: value }), error => {
      assert.match(error.message, /No Microsoft Graph access token is set/)
      assert.match(error.message, /`token` setting under Plugins/)
      return true
    })
  }
  assert.throws(() => plugin.tokenOf({ token: 'abc\ndef' }), /spaces or control characters/)
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { value: [] }) }
  await assert.rejects(plugin.run({}, { token: '   ', baseUrl: BASE }, { fetch }), /No Microsoft Graph access token is set/)
  await assert.rejects(plugin.run({ action: 'Mark read', messageId: 'm1' }, { token: '', baseUrl: BASE }, { fetch }), /No Microsoft Graph access token is set/)
  assert.equal(calls, 0, 'nothing may be sent without a token')
})

test('settings: baseUrl defaults to Microsoft Graph and accepts a server root or a versioned root', () => {
  assert.equal(plugin.DEFAULT_BASE_URL, 'https://graph.microsoft.com/v1.0')
  assert.equal(plugin.Config({}).baseUrl, plugin.DEFAULT_BASE_URL)
  assert.equal(plugin.Config({}).token, '')
  assert.deepEqual(plugin.apiRoots({}), [plugin.DEFAULT_BASE_URL])
  assert.deepEqual(plugin.apiRoots({ baseUrl: 'https://graph.example.test/v1.0///' }), ['https://graph.example.test/v1.0'])
  assert.deepEqual(plugin.apiRoots({ baseUrl: 'http://127.0.0.1:4567/' }), ['http://127.0.0.1:4567', 'http://127.0.0.1:4567/v1.0'])
  assert.throws(() => plugin.apiRoots({ baseUrl: 'not a web address' }), /`baseUrl` setting is not a valid web address/)
  assert.throws(() => plugin.apiRoots({ baseUrl: 'ftp://graph.example.test' }), /must be an http or https web address/)
  assert.throws(() => plugin.apiRoots({ baseUrl: 'https://user:pass@graph.example.test/v1.0' }), /must not contain a username or password/)
  assert.throws(() => plugin.apiRoots({ baseUrl: 'https://graph.example.test/v1.0?x=1' }), /without a query or fragment/)
  assert.throws(() => plugin.apiRoots({ baseUrl: 'https://graph.example.test/v1.0#frag' }), /without a query or fragment/)
})

test('requests: listing asks only for unread Inbox messages and sends no restricted orderby', () => {
  const url = plugin.messagesEndpoint(BASE)
  assert.equal(url.origin, 'https://graph.example.test')
  assert.equal(url.pathname, '/v1.0/me/mailFolders/inbox/messages')
  assert.equal(url.searchParams.get('$filter'), 'isRead eq false')
  assert.equal(url.searchParams.get('$select'), 'id,subject,receivedDateTime,isRead,sender,from')
  assert.equal(url.searchParams.get('$top'), '100')
  assert.equal(url.searchParams.has('$orderby'), false)
  assert.equal(url.searchParams.has('$skip'), false)
  const patch = plugin.messageEndpoint(BASE, 'A+B/C= with space')
  assert.equal(patch.pathname, '/v1.0/me/messages/A%2BB%2FC%3D%20with%20space')
  assert.equal(decodeURIComponent(patch.pathname.split('/').pop()), 'A+B/C= with space')
})

test('messages: only unread messages become rows; sender, subject and arrival fall back readably', () => {
  assert.equal(plugin.messageFrom(mail({ id: 'r', at: isoTimes[0], read: true })), null)
  const full = plugin.messageFrom(mail({ id: 'a', at: isoTimes[3], name: 'Ada Lovelace', subject: 'Notes' }))
  assert.deepEqual(full, { id: 'a', from: 'Ada Lovelace', subject: 'Notes', arrived: isoTimes[3], receivedAt: Date.parse(isoTimes[3]) })
  assert.equal(plugin.messageFrom({ id: 'b', receivedDateTime: isoTimes[1], isRead: false, from: { emailAddress: { name: 'Grace Hopper' } } }).from, 'Grace Hopper')
  assert.equal(plugin.messageFrom({ id: 'c', receivedDateTime: isoTimes[1], sender: { emailAddress: { address: 'linus@example.test' } } }).from, 'linus@example.test')
  const sparse = plugin.messageFrom({ id: 'd', subject: null, receivedDateTime: 'not a date' })
  assert.equal(sparse.from, 'Unknown sender')
  assert.equal(sparse.subject, '(No subject)')
  assert.equal(sparse.arrived, '')
  assert.equal(sparse.receivedAt, Number.NEGATIVE_INFINITY)
  assert.throws(() => plugin.messageFrom({ isRead: false, subject: 'No id' }), /missing message id/)
  assert.throws(() => plugin.messageFrom('not an object'), /not an object/)
})

test('messages: newest first, with unknown times last and a stable tie-break by id', () => {
  const rows = [
    { id: 'old', receivedAt: 100 },
    { id: 'unknown', receivedAt: Number.NEGATIVE_INFINITY },
    { id: 'new-b', receivedAt: 300 },
    { id: 'new-a', receivedAt: 300 },
    { id: 'middle', receivedAt: 200 },
  ].sort(plugin.newestFirst)
  assert.deepEqual(rows.map(row => row.id), ['new-b', 'new-a', 'middle', 'old', 'unknown'])
  assert.equal(plugin.summaryFor(0), '0 unread')
  assert.equal(plugin.summaryFor(1), '1 unread')
  assert.equal(plugin.summaryFor(12), '12 unread')
  assert.deepEqual(plugin.toRow({ id: 'x', from: 'A', subject: 'B', arrived: isoTimes[0], receivedAt: 1 }), { id: 'x', From: 'A', Subject: 'B', Arrived: isoTimes[0] })
})

test('listing: follows every nextLink, checks every request, drops read mail and sorts the whole mailbox newest first', async () => {
  const calls = []
  const sleeps = []
  const firstOrder = [5, 0, 9, 2, 7, 1, 8, 4, 6, 3]
  const pageOne = [...firstOrder.map(at => twelve[at]), mail({ id: 'already-read', at: isoTimes[11], read: true, subject: 'Read mail must stay out' })]
  const nextOne = `${BASE}/me/mailFolders/inbox/messages?$skip=10&$skiptoken=page-two`
  const replies = [
    jsonResponse(200, { value: pageOne, '@odata.nextLink': nextOne }),
    jsonResponse(200, { value: [twelve[11], twelve[10]], '@odata.nextLink': '/v1.0/me/mailFolders/inbox/messages?$skip=20' }),
    jsonResponse(200, { value: [] }),
  ]
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    assert.ok(replies.length, 'no request beyond the last page')
    return replies.shift()
  }
  const result = await plugin.run({}, config(), { fetch, sleep: async ms => sleeps.push(ms), now: () => 0 })

  assert.equal(result.summary, '12 unread')
  assert.equal(result.rows.length, 12)
  assert.deepEqual(result.rows.map(row => row.id), twelve.map((_, at) => at).reverse().map(at => `msg-${String(at).padStart(2, '0')}`))
  assert.deepEqual(result.rows[0], { id: 'msg-11', From: 'Sender 11', Subject: 'Subject 11', Arrived: isoTimes[11] })
  assert.equal(result.rows.some(row => row.id === 'already-read'), false)
  assert.equal(calls.length, 3)
  assert.deepEqual(sleeps, [])
  for (const call of calls) {
    assert.equal(call.init.method, 'GET')
    assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(call.init.body, undefined)
  }
  const first = new URL(calls[0].url)
  assert.equal(first.pathname, '/v1.0/me/mailFolders/inbox/messages')
  assert.equal(first.searchParams.get('$filter'), 'isRead eq false')
  assert.equal(first.searchParams.has('$orderby'), false)
  assert.equal(calls[1].url, nextOne)
  assert.equal(calls[2].url, `${BASE}/me/mailFolders/inbox/messages?$skip=20`)
})

test('listing: a bare test-server address is retried under /v1.0 when /me is not found', async () => {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ path: new URL(url).pathname, auth: init.headers.Authorization })
    if (new URL(url).pathname.startsWith('/me/')) return jsonResponse(404, { error: { code: 'ErrorInvalidApiVersion' } })
    return jsonResponse(200, { value: [] })
  }
  const result = await plugin.run({}, { token: TOKEN, baseUrl: 'http://127.0.0.1:4567/' }, { fetch, sleep: async () => {} })
  assert.equal(result.summary, '0 unread')
  assert.deepEqual(result.rows, [])
  assert.deepEqual(seen, [
    { path: '/me/mailFolders/inbox/messages', auth: `Bearer ${TOKEN}` },
    { path: '/v1.0/me/mailFolders/inbox/messages', auth: `Bearer ${TOKEN}` },
  ])
})

test('listing: paging links to another server or repeated links are refused, never followed with the token', async () => {
  let calls = 0
  const foreign = async () => { calls += 1; return jsonResponse(200, { value: [], '@odata.nextLink': 'https://elsewhere.example/collect' }) }
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: foreign, sleep: async () => {} }), /different server/)
  assert.equal(calls, 1)
  const repeated = async () => { calls += 1; return jsonResponse(200, { value: [], '@odata.nextLink': `${BASE}/me/mailFolders/inbox/messages` }) }
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: repeated, sleep: async () => {} }), /repeated a page link/)
})

test('listing: malformed replies list nothing rather than a partial Inbox', async () => {
  const badJson = async () => new Response('<html>gateway</html>', { status: 200 })
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: badJson }), /could not be read as JSON/)
  const noList = async () => jsonResponse(200, { value: 'oops' })
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: noList }), /expected a list/)
  const noId = async () => jsonResponse(200, { value: [{ isRead: false, subject: 'No id' }] })
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: noId }), /missing message id/)
  const badNext = async () => jsonResponse(200, { value: [], '@odata.nextLink': 42 })
  await assert.rejects(plugin.readUnreadMessages(config(), { fetch: badNext }), /unreadable next-page link/)
})

test('Retry-After: delay-seconds, fractions and HTTP-dates are understood; absent or unusable values are null', () => {
  const now = Date.UTC(2026, 11, 20, 8, 0, 0)
  assert.equal(plugin.retryDelayMs(new Headers({ 'Retry-After': '3' }), () => now), 3000)
  assert.equal(plugin.retryDelayMs({ 'retry-after': '0.25' }, () => now), 250)
  assert.equal(plugin.retryDelayMs({ 'Retry-After': ' 0 ' }, () => now), 0)
  assert.equal(plugin.retryDelayMs(new Headers({ 'Retry-After': new Date(now + 3000).toUTCString() }), () => now), 3000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'Retry-After': new Date(now - 3000).toUTCString() }), () => now), 0)
  assert.equal(plugin.retryDelayMs(new Headers(), () => now), null)
  assert.equal(plugin.retryDelayMs(new Headers({ 'Retry-After': 'soon' }), () => now), null)
  assert.equal(plugin.retryDelayMs(null, () => now), null)
  assert.equal(plugin.backoffMs(0), 500)
  assert.equal(plugin.backoffMs(1), 1000)
  assert.equal(plugin.backoffMs(2), 2000)
  assert.equal(plugin.backoffMs(50), plugin.MAX_BACKOFF_MS)
})

test('throttling: a listing waits each named Retry-After and repeats the identical request until every page is complete', async () => {
  const calls = []
  const sleeps = []
  const next = `${BASE}/me/mailFolders/inbox/messages?$skip=10`
  let step = 0
  const fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, auth: init.headers.Authorization, body: init.body })
    step += 1
    if (step === 1) return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '2' })
    if (step === 2) return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '0.5' })
    if (step === 3) return jsonResponse(200, { value: twelve.slice(0, 10), '@odata.nextLink': next })
    if (step === 4) return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': new Date(Date.UTC(2026, 11, 20, 8, 0, 4)).toUTCString() })
    return jsonResponse(200, { value: twelve.slice(10) })
  }
  const now = () => Date.UTC(2026, 11, 20, 8, 0, 0)
  const result = await plugin.run({}, config(), { fetch, sleep: async ms => sleeps.push(ms), now })
  assert.equal(result.summary, '12 unread')
  assert.equal(result.rows.length, 12)
  assert.equal(result.rows[0].id, 'msg-11')
  assert.deepEqual(sleeps, [2000, 500, 4000])
  assert.equal(calls.length, 5)
  for (const call of calls) {
    assert.equal(call.method, 'GET')
    assert.equal(call.auth, `Bearer ${TOKEN}`)
  }
  for (const call of calls.slice(0, 3)) assert.equal(call.url, calls[0].url)
  for (const call of calls.slice(3)) assert.equal(call.url, next)
})

test('throttling: without Retry-After the wait grows exponentially', async () => {
  const sleeps = []
  let calls = 0
  const fetch = async () => {
    calls += 1
    if (calls === 1) return jsonResponse(429, {})
    if (calls === 2) return jsonResponse(429, {}, { 'Retry-After': 'not-a-date' })
    return jsonResponse(200, { value: [] })
  }
  const result = await plugin.run({}, config(), { fetch, sleep: async ms => sleeps.push(ms), now: () => 0 })
  assert.equal(result.summary, '0 unread')
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [500, 1000])
})

test('throttling: repeated 429s are retried up to the budget and then reported in words', async () => {
  let calls = 0
  const sleeps = []
  const fetch = async () => { calls += 1; return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '0' }) }
  await assert.rejects(plugin.run({}, config(), { fetch, sleep: async ms => sleeps.push(ms) }), error => {
    assert.match(error.message, /still throttling requests \(HTTP 429\)/)
    assert.match(error.message, new RegExp(`after ${plugin.MAX_RETRIES} retries`))
    assert.equal(error.message.includes(TOKEN), false)
    return true
  })
  assert.equal(calls, plugin.MAX_RETRIES + 1)
  assert.equal(sleeps.length, plugin.MAX_RETRIES)
})

test('mark read: sends PATCH with JSON isRead true and the bearer token, and reports the message marked', async () => {
  const calls = []
  const id = 'AAMkAGI2+abc/def='
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return jsonResponse(200, { id, isRead: true })
  }
  const result = await plugin.run({ action: 'Mark read', messageId: id }, config(), { fetch, sleep: async () => {} })
  assert.equal(result.summary, 'Marked read in Outlook.')
  assert.equal(result.markedId, id)
  assert.equal(result.rows, undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'PATCH')
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
  assert.equal(calls[0].init.body, '{"isRead":true}')
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, '/v1.0/me/messages/AAMkAGI2%2Babc%2Fdef%3D')
  assert.equal(decodeURIComponent(url.pathname.split('/').pop()), id)
  // The tool passes only the id it read from a listing; that alone means mark read.
  const viaTool = await plugin.run({ messageId: id }, config(), { fetch, sleep: async () => {} })
  assert.equal(viaTool.markedId, id)
})

test('mark read: a throttled PATCH is repeated with the same body after Retry-After', async () => {
  const calls = []
  const sleeps = []
  let step = 0
  const id = 'msg-11'
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    step += 1
    if (step === 1) return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '1' })
    if (step === 2) return jsonResponse(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '2' })
    return jsonResponse(200, { id, isRead: true })
  }
  const result = await plugin.run({ action: 'Mark read', messageId: id }, config(), { fetch, sleep: async ms => sleeps.push(ms) })
  assert.equal(result.markedId, id)
  assert.deepEqual(sleeps, [1000, 2000])
  assert.equal(calls.length, 3)
  for (const call of calls) {
    assert.equal(call.init.method, 'PATCH')
    assert.equal(call.url, calls[0].url)
    assert.equal(call.init.body, '{"isRead":true}')
    assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(call.init.headers['Content-Type'], 'application/json')
  }
})

test('list rejects a conflicting message id before making any request', async () => {
  const fetch = async () => assert.fail('unexpected network request')
  for (const id of [{ messageId: 'm1' }, { id: 'm1' }]) {
    await assert.rejects(plugin.run({ action: 'list', ...id }, config(), { fetch }), /list request cannot include/)
  }
})

test('mark read: missing ids are refused locally and an unconfirmed or failed update never resolves', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { isRead: true }) }
  await assert.rejects(plugin.run({ action: 'Mark read' }, config(), { fetch }), /No message was chosen to mark read/)
  await assert.rejects(plugin.run({ action: 'Explode' }, config(), { fetch }), /is not one of Mark read/)
  assert.equal(calls, 0)
  const stillUnread = async () => { calls += 1; return jsonResponse(200, { id: 'm1', isRead: false }) }
  await assert.rejects(plugin.run({ action: 'Mark read', messageId: 'm1' }, config(), { fetch: stillUnread }), /still marked unread/)
  const gone = async () => { calls += 1; return jsonResponse(404, { error: { code: 'ErrorItemNotFound' } }) }
  await assert.rejects(plugin.run({ action: 'Mark read', messageId: 'm1' }, config(), { fetch: gone }), /could not find that message.*HTTP 404/)
})

test('refusals: 401 and 403 name the token setting, other statuses are reported clearly, and the token is never echoed', async () => {
  const secret = 'super-secret-access-token-value'
  for (const [status, pattern] of [[401, /refused the access token \(HTTP 401\)/], [403, /refused access to this mailbox \(HTTP 403\)/], [500, /HTTP 500 while reading the Inbox/]]) {
    let calls = 0
    const fetch = async (url, init) => { calls += 1; assert.equal(init.headers.Authorization, `Bearer ${secret}`); return jsonResponse(status, { error: { message: 'service said no' } }) }
    await assert.rejects(plugin.run({}, { token: secret, baseUrl: BASE }, { fetch, sleep: async () => {} }), error => {
      assert.match(error.message, pattern)
      if (status === 401 || status === 403) assert.match(error.message, /`token` setting under Plugins/)
      assert.equal(error.message.includes(secret), false)
      return true
    })
    assert.equal(calls, 1, `HTTP ${status} must not be retried as throttling`)
  }
  const missing = async () => jsonResponse(404, { error: { code: 'ErrorInvalidRequest' } })
  await assert.rejects(plugin.run({}, { token: secret, baseUrl: BASE }, { fetch: missing }), error => {
    assert.match(error.message, /could not find the Inbox at the configured `baseUrl` \(HTTP 404\)/)
    assert.equal(error.message.includes(secret), false)
    return true
  })
})

test('network failures name the server and settings without exposing the bearer token', async () => {
  const secret = 'another-secret-token-value'
  const broken = async () => { const error = new TypeError('fetch failed'); error.cause = { code: 'ECONNREFUSED' }; throw error }
  await assert.rejects(plugin.run({}, { token: secret, baseUrl: BASE }, { fetch: broken }), error => {
    assert.match(error.message, /Could not reach Microsoft Graph at https:\/\/graph\.example\.test/)
    assert.match(error.message, /ECONNREFUSED/)
    assert.match(error.message, /`baseUrl` setting/)
    assert.equal(error.message.includes(secret), false)
    return true
  })
})

test('the plugin registers the inbox_triage tool and its route when dsh has a web server', () => {
  const tools = []
  const routes = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(tool => tool.name), ['inbox_triage'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
  assert.match(tools[0].description, /unread messages/i)
  assert.match(tools[0].description, /Retry-After/)
})

test('the tool returns a refusal as readable text rather than an unreadable failed call', async () => {
  const tools = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  }
  plugin.apply(ctx, { token: '', baseUrl: BASE })
  const value = await tools[0].execute({})
  const message = 'No Microsoft Graph access token is set. Add a delegated Outlook access token with Mail.ReadWrite permission to the `token` setting under Plugins, then try again.'
  assert.deepEqual(value, { summary: message, rows: [], markedId: '' })
  assert.deepEqual(tools[0].output.render({}, value), [{ type: 'text', text: message }])
})

test('the route gives the screen the same listing and mark-read answers as the tool, and a reason when it fails', async () => {
  const fetch = async (url, init) => {
    if (init.method === 'PATCH') return jsonResponse(200, { id: 'msg-11', isRead: true })
    return jsonResponse(200, { value: [twelve[11], twelve[3]] })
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
  assert.deepEqual(listed.body, { summary: '2 unread', rows: [plugin.toRow(plugin.messageFrom(twelve[11])), plugin.toRow(plugin.messageFrom(twelve[3]))] })
  const marked = await call('POST', JSON.stringify({ action: 'Mark read', messageId: 'msg-11' }))
  assert.equal(marked.statusCode, 200)
  assert.deepEqual(marked.body, { summary: 'Marked read in Outlook.', markedId: 'msg-11' })
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.match(bad.body.error, /not readable as JSON/)
  const noToken = await call('POST', '{}', { token: '', baseUrl: BASE }, { fetch: async () => { throw new Error('must not be called') } })
  assert.equal(noToken.statusCode, 400)
  assert.match(noToken.body.error, /No Microsoft Graph access token is set/)
  const wrongMethod = await call('GET')
  assert.equal(wrongMethod.statusCode, 405)
})

test('agent text leads with the count and includes what the agent needs to mark a message read', () => {
  const listed = { summary: '1 unread', rows: [{ id: 'msg-07', From: 'Ada Lovelace', Subject: 'Analytical engine', Arrived: isoTimes[7] }] }
  const text = plugin.agentText(listed)
  assert.match(text, /^1 unread\n/)
  assert.match(text, /From: Ada Lovelace/)
  assert.match(text, /Subject: Analytical engine/)
  assert.match(text, /Arrived: 2026-12-01T08:07:00\.000Z/)
  assert.match(text, /Message id: msg-07/)
  assert.equal(plugin.agentText({ summary: 'Marked read in Outlook.', markedId: 'msg-07' }), 'Marked message msg-07 as read in Outlook.')
})
