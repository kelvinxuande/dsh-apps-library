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

const EMAIL = 'reviewer@example.com'
const TOKEN = 'test-api-token'
const BASE = 'http://127.0.0.1:4010'
const AUTH = 'Basic cmV2aWV3ZXJAZXhhbXBsZS5jb206dGVzdC1hcGktdG9rZW4='
const CONFIG = { email: EMAIL, apiToken: TOKEN, baseUrl: BASE }

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers })
const rawIssue = (n, fields = {}, extra = {}) => ({
  id: String(10000 + n),
  key: `HSP-${n}`,
  self: `${BASE}/rest/api/3/issue/${10000 + n}`,
  fields: {
    summary: `Summary for issue ${n}`,
    status: { name: 'In Progress' },
    assignee: { displayName: 'Ada Lovelace' },
    created: new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString(),
    ...fields,
  },
  ...extra,
})
const recorder = handler => {
  const calls = []
  const fetch = async (url, init) => {
    const call = { url, init, body: init?.body ? JSON.parse(init.body) : undefined }
    calls.push(call)
    return handler(calls.length - 1, call)
  }
  return { fetch, calls }
}
const noSleep = () => { const waits = []; return { waits, sleep: async ms => { waits.push(ms) } } }

function applyTo(credentials = store(), config = plugin.Config({})) {
  const tools = []
  const routes = []
  const ctx = {
    provide,
    get: ctxWith(credentials).get,
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx, config)
  return { tools, routes, credentials }
}

test('apply registers both tools, the credential route and the jira service with the planned operations', () => {
  const { tools, routes } = applyTo()
  assert.deepEqual(tools.map(t => t.name), ['jira_search_issues', 'jira_add_comment'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(plugin.ROUTE, '/jira/credential')
  assert.equal(plugin.CREDENTIAL, 'JIRA_API_TOKEN')
  assert.equal(plugin.SERVICE, 'jira')
  assert.equal(typeof provided.jira.readIssues, 'function')
  assert.equal(typeof provided.jira.addComment, 'function')
  assert.equal(plugin.Config({}).baseUrl, 'https://your-domain.atlassian.net')
  assert.equal(plugin.Config({}).email, '')
})

test('the token saved in the form wins over a trial setting, a setting is the fallback, and neither is ever echoed', async () => {
  const credentials = store()
  const config = plugin.Config({})
  assert.equal(await plugin.keyOf(ctxWith(credentials), config), undefined)
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ apiToken: 'trial-token' })), 'trial-token', 'a trial setting is used when nothing is saved yet')
  credentials.kept.set(plugin.CREDENTIAL, 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), config), 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ apiToken: 'trial-token' })), 'saved-token', 'replacing the saved token takes effect over a trial setting')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ apiToken: '   ' })), 'saved-token', 'a blank trial setting falls back to the saved token')
  assert.equal(await plugin.keyOf(ctxWith(store()), plugin.Config({ apiToken: '   ' })), undefined)
})

test('missing email or token is refused before any network request and names the setting', async () => {
  const never = async () => { throw new Error('the network must not be called') }
  await assert.rejects(plugin.searchIssues({ email: '', apiToken: TOKEN }, undefined, { fetch: never }), error => /`email`/.test(error.message) && /Jira connector/.test(error.message))
  await assert.rejects(plugin.searchIssues({ email: EMAIL, apiToken: '' }, undefined, { fetch: never }), error => /`apiToken`/.test(error.message) && /Plugins/.test(error.message))
  await assert.rejects(plugin.searchIssues({}, undefined, { fetch: never }), error => /`email`/.test(error.message) && /`apiToken`/.test(error.message))
  await assert.rejects(plugin.addComment({ email: EMAIL, apiToken: '' }, 'HSP-137', 'Checked at review', { fetch: never }), /No API token is saved/)
  await assert.rejects(plugin.addComment({ email: '', apiToken: TOKEN }, 'HSP-137', 'Checked at review', { fetch: never }), /`email`/)
  assert.throws(() => plugin.credentialsOf({ email: 'a@example.com', apiToken: 'bad\ntoken' }), /`apiToken`/)
})

