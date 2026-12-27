import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const TOKEN = 'test-token-not-for-logs'
const config = { token: TOKEN, spreadsheetId: 'roster-full', baseUrl: 'http://sheets.test:4010/v4/spreadsheets' }
const HEADINGS = ['Name', 'Team', 'Hours', 'Rate', 'Cost', 'Notes', 'Manager']

const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})

const valuesReply = values => json({ range: "'Roster'!A1:G", majorDimension: 'ROWS', values })
const updateReply = () => json({ spreadsheetId: 'roster-full', updatedRange: "'Roster'!I1", updatedRows: 1, updatedColumns: 1, updatedCells: 1 })

function recorder(replies) {
  const calls = []
  const fetch = async (url, options) => {
    calls.push({ url, options })
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]
    const made = typeof reply === 'function' ? reply(url, options, calls.length) : reply
    if (made instanceof Error) throw made
    return made instanceof Response ? made.clone() : made
  }
  return { calls, fetch }
}

function depsFor(fetchImpl, over = {}) {
  const sleeps = []
  return {
    sleeps,
    deps: {
      fetch: fetchImpl,
      sleep: async ms => { sleeps.push(ms) },
      now: () => 1_700_000_000_000,
      random: () => 0,
      ...over,
    },
  }
}

test('settings have the documented defaults: a secret token, a blank spreadsheet ID and the real Sheets API base', () => {
  const defaults = plugin.Config({})
  assert.equal(defaults.token, '')
  assert.equal(defaults.spreadsheetId, '')
  assert.equal(defaults.baseUrl, 'https://sheets.googleapis.com/v4/spreadsheets')
  assert.deepEqual(Object.keys(defaults).sort(), ['baseUrl', 'spreadsheetId', 'token'])
})

test('the Sheets API base is normalised from the full base, /v4, an origin or a custom prefix', () => {
  assert.deepEqual(plugin.apiBases(), ['https://sheets.googleapis.com/v4/spreadsheets'])
  assert.deepEqual(plugin.apiBases({ baseUrl: 'https://sheets.googleapis.com/v4/spreadsheets/' }), ['https://sheets.googleapis.com/v4/spreadsheets'])
  assert.deepEqual(plugin.apiBases({ baseUrl: 'https://sheets.googleapis.com/v4' }), ['https://sheets.googleapis.com/v4/spreadsheets'])
  assert.deepEqual(plugin.apiBases({ baseUrl: 'https://sheets.googleapis.com/' }), ['https://sheets.googleapis.com/v4/spreadsheets'])
  assert.deepEqual(plugin.apiBases({ baseUrl: 'http://127.0.0.1:4010' }), ['http://127.0.0.1:4010/v4/spreadsheets'])
  assert.deepEqual(plugin.apiBases({ baseUrl: 'https://proxy.example.test/mock/' }), ['https://proxy.example.test/mock/v4/spreadsheets', 'https://proxy.example.test/mock'])
})

test('a bad baseUrl is refused in words before any request', async () => {
  for (const [baseUrl, pattern] of [
    ['not a url', /not a valid web address/],
    ['ftp://sheets.example.test/v4/spreadsheets', /must be an http or https/],
    ['https://user:pass@sheets.example.test/v4/spreadsheets', /must not contain a username or password/],
    ['https://sheets.example.test/v4/spreadsheets?key=1', /without a query or fragment/],
    ['https://sheets.example.test/v4/spreadsheets#x', /without a query or fragment/],
  ]) {
    const { calls, fetch } = recorder([])
    await assert.rejects(plugin.run({}, { ...config, baseUrl }, depsFor(fetch).deps), pattern)
    assert.equal(calls.length, 0)
  }
})

