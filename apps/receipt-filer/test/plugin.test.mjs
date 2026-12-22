import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const GOOD = 'good-test-token'
const COLLECTION = '/gmail/v1/users/me/messages'
const HOUR = 3_600_000

/** A metadata-shaped Gmail fixture. It never contains a body; extra headers are present to be ignored. */
function message(id, at, from, subject, extras = {}) {
  return {
    id,
    threadId: `thread-${id}`,
    labelIds: ['UNREAD', 'INBOX'],
    internalDate: String(at),
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: subject },
        ...Object.entries(extras).map(([name, value]) => ({ name, value })),
      ],
    },
    sizeEstimate: 400000,
  }
}

/** Twelve matching messages, deliberately listed out of arrival order and spread over three pages. */
function twelve() {
  const start = Date.UTC(2026, 11, 19, 8, 0, 0)
  return Array.from({ length: 12 }, (_, i) => {
    const n = i + 1
    const at = start + n * HOUR + n * 37_000
    const from = n % 3 === 0 ? `billing@vendor-${n}.example` : `"Vendor ${n} Billing" <receipts+${n}@vendor-${n}.example>`
    return message(`m${n}`, at, from, `Receipt ${n} for December`, { Date: 'ignored date header', Cc: 'ignored@example.test', 'Message-ID': `<${n}@mail.example>` })
  })
}

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