test('HTTP basic authentication is base64 of the UTF-8 email:token pair', () => {
  assert.equal(plugin.basicAuth(EMAIL, TOKEN), AUTH)
  const unicode = plugin.basicAuth('josé@example.com', 'tök3n')
  assert.equal(unicode, 'Basic ' + Buffer.from('josé@example.com:tök3n', 'utf8').toString('base64'))
  assert.notEqual(unicode, 'Basic ' + Buffer.from('josé@example.com:tök3n', 'latin1').toString('base64'))
})

test('baseUrl defaults, drops trailing slashes, keeps a path prefix, and rejects unsafe forms', () => {
  assert.equal(plugin.resolveBaseUrl(undefined), 'https://your-domain.atlassian.net')
  assert.equal(plugin.resolveBaseUrl(''), 'https://your-domain.atlassian.net')
  assert.equal(plugin.resolveBaseUrl('https://example.atlassian.net///'), 'https://example.atlassian.net')
  assert.equal(plugin.resolveBaseUrl('http://127.0.0.1:4010/jira-test/'), 'http://127.0.0.1:4010/jira-test')
  for (const bad of ['not a url', 'ftp://example.test', 'https://user:pass@example.test', 'https://example.test/?x=1', 'https://example.test/#frag']) {
    assert.throws(() => plugin.resolveBaseUrl(bad), /`baseUrl`/)
  }
})

test('search sends the documented body and headers, follows every opaque token, and sorts newest first', async () => {
  const pages = [
    { issues: [rawIssue(1), rawIssue(2), rawIssue(3, { assignee: null })], isLast: false, nextPageToken: 'opaque-p2' },
    // A deliberately short middle page that still names another page.
    { issues: [rawIssue(4)], isLast: false, nextPageToken: 'opaque-p3' },
    { issues: [rawIssue(5, { assignee: { displayName: 'Grace Hopper' }, status: { name: 'Done' } })], isLast: true },
  ]
  const { fetch, calls } = recorder(i => json(200, pages[i]))
  const result = await plugin.searchIssues({ ...CONFIG, baseUrl: BASE + '/prefix/' }, undefined, { fetch })
  assert.equal(result.count, 5)
  assert.deepEqual(result.issues.map(i => i.key), ['HSP-5', 'HSP-4', 'HSP-3', 'HSP-2', 'HSP-1'])
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, BASE + '/prefix/rest/api/3/search/jql')
  for (const call of calls) {
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.headers.Authorization, AUTH)
    assert.equal(call.init.headers['Content-Type'], 'application/json')
    assert.deepEqual(call.body.fields, ['summary', 'status', 'assignee', 'created'])
    assert.equal(call.body.maxResults, 100)
    assert.equal(call.body.jql, 'project = HSP ORDER BY created DESC')
  }
  assert.equal('nextPageToken' in calls[0].body, false, 'the first request never carries a token')
  assert.equal(calls[1].body.nextPageToken, 'opaque-p2')
  assert.equal(calls[2].body.nextPageToken, 'opaque-p3')
  const unassigned = result.issues.find(i => i.key === 'HSP-3')
  assert.equal(unassigned.assignee, 'Unassigned')
  assert.equal(unassigned.status, 'In Progress')
  assert.equal(unassigned.summary, 'Summary for issue 3')
  assert.equal(unassigned.created, rawIssue(3).fields.created)
  assert.equal(unassigned.link, BASE + '/prefix/browse/HSP-3')
  assert.equal(result.issues.find(i => i.key === 'HSP-5').assignee, 'Grace Hopper')
  assert.equal(result.issues.find(i => i.key === 'HSP-5').status, 'Done')
})