test('a missing token is named first, then a missing spreadsheet, and neither calls Sheets', async () => {
  const { calls, fetch } = recorder([])
  const { deps } = depsFor(fetch)
  await assert.rejects(plugin.run({}, { baseUrl: config.baseUrl }, deps), error => {
    assert.match(error.message, /No Google Sheets access token is set/)
    assert.match(error.message, /`token` setting/)
    assert.match(error.message, /under Plugins/)
    assert.doesNotMatch(error.message, /spreadsheetId/)
    assert.doesNotMatch(error.message, /\bpeople\b/i)
    return true
  })
  await assert.rejects(plugin.run({ action: 'Write total' }, { spreadsheetId: config.spreadsheetId, baseUrl: config.baseUrl }, deps), /`token` setting/)
  await assert.rejects(plugin.run({}, { token: TOKEN, baseUrl: config.baseUrl }, deps), error => {
    assert.match(error.message, /No Google Sheet is set/)
    assert.match(error.message, /`spreadsheetId` setting/)
    assert.match(error.message, /under Plugins/)
    return true
  })
  assert.equal(calls.length, 0)
})

test('the read asks for formatted values over A1:G and the write asks for USER_ENTERED at I1', () => {
  const read = plugin.readUrl('http://sheets.test:4010/v4/spreadsheets', 'sheet id')
  assert.equal(read.pathname, '/v4/spreadsheets/sheet%20id/values/Roster!A1:G')
  assert.equal(read.searchParams.get('valueRenderOption'), 'FORMATTED_VALUE')
  assert.equal(read.searchParams.get('majorDimension'), 'ROWS')
  assert.equal([...read.searchParams.keys()].length, 2)

  const write = plugin.writeUrl('http://sheets.test:4010/v4/spreadsheets', 'roster-full')
  assert.equal(write.pathname, '/v4/spreadsheets/roster-full/values/Roster!I1')
  assert.equal(write.searchParams.get('valueInputOption'), 'USER_ENTERED')
  assert.equal([...write.searchParams.keys()].length, 1)
  assert.equal(plugin.TOTAL_FORMULA, '=SUM(E2:E)')
  assert.equal(plugin.WRITE_RANGE, 'Roster!I1')
  assert.equal(plugin.DASH, '—')
})

test('a full roster keeps every formatted value exactly as Sheets returned it', () => {
  const values = [
    HEADINGS,
    ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz'],
    ['Jonas Weber', 'Engineering', '37.50', '$64.00', '$2,400.00', 'On-call rota', 'Luis Ortega'],
  ]
  const rows = plugin.parseRoster(values)
  assert.deepEqual(rows, [
    { Name: 'Maya Chen', Team: 'Design', Hours: '40', Cost: '$800.00', Manager: 'Ana Ruiz' },
    { Name: 'Jonas Weber', Team: 'Engineering', Hours: '37.50', Cost: '$2,400.00', Manager: 'Luis Ortega' },
  ])
  assert.deepEqual(Object.keys(rows[0]), ['Name', 'Team', 'Hours', 'Cost', 'Manager'])
  assert.equal(rows[0].Cost, '$800.00')
  assert.equal(rows[1].Hours, '37.50')
  assert.equal(plugin.summaryFor(rows), '2 people')
})

test('short rows are people too: a trailing missing manager is an em dash, and only a Name still counts', () => {
  const values = [
    HEADINGS,
    ['Jonas Weber', 'Engineering', '37.5', '$64.00', '$2,400.00'],
    ['Tomás Silva'],
    ['Priya Nair', 'Operations', '32', '$28.00', '$896.00', '', 'Mei Wong'],
    ['   ', '', ' ', null, '', '', '   '],
    ['Noor Hassan', 'Engineering', '40', '$55.00', '$2,200.00', '', ''],
    ['', '', '', '', '', '', 'Only a manager'],
  ]
  const rows = plugin.parseRoster(values)
  assert.equal(rows.length, 5)
  assert.equal(plugin.summaryFor(rows), '5 people')
  assert.deepEqual(rows[0], { Name: 'Jonas Weber', Team: 'Engineering', Hours: '37.5', Cost: '$2,400.00', Manager: '—' })
  assert.deepEqual(rows[1], { Name: 'Tomás Silva', Team: '', Hours: '', Cost: '', Manager: '—' })
  assert.deepEqual(rows[2], { Name: 'Priya Nair', Team: 'Operations', Hours: '32', Cost: '$896.00', Manager: 'Mei Wong' })
  assert.equal(rows[3].Manager, '—')
  assert.deepEqual(rows[4], { Name: '', Team: '', Hours: '', Cost: '', Manager: 'Only a manager' })
})