/** A Gmail-shaped stand-in at an in-memory `fetch`. Records every call, including refused ones. */
function gmail({ messages = [], pageSize = 5, acceptedToken = GOOD, script = [] } = {}) {
  const calls = []
  const ordered = messages.map(item => ({ ...item }))
  const fetch = async (input, init = {}) => {
    const url = new URL(input)
    const header = new Headers(init.headers ?? {})
    const call = { method: init.method, url, path: url.pathname, authorization: header.get('authorization'), accept: header.get('accept') }
    calls.push(call)
    const next = script.shift()
    if (next) return next(url, call)
    if (call.method !== 'GET') return json(405, { error: { code: 405, message: 'method not allowed' } })
    if (call.authorization !== `Bearer ${acceptedToken}`) return json(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError' }], status: 'UNAUTHENTICATED' } })
    if (url.pathname === COLLECTION) {
      if (url.searchParams.get('q') !== 'is:unread has:attachment') return json(400, { error: { code: 400, message: 'bad query' } })
      const start = Number(url.searchParams.get('pageToken') ?? '0')
      if (!Number.isInteger(start) || start < 0) return json(400, { error: { code: 400, message: 'bad page token' } })
      const slice = ordered.slice(start, start + pageSize)
      const nextStart = start + pageSize
      return json(200, { messages: slice.map(item => ({ id: item.id, threadId: item.threadId })), resultSizeEstimate: 999, ...(nextStart < ordered.length ? { nextPageToken: String(nextStart) } : {}) })
    }
    const prefix = `${COLLECTION}/`
    if (url.pathname.startsWith(prefix)) {
      if (url.searchParams.get('format') !== 'metadata') return json(403, { error: { code: 403, message: 'Bodies are forbidden; metadata only' } })
      const headers = url.searchParams.getAll('metadataHeaders')
      if (headers.length !== 2 || !headers.includes('From') || !headers.includes('Subject')) return json(403, { error: { code: 403, message: 'Only From and Subject headers may be requested' } })
      if (url.searchParams.has('raw') || url.searchParams.has('fields')) return json(403, { error: { code: 403, message: 'Body fields forbidden' } })
      const id = decodeURIComponent(url.pathname.slice(prefix.length))
      const found = ordered.find(item => item.id === id)
      return found ? json(200, found) : json(404, { error: { code: 404, message: 'Not Found' } })
    }
    return json(404, { error: { code: 404, message: 'unknown path' } })
  }
  return { fetch, calls }
}

function config(overrides = {}) {
  return plugin.Config({ token: GOOD, baseUrl: 'https://gmail.example/gmail/v1', ...overrides })
}

const noSleep = async () => { throw new Error('should not have waited') }

test('settings default to no token and Gmail, and a trial points them at a test server', () => {
  const defaults = plugin.Config({})
  assert.equal(defaults.token, '')
  assert.equal(defaults.baseUrl, 'https://gmail.googleapis.com/gmail/v1')
  const chosen = plugin.Config({ token: 'test-token', baseUrl: 'http://127.0.0.1:4321/gmail/v1' })
  assert.equal(chosen.token, 'test-token')
  assert.equal(chosen.baseUrl, 'http://127.0.0.1:4321/gmail/v1')
})

test('the collection address is built from every reasonable baseUrl spelling', () => {
  const href = baseUrl => plugin.receiptsEndpoints({ baseUrl }).map(url => url.href)
  assert.deepEqual(href('https://gmail.googleapis.com/gmail/v1'), ['https://gmail.googleapis.com/gmail/v1/users/me/messages'])
  assert.deepEqual(href('https://gmail.googleapis.com/gmail/v1/'), ['https://gmail.googleapis.com/gmail/v1/users/me/messages'])
  assert.deepEqual(href('http://127.0.0.1:4321/users/me'), ['http://127.0.0.1:4321/users/me/messages'])
  assert.deepEqual(href('http://127.0.0.1:4321/users/me/messages/'), ['http://127.0.0.1:4321/users/me/messages'])
  assert.deepEqual(href('http://127.0.0.1:4321'), ['http://127.0.0.1:4321/users/me/messages', 'http://127.0.0.1:4321/gmail/v1/users/me/messages'])
  assert.deepEqual(href('http://127.0.0.1:4321/api'), ['http://127.0.0.1:4321/api/users/me/messages', 'http://127.0.0.1:4321/api/gmail/v1/users/me/messages'])
  assert.throws(() => href('not a url'), /baseUrl.*not a valid/)
  assert.throws(() => href('ftp://example.test/gmail/v1'), /http or https/)
  assert.throws(() => href('https://user:pass@example.test/gmail/v1'), /must not contain a username or password/)
  assert.throws(() => href('https://example.test/gmail/v1?x=1'), /without a query or fragment/)
})

test('list and get addresses ask only for the search and two headers', () => {
  const endpoint = plugin.receiptsEndpoints({ baseUrl: 'https://gmail.example/gmail/v1' })[0]
  const first = plugin.listUrl(endpoint, null)
  assert.equal(first.origin + first.pathname, 'https://gmail.example/gmail/v1/users/me/messages')
  assert.equal(first.searchParams.get('q'), 'is:unread has:attachment')
  assert.equal(first.searchParams.get('maxResults'), '500')
  assert.equal(first.searchParams.has('pageToken'), false)
  assert.equal(plugin.listUrl(endpoint, 'next-page').searchParams.get('pageToken'), 'next-page')

  const get = plugin.messageUrl(endpoint, 'abc/123')
  assert.equal(get.origin + get.pathname, 'https://gmail.example/gmail/v1/users/me/messages/abc%2F123')
  assert.equal(get.searchParams.get('format'), 'metadata')
  assert.deepEqual(get.searchParams.getAll('metadataHeaders'), ['From', 'Subject'])
  assert.equal(get.searchParams.has('raw'), false)
  assert.equal(get.searchParams.has('fields'), false)
  assert.equal(get.searchParams.has('alt'), false)
})

test('a missing or unusable token is refused in words without any request', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; throw new Error('must not be called') }
  await assert.rejects(() => plugin.listReceipts({ token: '', baseUrl: 'http://127.0.0.1:9' }, { fetch }), /No Gmail access token is set.*`token` setting under Plugins/)
  await assert.rejects(() => plugin.listReceipts({ token: 'two words', baseUrl: 'http://127.0.0.1:9' }, { fetch }), /not usable.*single line.*Nothing was listed/)
  await assert.rejects(() => plugin.listReceipts({ token: 'bad\nheader', baseUrl: 'http://127.0.0.1:9' }, { fetch }), /not usable/)
  assert.equal(calls, 0)
})

test('the tool is receipt_filer and its rendering carries the count and every receipt', async () => {
  const tools = []
  plugin.apply({ effect: run => run(), tools: { register: tool => { tools.push(tool); return () => {} } }, inject: () => {} }, config())
  assert.deepEqual(tools.map(tool => tool.name), ['receipt_filer'])
  assert.deepEqual(tools[0].parameters, { type: 'object', properties: {} })
  const value = { summary: '2 receipts', rows: [{ Sender: 'a@example.test', Subject: 'First', Arrived: 'Dec 19, 2026, 9:41:07 PM UTC' }, { Sender: 'b@example.test', Subject: 'Second', Arrived: 'Dec 18, 2026, 8:00:00 AM UTC' }] }
  const rendered = tools[0].output.render({}, value)
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /^2 receipts\n/)
  assert.match(rendered[0].text, /a@example\.test — Subject: First — Arrived: Dec 19, 2026, 9:41:07 PM UTC/)
  assert.match(rendered[0].text, /b@example\.test — Subject: Second/)
  assert.equal(plugin.agentText({ summary: '0 receipts', rows: [] }), '0 receipts\nNo unread receipts with attachments.')
})