test('a custom JQL is sent unchanged; blank uses the HSP default; a non-string is refused', async () => {
  const { fetch, calls } = recorder(() => json(200, { issues: [] }))
  const empty = await plugin.searchIssues(CONFIG, 'project = HSP AND status = "In Progress" ORDER BY created DESC', { fetch })
  assert.deepEqual(empty, { count: 0, issues: [] })
  assert.equal(calls[0].body.jql, 'project = HSP AND status = "In Progress" ORDER BY created DESC')
  await plugin.searchIssues(CONFIG, '   ', { fetch })
  assert.equal(calls[1].body.jql, 'project = HSP ORDER BY created DESC')
  await assert.rejects(plugin.searchIssues(CONFIG, { project: 'HSP' }, { fetch }), /must be a string/)
  assert.equal(calls.length, 2)
})

test('equal creation times are ordered deterministically by issue number, then key', async () => {
  const at = '2026-12-01T00:00:00.000Z'
  const { fetch } = recorder(() => json(200, { issues: [rawIssue(9, { created: at }), rawIssue(10, { created: at }), rawIssue(2, { created: at }), rawIssue(137, { created: '2026-12-02T00:00:00.000Z' })] }))
  const result = await plugin.searchIssues(CONFIG, undefined, { fetch })
  assert.deepEqual(result.issues.map(i => i.key), ['HSP-137', 'HSP-10', 'HSP-9', 'HSP-2'])
})

test('a 429 with Retry-After seconds is waited out and the identical request repeated', async () => {
  let n = 0
  const { fetch, calls } = recorder(() => (++n === 1 ? json(429, { errorMessages: ['Rate limit exceeded'] }, { 'retry-after': '1' }) : json(200, { issues: [rawIssue(1)] })))
  const { waits, sleep } = noSleep()
  const result = await plugin.searchIssues(CONFIG, undefined, { fetch, sleep })
  assert.equal(result.count, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(waits, [1000])
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(calls[0].url, calls[1].url)
  assert.equal(calls[0].init.headers.Authorization, calls[1].init.headers.Authorization)
})

test('a 429 without a hint backs off 1, 2 then 4 seconds and stops after three retries', async () => {
  const retry = recorder(() => { throw new Error('unused') })
  let n = 0
  const succeed = recorder(() => (++n < 4 ? new Response('', { status: 429 }) : json(200, { issues: [rawIssue(1)] })))
  const a = noSleep()
  assert.equal((await plugin.searchIssues(CONFIG, undefined, { fetch: succeed.fetch, sleep: a.sleep })).count, 1)
  assert.deepEqual(a.waits, [1000, 2000, 4000])
  assert.equal(succeed.calls.length, 4)
  const always = recorder(() => new Response('', { status: 429 }))
  const b = noSleep()
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: always.fetch, sleep: b.sleep }), error => /still rate limiting/.test(error.message) && /after 3 retries/.test(error.message) && /Nothing was returned/.test(error.message))
  assert.deepEqual(b.waits, [1000, 2000, 4000])
  assert.equal(always.calls.length, 4)
  assert.equal(retry.calls.length, 0)
})

test('Retry-After HTTP dates are understood and a long wait is reported instead of slept', async () => {
  const now = Date.UTC(2026, 11, 20, 12, 0, 0)
  assert.equal(plugin.retryAfterSeconds('1', now), 1)
  assert.equal(plugin.retryAfterSeconds('0', now), 0)
  assert.equal(plugin.retryAfterSeconds(new Date(now + 5000).toUTCString(), now), 5)
  assert.equal(plugin.retryAfterSeconds(new Date(now - 5000).toUTCString(), now), 0)
  assert.equal(plugin.retryAfterSeconds('', now), undefined)
  assert.equal(plugin.retryAfterSeconds('soon', now), undefined)
  assert.equal(plugin.retryAfterSeconds('-2', now), undefined)

  let n = 0
  const dated = recorder(() => (++n === 1 ? json(429, { errorMessages: ['slow down'] }, { 'retry-after': new Date(now + 5000).toUTCString() }) : json(200, { issues: [] })))
  const a = noSleep()
  await plugin.searchIssues(CONFIG, undefined, { fetch: dated.fetch, sleep: a.sleep, now: () => now })
  assert.deepEqual(a.waits, [5000])

  const long = recorder(() => json(429, { errorMessages: ['quota spent'] }, { 'retry-after': '3600' }))
  const b = noSleep()
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: long.fetch, sleep: b.sleep }), error => /wait 3600 seconds/.test(error.message) && /longer than the 60-second limit/.test(error.message))
  assert.deepEqual(b.waits, [])
  assert.equal(long.calls.length, 1)
})