test('headings are found without regard to case or spacing, and the default positions apply when one is missing', () => {
  const reordered = plugin.parseRoster([
    [' team ', 'NAME', 'Manager', 'Cost', 'Hours'],
    ['Design', 'Maya Chen', 'Ana Ruiz', '$800.00', '40'],
  ])
  assert.deepEqual(reordered, [{ Name: 'Maya Chen', Team: 'Design', Hours: '40', Cost: '$800.00', Manager: 'Ana Ruiz' }])

  // A sheet without a heading row is read from row 1 by the tab's fixed positions: A, B, C, E, G.
  const noHeadings = plugin.parseRoster([['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Notes', 'Ana Ruiz']])
  assert.deepEqual(noHeadings, [{ Name: 'Maya Chen', Team: 'Design', Hours: '40', Cost: '$800.00', Manager: 'Ana Ruiz' }])

  // A heading this app does not recognise falls back to that column's fixed position (Cost is E).
  const customHeading = plugin.parseRoster([
    ['Name', 'Team', 'Hours', 'Rate', 'Cost (USD)', 'Notes', 'Manager'],
    ['Maya Chen', 'Design', '40', '$20.00', '$800.00', '', 'Ana Ruiz'],
  ])
  assert.equal(customHeading[0].Cost, '$800.00')
})