test('twelve receipts over three pages are all read and sorted newest first', async () => {
  const messages = twelve()
  const fixture = gmail({ messages, pageSize: 5 })
  const result = await plugin.run({}, config(), { fetch: fixture.fetch, sleep: noSleep })

  assert.equal(result.summary, '12 receipts')
  assert.equal(result.rows.length, 12)
  assert.deepEqual(Object.keys(result.rows[0]), ['Sender', 'Subject', 'Arrived'])
  // The fixture listed m1 first and m12 last; arrival order is the reverse.
  assert.deepEqual(result.rows.map(row => row.Subject), Array.from({ length: 12 }, (_, i) => `Receipt ${12 - i} for December`))
  assert.equal(result.rows[0].Sender, 'billing@vendor-12.example')
  assert.equal(result.rows.find(row => row.Subject.startsWith('Receipt 11 ')).Sender, 'receipts+11@vendor-11.example')
  assert.equal(result.rows.find(row => row.Subject.startsWith('Receipt 3 ')).Sender, 'billing@vendor-3.example')
  assert.match(result.rows[0].Arrived, /^Dec 19, 2026,/)
  assert.ok(!JSON.stringify(result).includes('ignored'))
  for (const row of result.rows) {
    assert.ok(!row.Sender.includes('Vendor 12 Billing'))
    assert.ok(!('Date' in row) && !('Cc' in row) && !('Message-ID' in row))
  }

  const lists = fixture.calls.filter(call => call.url.pathname === COLLECTION)
  assert.equal(lists.length, 3)
  assert.deepEqual(lists.map(call => call.url.searchParams.get('pageToken')), [null, '5', '10'])
  for (const call of lists) {
    assert.equal(call.method, 'GET')
    assert.equal(call.authorization, `Bearer ${GOOD}`)
    assert.equal(call.accept, 'application/json')
    assert.equal(call.url.searchParams.get('q'), 'is:unread has:attachment')
    assert.equal(call.url.searchParams.get('maxResults'), '500')
  }
  const gets = fixture.calls.filter(call => call.url.pathname.startsWith(`${COLLECTION}/`))
  assert.equal(gets.length, 12)
  assert.equal(new Set(gets.map(call => call.path)).size, 12)
  for (const call of gets) {
    assert.equal(call.method, 'GET')
    assert.equal(call.authorization, `Bearer ${GOOD}`)
    assert.equal(call.url.searchParams.get('format'), 'metadata')
    assert.deepEqual(call.url.searchParams.getAll('metadataHeaders'), ['From', 'Subject'])
    assert.equal(call.url.searchParams.has('raw'), false)
  }
  assert.equal(fixture.calls.length, 15)
})

test('exactly one matching message reads as 1 receipt', async () => {
  const fixture = gmail({ messages: [message('only', Date.UTC(2026, 11, 1, 10, 5, 0), '"Acme Billing" <billing@acme.test>', 'Your receipt')] })
  const result = await plugin.run({}, config(), { fetch: fixture.fetch })
  assert.equal(result.summary, '1 receipt')
  assert.deepEqual(result.rows.map(row => [row.Sender, row.Subject]), [['billing@acme.test', 'Your receipt']])
  assert.equal(fixture.calls.length, 2)
})

test('extra headers in metadata replies are neither requested nor shown', async () => {
  const at = Date.UTC(2026, 11, 18, 14, 30, 9)
  const fixture = gmail({ messages: [
    message('one', at, 'First <first@acme.test>', 'Coffee beans', { Date: 'Tue, 18 Dec 2026 14:30:09 +0000', Cc: 'accountant@acme.test', 'Message-ID': '<one@acme.test>' }),
    message('two', at - 600_000, 'second@acme.test', 'Paper cups', { Date: 'a misleading date', Cc: 'other@acme.test', 'Message-ID': '<two@acme.test>' }),
  ] })
  const result = await plugin.run({}, config(), { fetch: fixture.fetch })
  assert.equal(result.summary, '2 receipts')
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows.map(row => row.Subject), ['Coffee beans', 'Paper cups'])
  assert.ok(!JSON.stringify(result).includes('accountant'))
  assert.ok(!JSON.stringify(result).includes('misleading'))
  for (const call of fixture.calls.filter(call => call.url.pathname.startsWith(`${COLLECTION}/`))) {
    assert.equal(call.url.searchParams.get('format'), 'metadata')
    assert.deepEqual(call.url.searchParams.getAll('metadataHeaders'), ['From', 'Subject'])
  }
})