test('a 503 naming a wait is retried; a 503 without one is reported without retrying', async () => {
  let n = 0
  const named = recorder(() => (++n === 1 ? json(503, { errorMessages: ['Service temporarily unavailable'] }, { 'retry-after': '2' }) : json(200, { issues: [rawIssue(1)] })))
  const a = noSleep()
  assert.equal((await plugin.searchIssues(CONFIG, undefined, { fetch: named.fetch, sleep: a.sleep })).count, 1)
  assert.deepEqual(a.waits, [2000])
  assert.equal(named.calls.length, 2)

  const unnamed = recorder(() => json(503, { errorMessages: ['Service temporarily unavailable'] }))
  const b = noSleep()
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: unnamed.fetch, sleep: b.sleep }), error => /HTTP 503/.test(error.message) && /Service temporarily unavailable/.test(error.message))
  assert.deepEqual(b.waits, [])
  assert.equal(unnamed.calls.length, 1)
})

test('a rate-limited second page is retried with the same nextPageToken and the read still returns every issue', async () => {
  let limited = false
  const { fetch, calls } = recorder((_i, call) => {
    if (call.body.nextPageToken === undefined) return json(200, { issues: [rawIssue(1)], nextPageToken: 'p2' })
    if (call.body.nextPageToken === 'p2') {
      if (!limited) { limited = true; return json(429, { errorMessages: ['Too many requests'] }, { 'retry-after': '1' }) }
      return json(200, { issues: [rawIssue(2)], nextPageToken: 'p3' })
    }
    return json(200, { issues: [rawIssue(3)] })
  })
  const { waits, sleep } = noSleep()
  const result = await plugin.searchIssues(CONFIG, undefined, { fetch, sleep })
  assert.deepEqual(result.issues.map(i => i.key), ['HSP-3', 'HSP-2', 'HSP-1'])
  assert.deepEqual(waits, [1000])
  assert.deepEqual(calls.map(c => c.body.nextPageToken), [undefined, 'p2', 'p2', 'p3'])
  assert.equal(calls[1].init.body, calls[2].init.body)
})

test('a repeated or malformed nextPageToken stops the read with an error', async () => {
  const repeated = recorder((_i, call) => (call.body.nextPageToken === undefined ? json(200, { issues: [rawIssue(1)], nextPageToken: 'p2' }) : json(200, { issues: [rawIssue(2)], nextPageToken: 'p2' })))
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: repeated.fetch }), /repeated a nextPageToken/)
  assert.equal(repeated.calls.length, 2)
  for (const bad of [42, '', '   ', {}, true]) {
    const malformed = recorder(() => json(200, { issues: [rawIssue(1)], nextPageToken: bad }))
    await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: malformed.fetch }), /malformed nextPageToken/)
    assert.equal(malformed.calls.length, 1)
  }
})