test('the count is singular for exactly one person and plural for zero and more', () => {
  assert.equal(plugin.countLabel(0), '0 people')
  assert.equal(plugin.countLabel(1), '1 person')
  assert.equal(plugin.countLabel(2), '2 people')
  assert.equal(plugin.countLabel(12), '12 people')
  assert.equal(plugin.summaryFor(plugin.parseRoster([HEADINGS, ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz']])), '1 person')
  assert.deepEqual(plugin.parseRoster([HEADINGS]), [])
  assert.equal(plugin.summaryFor(plugin.parseRoster([])), '0 people')
  assert.equal(plugin.summaryFor(plugin.parseRoster([HEADINGS, [], ['  ']])), '0 people')
})

test('an unexpected roster shape is refused rather than shown as a partial list', () => {
  assert.throws(() => plugin.parseRoster('not rows'), /unexpected reply/)
  assert.throws(() => plugin.parseRoster([HEADINGS, 'Maya']), /row 2 is not a list/)
  assert.throws(() => plugin.parseRoster([HEADINGS, ['Maya', { name: 'bad' }]]), /unexpected type/)
})

test('reading sends the bearer token and asks Sheets for the Roster tab', async () => {
  const fixture = [
    HEADINGS,
    ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz'],
    ['Jonas Weber', 'Engineering', '37.50', '$64.00', '$2,400.00', '', 'Luis Ortega'],
  ]
  const { calls, fetch } = recorder([valuesReply(fixture)])
  const result = await plugin.run({}, config, depsFor(fetch).deps)
  assert.equal(calls.length, 1)
  const url = new URL(calls[0].url)
  assert.equal(url.origin, 'http://sheets.test:4010')
  assert.equal(url.pathname, '/v4/spreadsheets/roster-full/values/Roster!A1:G')
  assert.equal(url.searchParams.get('valueRenderOption'), 'FORMATTED_VALUE')
  assert.equal(url.searchParams.get('majorDimension'), 'ROWS')
  assert.equal(calls[0].options.method, 'GET')
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(calls[0].options.headers.Accept, 'application/json')
  assert.equal(calls[0].options.body, undefined)
  assert.equal(result.summary, '2 people')
  assert.equal(result.rows[0].Cost, '$800.00')
  assert.equal(result.rows[1].Manager, 'Luis Ortega')
  assert.ok(!JSON.stringify(result).includes(TOKEN))
})

test('Write total sends values.update as PUT with the live formula and USER_ENTERED, and confirms only on success', async () => {
  const { calls, fetch } = recorder([valuesReply([HEADINGS]), updateReply()])
  const result = await plugin.run({ action: 'Write total' }, config, depsFor(fetch).deps)
  assert.deepEqual(result, { summary: 'Total written', notice: 'Total written' })
  assert.equal(calls.length, 2)
  const url = new URL(calls[1].url)
  assert.equal(url.pathname, '/v4/spreadsheets/roster-full/values/Roster!I1')
  assert.equal(url.searchParams.get('valueInputOption'), 'USER_ENTERED')
  assert.equal([...url.searchParams.keys()].length, 1)
  assert.equal(calls[1].options.method, 'PUT')
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(calls[1].options.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].options.body), { values: [['=SUM(E2:E)']] })
})

test('an unknown action is refused before any request, and an empty action reads', async () => {
  const { calls, fetch } = recorder([valuesReply([HEADINGS, ['Maya Chen']])])
  const { deps } = depsFor(fetch)
  await assert.rejects(plugin.run({ action: 'Explode' }, config, deps), /is not one of/)
  assert.equal(calls.length, 0)
  const result = await plugin.run({ action: '' }, config, deps)
  assert.equal(result.summary, '1 person')
  assert.equal(calls.length, 1)
})

test('a refused token, forbidden access, bad request or other status is explained without rows or a confirmation', async () => {
  const cases = [
    [401, { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED', errors: [{ reason: 'authError' }] } }, /refused the access token \(HTTP 401\)/, /`token` setting/],
    [403, { error: { code: 403, message: 'The caller does not have permission', status: 'PERMISSION_DENIED', errors: [{ reason: 'forbidden' }] } }, /refused access \(HTTP 403/, /`token` setting/],
    [400, { error: { code: 400, message: 'Unable to parse range: Roster!A1:G', status: 'INVALID_ARGUMENT', errors: [{ reason: 'badRequest' }] } }, /rejected the request \(HTTP 400: Unable to parse range/, /Roster/],
    [418, { error: { code: 418, message: 'teapot' } }, /answered with HTTP 418/, /Try again/],
  ]
  for (const [status, body, pattern, guidance] of cases) {
    const { calls, fetch } = recorder([json(body, status)])
    await assert.rejects(plugin.run({}, config, depsFor(fetch).deps), error => {
      assert.match(error.message, pattern)
      assert.match(error.message, /No rows were loaded/)
      assert.match(error.message, guidance)
      assert.doesNotMatch(error.message, /\bpeople\b|\bperson\b/)
      assert.doesNotMatch(error.message, /Total written/)
      return true
    })
    assert.equal(calls.length, 1, `HTTP ${status} is permanent and must not be retried`)
  }
})

test('a write failure never reports the confirmation and names the setting to check', async () => {
  const { calls, fetch } = recorder([valuesReply([HEADINGS]), json({ error: { code: 401, message: 'Invalid Credentials' } }, 401)])
  await assert.rejects(plugin.run({ action: 'Write total' }, config, depsFor(fetch).deps), error => {
    assert.match(error.message, /refused the access token \(HTTP 401\)/)
    assert.match(error.message, /`token` setting/)
    assert.match(error.message, /total was not written/i)
    assert.doesNotMatch(error.message, /Total written/)
    return true
  })
  assert.equal(calls.length, 2)
})

test('a custom base prefix falls through to the next path only on 404, and a missing spreadsheet is reported', async () => {
  const fixture = [HEADINGS, ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz']]
  const prefixed = { ...config, baseUrl: 'http://sheets.test:4010/mock' }
  const first = recorder([json({ error: { code: 404, message: 'Not Found' } }, 404), valuesReply(fixture)])
  const result = await plugin.run({}, prefixed, depsFor(first.fetch).deps)
  assert.equal(result.summary, '1 person')
  assert.equal(first.calls.length, 2)
  assert.equal(new URL(first.calls[0].url).pathname, '/mock/v4/spreadsheets/roster-full/values/Roster!A1:G')
  assert.equal(new URL(first.calls[1].url).pathname, '/mock/roster-full/values/Roster!A1:G')

  const missing = recorder([json({ error: { code: 404, message: 'Requested entity was not found.' } }, 404)])
  await assert.rejects(plugin.run({}, config, depsFor(missing.fetch).deps), error => {
    assert.match(error.message, /could not find that spreadsheet or endpoint \(HTTP 404\)/)
    assert.match(error.message, /`spreadsheetId`, `baseUrl` and `token` settings/)
    assert.match(error.message, /No rows were loaded/)
    return true
  })
  assert.equal(missing.calls.length, 1)
})

test('a write can also fall through a custom prefix on 404', async () => {
  const { calls, fetch } = recorder([json({ error: { code: 404 } }, 404), valuesReply([HEADINGS]), updateReply()])
  const result = await plugin.run({ action: 'Write total' }, { ...config, baseUrl: 'http://sheets.test:4010/mock' }, depsFor(fetch).deps)
  assert.equal(result.notice, 'Total written')
  assert.equal(calls.length, 3)
  assert.equal(calls[2].options.method, 'PUT')
  assert.equal(new URL(calls[2].url).pathname, '/mock/roster-full/values/Roster!I1')
})

test('429 and temporary server failures are retried with bounded backoff; Retry-After is honoured', async () => {
  const fixture = [HEADINGS, ['Maya Chen']]
  const recovered = recorder([json({ error: { code: 429, message: 'Quota exceeded' } }, 429, { 'retry-after': '0' }), valuesReply(fixture)])
  const recovery = depsFor(recovered.fetch)
  const result = await plugin.run({}, config, recovery.deps)
  assert.equal(result.summary, '1 person')
  assert.equal(recovered.calls.length, 2)
  assert.deepEqual(recovery.sleeps, [0])

  const exhausted = recorder([json({ error: { code: 503, message: 'The service is currently unavailable.' } }, 503)])
  const wait = depsFor(exhausted.fetch)
  await assert.rejects(plugin.run({}, config, wait.deps), /still unavailable \(HTTP 503\) after 3 retries/)
  assert.equal(exhausted.calls.length, 4)
  assert.deepEqual(wait.sleeps, [500, 1000, 2000])

  const tooLong = recorder([json({ error: { code: 429, message: 'Slow down' } }, 429, { 'retry-after': '120' })])
  const longWait = depsFor(tooLong.fetch)
  await assert.rejects(plugin.run({}, config, longWait.deps), /asked us to wait 120 seconds/)
  assert.equal(tooLong.calls.length, 1)
  assert.deepEqual(longWait.sleeps, [])
})

test('rate-limit reasons are recognised only on 429 or a quota-shaped 403', () => {
  assert.equal(plugin.isRateLimited(429), true)
  assert.equal(plugin.isRateLimited(503), false)
  assert.equal(plugin.isRateLimited(403, ['rateLimitExceeded']), true)
  assert.equal(plugin.isRateLimited(403, ['userRateLimitExceeded']), true)
  assert.equal(plugin.isRateLimited(403, [], 'RESOURCE_EXHAUSTED'), true)
  assert.equal(plugin.isRateLimited(403, ['forbidden']), false)
  assert.equal(plugin.isRateLimited(401, ['rateLimitExceeded']), false)
})

test('a rate-limit-shaped 403 is waited out, while a network failure is reported after bounded retries', async () => {
  const fixture = [HEADINGS, ['Maya Chen']]
  const limited = recorder([json({ error: { code: 403, message: 'Rate limit exceeded', errors: [{ reason: 'rateLimitExceeded' }] } }, 403), valuesReply(fixture)])
  const retry = depsFor(limited.fetch)
  assert.equal((await plugin.run({}, config, retry.deps)).summary, '1 person')
  assert.equal(limited.calls.length, 2)
  assert.deepEqual(retry.sleeps, [500])

  const down = recorder([new TypeError('fetch failed')])
  const network = depsFor(down.fetch)
  await assert.rejects(plugin.run({}, config, network.deps), error => {
    assert.match(error.message, /Could not reach Google Sheets at http:\/\/sheets\.test:4010/)
    assert.match(error.message, /`baseUrl` setting/)
    assert.match(error.message, /No rows were loaded/)
    return true
  })
  assert.equal(down.calls.length, 4)
  assert.deepEqual(network.sleeps, [500, 1000, 2000])
})

test('unreadable replies are errors, and a server error message never repeats the token', async () => {
  const garbage = recorder([new Response('not json', { status: 200 })])
  await assert.rejects(plugin.run({}, config, depsFor(garbage.fetch).deps), /could not be read as JSON\. No rows were loaded/)
  const wrongShape = recorder([json({ values: 'not rows' })])
  await assert.rejects(plugin.run({}, config, depsFor(wrongShape.fetch).deps), /expected a list of rows/)
  const unclearWrite = recorder([valuesReply([HEADINGS]), new Response('not json', { status: 200 })])
  await assert.rejects(plugin.run({ action: 'Write total' }, config, depsFor(unclearWrite.fetch).deps), error => {
    assert.match(error.message, /may or may not have reached cell I1/)
    assert.doesNotMatch(error.message, /Total written/)
    return true
  })
  const leaky = recorder([json({ error: { code: 403, message: `Access denied for token ${TOKEN}` } }, 403)])
  await assert.rejects(plugin.run({}, config, depsFor(leaky.fetch).deps), error => {
    assert.match(error.message, /Access denied for token \[redacted\]/)
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
})

test('the tool answer is the count followed by one line per person, or the confirmation alone', async () => {
  const { fetch } = recorder([valuesReply([HEADINGS, ['Maya Chen', 'Design', '40', '$20.00', '$800.00', '', 'Ana Ruiz'], ['Tomás Silva']])])
  const result = await plugin.run({}, config, depsFor(fetch).deps)
  assert.equal(plugin.agentText(result), [
    '2 people',
    'Maya Chen — Team: Design — Hours: 40 — Cost: $800.00 — Manager: Ana Ruiz',
    'Tomás Silva — Team:  — Hours:  — Cost:  — Manager: —',
  ].join('\n'))
  assert.equal(plugin.agentText({ summary: 'Total written', notice: 'Total written' }), 'Total written')
})

test('the route gives the screen the same answer as the operation and a readable reason on failure', async () => {
  const call = async (method, body, cfg = config, deps = {}) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, cfg, deps)
    return res
  }
  const { fetch } = recorder([valuesReply([HEADINGS, ['Maya Chen']]), valuesReply([HEADINGS]), updateReply()])
  const { deps } = depsFor(fetch)
  const ok = await call('POST', JSON.stringify({}), config, deps)
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['content-type'], 'application/json')
  assert.deepEqual(ok.body, { summary: '1 person', rows: [{ Name: 'Maya Chen', Team: '', Hours: '', Cost: '', Manager: '—' }] })
  const wrote = await call('POST', JSON.stringify({ action: 'Write total' }), config, deps)
  assert.equal(wrote.statusCode, 200)
  assert.deepEqual(wrote.body, { summary: 'Total written', notice: 'Total written' })

  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  const notObject = await call('POST', '[]')
  assert.equal(notObject.statusCode, 400)
  assert.match(notObject.body.error, /Send a JSON object/)
  const wrongAction = await call('POST', JSON.stringify({ action: 'Explode' }))
  assert.equal(wrongAction.statusCode, 400)
  assert.match(wrongAction.body.error, /is not one of/)
  const get = await call('GET', '')
  assert.equal(get.statusCode, 405)
  assert.match(get.body.error, /use POST/)

  const noToken = recorder([])
  const refused = await call('POST', '{}', { baseUrl: config.baseUrl, spreadsheetId: config.spreadsheetId }, depsFor(noToken.fetch).deps)
  assert.equal(refused.statusCode, 400)
  assert.match(refused.body.error, /`token` setting/)
  assert.equal(noToken.calls.length, 0)
})

test('the plugin registers roster_run and its route, and the tool refuses a missing token without a request', async () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx, { token: '', spreadsheetId: 'roster-full', baseUrl: config.baseUrl })
  assert.deepEqual(tools.map(t => t.name), ['roster_run'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(routes[0].kind, 'exact')
  assert.match(tools[0].description, /Roster tab/)
  assert.match(tools[0].description, /Write total/)
  await assert.rejects(tools[0].execute({}), /`token` setting/)
})

test('Write total refuses a moved Cost column and requires confirmation of exactly I1', async () => {
  const moved = recorder([valuesReply([['Team', 'Name', 'Manager', 'Cost', 'Hours']])])
  await assert.rejects(plugin.writeTotal(config, depsFor(moved.fetch).deps), /Cost heading in column E/)
  assert.deepEqual(moved.calls.map(c => c.options.method), ['GET'])
  for (const reply of [{ updatedRange: 'Roster!I1', updatedCells: 0 }, { updatedRange: 'Roster!I2', updatedCells: 1 }]) {
    const { fetch } = recorder([valuesReply([HEADINGS]), json(reply)])
    await assert.rejects(plugin.writeTotal(config, depsFor(fetch).deps), /did not confirm/)
  }
})