test('no matching messages makes one list request, no get, and reads as 0 receipts', async () => {
  const fixture = gmail({ messages: [] })
  const result = await plugin.run({}, config(), { fetch: fixture.fetch })
  assert.deepEqual(result, { summary: '0 receipts', rows: [] })
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].url.pathname, COLLECTION)
  assert.equal(fixture.calls[0].url.searchParams.get('q'), 'is:unread has:attachment')
  assert.equal(result.rows.length, 0)
})

test('a wrong token is refused with the exact 401 wording, without retrying or revealing it', async () => {
  const fixture = gmail({ messages: twelve(), acceptedToken: 'someone-elses-token' })
  const wrong = 'expired-test-token'
  await assert.rejects(() => plugin.run({}, config({ token: wrong }), { fetch: fixture.fetch, sleep: noSleep }), error => {
    assert.equal(error.message, 'Gmail refused the access token (HTTP 401). Check that the `token` setting under Plugins holds a current OAuth access token with the gmail.readonly scope, then try again.')
    assert.ok(!error.message.includes(wrong))
    return true
  })
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].authorization, `Bearer ${wrong}`)
})

test('a refusal while reading one message fails the whole read, with no partial rows', async () => {
  const messages = twelve().slice(0, 3)
  let gets = 0
  const fixture = gmail({
    messages,
    script: [
      undefined, // first list page passes the script slot, handled normally below
    ],
  })
  // Build a fixture whose second get is refused: wrap its fetch and count successful calls.
  const fetch = async (input, init) => {
    if (new URL(input).pathname === COLLECTION) return fixture.fetch(input, init)
    gets += 1
    if (gets === 2) return json(403, { error: { code: 403, message: 'access denied' } })
    return fixture.fetch(input, init)
  }
  await assert.rejects(() => plugin.run({}, config(), { fetch }), /Gmail refused this request \(HTTP 403: access denied\).*Nothing was listed/)
})

test('a 429 with Retry-After is waited out, then the read succeeds', async () => {
  const messages = twelve().slice(0, 2)
  const waits = []
  const fixture = gmail({
    messages,
    pageSize: 1,
    script: [() => json(429, { error: { code: 429, message: 'Too many concurrent requests' } }, { 'retry-after': '1' })],
  })
  const result = await plugin.run({}, config(), { fetch: fixture.fetch, sleep: async ms => { waits.push(ms) }, random: () => 0 })
  assert.equal(result.summary, '2 receipts')
  assert.deepEqual(waits, [1000])
  assert.equal(fixture.calls.length, 5) // one refused list, two list pages, two gets
})

test('persistent rate limiting and unavailable servers eventually report a clear error', async () => {
  const limited = gmail({ script: Array.from({ length: 4 }, () => () => json(429, { error: { code: 429, message: 'slow down' } })) })
  const waits = []
  await assert.rejects(() => plugin.run({}, config(), { fetch: limited.fetch, sleep: async ms => { waits.push(ms) }, random: () => 0 }), /still limiting requests \(HTTP 429\) after 3 retries.*Nothing was listed/)
  assert.deepEqual(waits, [500, 1000, 2000])
  for (const call of limited.calls) assert.equal(call.authorization, `Bearer ${GOOD}`)
})

test('a 404 at a bare origin falls through to the next address only for the first list', async () => {
  const messages = twelve().slice(0, 1)
  const seen = []
  const inner = gmail({ messages, pageSize: 1 })
  const fetch = async (input, init) => {
    seen.push(new URL(input).pathname)
    if (new URL(input).pathname === '/users/me/messages') return json(404, { error: { code: 404, message: 'unknown path' } })
    return inner.fetch(input, init)
  }
  const result = await plugin.run({}, config({ baseUrl: 'http://127.0.0.1:4321' }), { fetch })
  assert.equal(result.summary, '1 receipt')
  assert.deepEqual(seen, ['/users/me/messages', '/gmail/v1/users/me/messages', `/gmail/v1/users/me/messages/${messages[0].id}`])
})