test('malformed replies and a failed later page fail the whole read, never returning a partial list', async () => {
  for (const reply of [json(200, { issues: 'nope' }), json(200, null), new Response('<html>oops</html>', { status: 200 })]) {
    const { fetch } = recorder(() => reply)
    await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch }), /unexpected search reply|could not be read/)
  }
  const { fetch } = recorder((_i, call) => (call.body.nextPageToken === undefined ? json(200, { issues: [rawIssue(1)], nextPageToken: 'p2' }) : json(500, { errorMessages: ['Internal error'] })))
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch }), error => /HTTP 500/.test(error.message) && /Internal error/.test(error.message))
  const badItem = recorder(() => json(200, { issues: [rawIssue(1), { key: 'HSP-2', fields: { summary: 'no created' } }] }))
  await assert.rejects(plugin.searchIssues(CONFIG, undefined, { fetch: badItem.fetch }), /without a readable creation time/)
})

test('a 401 is reported as refused credentials naming email and API token, without echoing the secret', async () => {
  const secret = 'super-secret-token-value'
  const { fetch, calls } = recorder(() => json(401, { errorMessages: ['Client must be authenticated to access this resource.', `bad token ${secret}`], errors: {} }))
  await assert.rejects(plugin.searchIssues({ email: EMAIL, apiToken: secret, baseUrl: BASE }, undefined, { fetch }), error => {
    assert.match(error.message, /Jira refused the credentials \(HTTP 401\)/)
    assert.match(error.message, /email and API token/)
    assert.match(error.message, /Jira connector under Plugins/)
    assert.match(error.message, /Client must be authenticated/)
    assert.equal(error.message.includes(secret), false)
    assert.equal(error.status, 401)
    return true
  })
  assert.equal(calls.length, 1)
})

test('invalid searches, network failures and server errors are readable and never leak the token', async () => {
  const secret = 'another-secret-token'
  const bad = recorder(() => json(400, { errorMessages: ['The value provided for the JQL is invalid.'], errors: {} }))
  await assert.rejects(plugin.searchIssues({ ...CONFIG, apiToken: secret }, 'nonsense', { fetch: bad.fetch }), error => /rejected the search as invalid \(HTTP 400\)/.test(error.message) && /JQL is invalid/.test(error.message) && !error.message.includes(secret))
  const down = recorder(() => { throw new TypeError(`fetch failed for ${secret}`) })
  const { sleep, waits } = noSleep()
  await assert.rejects(plugin.searchIssues({ ...CONFIG, apiToken: secret }, undefined, { fetch: down.fetch, sleep }), error => /Could not reach Jira/.test(error.message) && /`baseUrl`/.test(error.message) && !error.message.includes(secret))
  assert.deepEqual(waits, [])
  assert.equal(down.calls.length, 1, 'network failures are not replayed automatically')
})

test('addComment posts an ADF document to the encoded issue key and returns the created comment', async () => {
  const { fetch, calls } = recorder(() => json(201, { id: '10042', self: `${BASE}/rest/api/3/issue/1000137/comment/10042`, body: {} }))
  const result = await plugin.addComment({ ...CONFIG, baseUrl: BASE + '/prefix/' }, 'HSP-137', 'Checked at review', { fetch })
  assert.deepEqual(result, { id: '10042', issueKey: 'HSP-137', text: 'Checked at review', message: 'Comment added to HSP-137.' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, BASE + '/prefix/rest/api/3/issue/HSP-137/comment')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.Authorization, AUTH)
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
  assert.equal(typeof calls[0].body.body, 'object')
  assert.deepEqual(calls[0].body, {
    body: { version: 1, type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Checked at review' }] }] },
  })
  assert.equal(plugin.commentDocument('Checked at review').version, 1)
  assert.equal(plugin.commentDocument('Checked at review').type, 'doc')
})

test('addComment validates its key and text before any request', async () => {
  const never = async () => { throw new Error('the network must not be called') }
  await assert.rejects(plugin.addComment(CONFIG, '', 'Checked at review', { fetch: never }), /issue key/)
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137/comment', 'Checked at review', { fetch: never }), /issue key/)
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', '', { fetch: never }), /must not be empty/)
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', '   \n ', { fetch: never }), /must not be empty/)
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', 42, { fetch: never }), /must not be empty/)
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', 'bad\u0000text', { fetch: never }), /control characters/)
})

test('addComment explains 401, 400, 404, 413 and unexpected statuses in words', async () => {
  const cases = [
    [401, { errorMessages: ['Client must be authenticated to access this resource.'], errors: {} }, /Jira refused the credentials \(HTTP 401\).*email and API token/s],
    [400, { errorMessages: ['Comment body is not valid'], errors: {} }, /rejected the comment as invalid \(HTTP 400\).*Comment body is not valid/s],
    [404, { errorMessages: ['Issue Does Not Exist'], errors: {} }, /could not find issue HSP-999.*no permission to comment.*HTTP 404.*Issue Does Not Exist/s],
    [413, { errorMessages: ['Comment limit reached'], errors: {} }, /comment limit was reached \(HTTP 413\).*Comment limit reached/s],
    [500, { errorMessages: ['boom'], errors: {} }, /HTTP 500.*boom/],
  ]
  for (const [status, body, pattern] of cases) {
    const { fetch, calls } = recorder(() => json(status, body))
    await assert.rejects(plugin.addComment(CONFIG, 'HSP-999', 'Checked at review', { fetch }), error => {
      assert.match(error.message, pattern)
      assert.equal(error.status, status)
      assert.equal(error.message.includes(TOKEN), false)
      return true
    })
    assert.equal(calls.length, 1)
  }
  const unexpected = recorder(() => json(200, { id: '1' }))
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', 'Checked at review', { fetch: unexpected.fetch }), /instead of 201/)
})

test('a rate-limited comment is retried with the same ADF body; an ambiguous network failure is not', async () => {
  let n = 0
  const { fetch, calls } = recorder(() => (++n === 1 ? json(429, { errorMessages: ['Too many requests'] }, { 'retry-after': '2' }) : json(201, { id: '77' })))
  const { waits, sleep } = noSleep()
  const result = await plugin.addComment(CONFIG, 'HSP-137', 'Checked at review', { fetch, sleep })
  assert.equal(result.id, '77')
  assert.deepEqual(waits, [2000])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(calls[0].init.method, 'POST')

  const ambiguous = recorder(() => { throw new TypeError('socket hang up') })
  const b = noSleep()
  await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', 'Checked at review', { fetch: ambiguous.fetch, sleep: b.sleep }), error => /Could not reach Jira/.test(error.message) && /may not have been posted/.test(error.message))
  assert.equal(ambiguous.calls.length, 1)
  assert.deepEqual(b.waits, [])
})

test('a 503 on a comment is never retried, with or without Retry-After, and asks the caller to reconcile the issue first', async () => {
  const cases = [
    ['a named wait', { 'retry-after': '2' }],
    ['no wait hint', {}],
    ['a zero wait', { 'retry-after': '0' }],
    ['a wait longer than the limit', { 'retry-after': '3600' }],
    ['an HTTP-date wait', { 'retry-after': 'Sun, 27 Dec 2026 18:30:00 GMT' }],
  ]
  for (const [label, headers] of cases) {
    const { fetch, calls } = recorder(() => json(503, {
      errorMessages: ['Service temporarily unavailable while saving the comment'],
      errors: { comment: 'The comment may already be stored' },
    }, headers))
    const { waits, sleep } = noSleep()
    await assert.rejects(plugin.addComment(CONFIG, 'HSP-137', 'Checked at review', { fetch, sleep }), error => {
      assert.equal(error instanceof plugin.JiraError, true, label)
      assert.equal(error.name, 'JiraError', label)
      assert.equal(error.status, 503, label)
      assert.match(error.message, /Jira answered HTTP 503 while adding a comment to HSP-137\./, label)
      assert.match(error.message, /may or may not have been posted/, label)
      assert.match(error.message, /check the issue/, label)
      assert.match(error.message, /reconcile/, label)
      assert.match(error.message, /before trying again/, label)
      assert.match(error.message, /posted twice/, label)
      assert.ok(error.message.includes('Jira said: Service temporarily unavailable while saving the comment comment: The comment may already be stored'), `${label}: ${error.message}`)
      assert.equal(error.message.includes('was not posted'), false, label)
      assert.equal(error.message.includes(TOKEN), false, label)
      return true
    })
    assert.equal(calls.length, 1, `${label}: the POST must be sent exactly once`)
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].url, BASE + '/rest/api/3/issue/HSP-137/comment')
    assert.deepEqual(waits, [], `${label}: nothing may be slept or retried`)
  }
})