test('a sender is reduced to the address and missing fields get sensible words', () => {
  assert.equal(plugin.senderAddress('"Acme Billing" <billing@acme.test>'), 'billing@acme.test')
  assert.equal(plugin.senderAddress('Acme Billing <billing@acme.test>'), 'billing@acme.test')
  assert.equal(plugin.senderAddress('<billing@acme.test>'), 'billing@acme.test')
  assert.equal(plugin.senderAddress('  billing@acme.test  '), 'billing@acme.test')
  assert.equal(plugin.senderAddress('"Last, First" <first.last@example.test>'), 'first.last@example.test')
  assert.equal(plugin.senderAddress(''), 'Unknown sender')
  assert.equal(plugin.senderAddress('Only A Display Name'), 'Unknown sender')
  assert.equal(plugin.readableSubject('  Your   receipt  '), 'Your receipt')
  assert.equal(plugin.readableSubject(''), '(No subject)')
  assert.equal(plugin.readableSubject('=?UTF-8?B?Q2Fmw6kgcmVjZWlwdA==?='), 'Café receipt')
  assert.equal(plugin.readableSubject('=?UTF-8?Q?Caf=C3=A9_receipt?='), 'Café receipt')
  assert.equal(plugin.readableSubject('=?UTF-8?Q?Caf=C3=A9?= =?UTF-8?Q?_receipt?='), 'Café receipt')
})

test('arrival comes from internalDate and is shown as readable UTC date and time', async () => {
  const at = Date.UTC(2026, 11, 19, 21, 41, 7)
  const parsed = plugin.receiptFrom({
    internalDate: String(at),
    payload: { headers: [{ name: 'from', value: 'Sender <sender@example.test>' }, { name: 'SUBJECT', value: 'Dinner' }, { name: 'Date', value: 'Mon, 1 Jan 2001 00:00:00 +0000' }] },
    snippet: 'This should never be shown',
  })
  assert.equal(parsed.arrivalMs, at)
  assert.equal(parsed.Arrived, plugin.formatArrival(at))
  assert.match(parsed.Arrived, /^Dec 19, 2026, 9:41:07 PM UTC$/)
  assert.deepEqual(plugin.toRow(parsed), { Sender: 'sender@example.test', Subject: 'Dinner', Arrived: 'Dec 19, 2026, 9:41:07 PM UTC' })
  assert.ok(!JSON.stringify(plugin.toRow(parsed)).includes('2001'))
  assert.throws(() => plugin.receiptFrom({ internalDate: 'yesterday', payload: { headers: [] } }), /without a readable arrival time.*Nothing was listed/)
  assert.deepEqual(plugin.receiptFrom({ internalDate: String(at), payload: {} }), { arrivalMs: at, Sender: 'Unknown sender', Subject: '(No subject)', Arrived: 'Dec 19, 2026, 9:41:07 PM UTC' })
  assert.throws(() => plugin.receiptFrom({ internalDate: String(at), payload: { headers: 'not a list' } }), /headers could not be read.*Nothing was listed/)
  assert.throws(() => plugin.receiptFrom({ internalDate: String(at) }), /without its headers/)
})

test('an unreadable list reply or a repeated page token fails the whole read', async () => {
  const badJson = gmail({ script: [() => new Response('not json', { status: 200 })] })
  await assert.rejects(() => plugin.run({}, config(), { fetch: badJson.fetch }), /could not be read as JSON.*Nothing was listed/)
  const badShape = gmail({ script: [() => json(200, { messages: 'not a list' })] })
  await assert.rejects(() => plugin.run({}, config(), { fetch: badShape.fetch }), /expected a list of messages.*Nothing was listed/)
  const looping = gmail({ script: [() => json(200, { messages: [{ id: 'a' }], nextPageToken: 'same' }), () => json(200, { messages: [], nextPageToken: 'same' })] })
  await assert.rejects(() => plugin.run({}, config(), { fetch: looping.fetch }), /repeated a page token.*Nothing was listed/)
})

test('the route returns the same operation as JSON and reports errors in words', async () => {
  const messages = twelve().slice(0, 2)
  const fixture = gmail({ messages })
  const call = async (cfg, method = 'POST', body = '{}') => {
    const req = Readable.from(body ? [body] : [])
    req.method = method
    return new Promise(resolve => {
      const headers = {}
      const res = { statusCode: 0, setHeader: (name, value) => { headers[name] = value }, end: text => resolve({ status: res.statusCode, headers, body: JSON.parse(text) }) }
      void plugin.handle(req, res, cfg, { fetch: fixture.fetch })
    })
  }
  const ok = await call(config())
  assert.equal(ok.status, 200)
  assert.equal(ok.headers['content-type'], 'application/json')
  assert.equal(ok.body.summary, '2 receipts')
  assert.equal(ok.body.rows.length, 2)
  const wrong = await call(config({ token: 'expired-test-token' }))
  assert.equal(wrong.status, 400)
  assert.equal(wrong.body.error, plugin.TOKEN_REFUSED)
  const get = await call(config(), 'GET', '')
  assert.equal(get.status, 405)
})