test('the service reads the saved token at each call and uses the same operations as the tools', async () => {
  const credentials = store()
  credentials.kept.set(plugin.CREDENTIAL, 'first-saved-token')
  const { fetch, calls } = recorder((_i, call) => {
    if (call.url.endsWith('/search/jql')) return json(200, { issues: [rawIssue(137, { created: '2026-12-18T12:00:00.000Z', status: { name: 'Blocked' }, assignee: null })] })
    return json(201, { id: '501' })
  })
  const service = plugin.serviceFor(ctxWith(credentials), { email: EMAIL, baseUrl: BASE }, { fetch })
  const read = await service.readIssues({ jql: 'project = HSP ORDER BY created DESC' })
  assert.equal(read.count, 1)
  assert.equal(read.issues[0].key, 'HSP-137')
  assert.equal(read.issues[0].assignee, 'Unassigned')
  assert.equal(read.issues[0].status, 'Blocked')
  assert.equal(read.issues[0].link, BASE + '/browse/HSP-137')
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + Buffer.from(`${EMAIL}:first-saved-token`).toString('base64'))

  credentials.kept.set(plugin.CREDENTIAL, 'rotated-token')
  const written = await service.addComment('HSP-137', 'Checked at review')
  assert.equal(written.message, 'Comment added to HSP-137.')
  assert.equal(calls[1].init.headers.Authorization, 'Basic ' + Buffer.from(`${EMAIL}:rotated-token`).toString('base64'))
  assert.equal(calls[1].body.body.content[0].content[0].text, 'Checked at review')
})

test('the registered native tools execute both operations and render readable results', async () => {
  const credentials = store()
  credentials.kept.set(plugin.CREDENTIAL, TOKEN)
  const originalFetch = globalThis.fetch
  const { fetch, calls } = recorder((_i, call) => {
    if (call.url.endsWith('/search/jql')) return json(200, { issues: [rawIssue(137, { created: '2026-12-18T12:00:00.000Z', status: { name: 'Blocked' }, assignee: null }), rawIssue(136, { created: '2026-12-17T12:00:00.000Z', summary: 'Second issue' })] })
    return json(201, { id: '9001' })
  })
  globalThis.fetch = fetch
  try {
    const { tools } = applyTo(credentials, plugin.Config({ email: EMAIL, baseUrl: BASE }))
    const found = await tools[0].execute({})
    assert.equal(found.count, 2)
    const rendered = tools[0].output.render({}, found)[0].text
    assert.match(rendered, /^2 issues in project HSP, newest first\./)
    assert.match(rendered, /- HSP-137: Summary for issue 137 \[Blocked\] — Unassigned — http:\/\/127\.0\.0\.1:4010\/browse\/HSP-137/)
    assert.match(rendered, /- HSP-136: Second issue \[In Progress\] — Ada Lovelace/)
    const added = await tools[1].execute({ issueKey: 'HSP-137', text: 'Checked at review' })
    assert.equal(added.id, '9001')
    assert.deepEqual(tools[1].output.render({}, added), [{ type: 'text', text: 'Comment added to HSP-137.' }])
    assert.equal(calls.length, 2)
    assert.equal(calls[1].init.headers.Authorization, AUTH)
    assert.equal(calls[1].body.body.content[0].content[0].text, 'Checked at review')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('the form route saves, reports and removes the token and never returns it', async () => {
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
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415, 'a form of another origin cannot save a token')
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(credentials.kept.size, 0)
})
