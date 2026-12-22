import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const provided = {}
const provide = (name, value) => { provided[name] = value; return () => {} }
const store = () => {
  const kept = new Map()
  return { kept, resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined, describe: async ref => ({ configured: kept.has(ref), writable: true }), set: async (ref, value) => { kept.set(ref, value) }, unset: async ref => { kept.delete(ref) } }
}
const ctxWith = credentials => ({ get: name => name === 'credentials' ? credentials : undefined })

const EMAIL = 'release.bot@example.com'
const TOKEN = 'test-confluence-token-1234'
const BASE = 'https://example.atlassian.net/wiki'
const AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`, 'utf8').toString('base64')
const SPACE = '4242'
const CONFIG = { email: EMAIL, apiToken: TOKEN, baseUrl: BASE, spaceId: SPACE }
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers })
const rawPage = (n, extra = {}) => ({
  id: String(10000 + n), status: 'current', title: `Page ${n}`, spaceId: SPACE,
  _links: { webui: `/spaces/ENG/pages/${10000 + n}/Page-${n}` }, ...extra,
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
    provide, get: ctxWith(credentials).get,
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx, config)
  return { tools, routes, credentials }
}

test('apply registers the three planned tools, the credential route and the confluence service', () => {
  const { tools, routes } = applyTo()
  assert.deepEqual(tools.map(t => t.name), ['confluence_list_pages', 'confluence_get_page', 'confluence_create_page'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(plugin.ROUTE, '/confluence/credential')
  assert.equal(plugin.CREDENTIAL, 'CONFLUENCE_API_TOKEN')
  assert.equal(plugin.SERVICE, 'confluence')
  for (const op of ['listPages', 'getPage', 'createPage']) assert.equal(typeof provided.confluence[op], 'function')
  const defaults = plugin.Config({})
  assert.equal(defaults.baseUrl, 'https://your-domain.atlassian.net/wiki')
  assert.equal(defaults.spaceId, '')
  assert.equal(defaults.email, '')
  assert.equal(defaults.apiToken, '')
  assert.equal(plugin.DRAFT_BODY, '<p>Drafted by Release Notes</p>')
})

test('the saved token wins over a trial setting, the setting is the fallback, and neither is echoed', async () => {
  const credentials = store()
  const config = plugin.Config({ apiToken: 'trial-token' })
  assert.equal(await plugin.keyOf(ctxWith(credentials), config), 'trial-token')
  credentials.kept.set(plugin.CREDENTIAL, 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), config), 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), 'saved-token')
  assert.equal(await plugin.keyOf(ctxWith(store()), plugin.Config({})), undefined)
})

test('missing credentials, an invalid site address and a non-numeric space are refused before any request', async () => {
  const never = async () => { throw new Error('the network must not be called') }
  await assert.rejects(plugin.listPages({ ...CONFIG, email: '' }, { fetch: never }), /needs the account email/)
  await assert.rejects(plugin.listPages({ ...CONFIG, apiToken: '' }, { fetch: never }), /No API token is saved/)
  await assert.rejects(plugin.listPages({ ...CONFIG, email: '', apiToken: '' }, { fetch: never }), /missing its account email and API token/)
  await assert.rejects(plugin.listPages({ ...CONFIG, apiToken: 'bad\ntoken' }, { fetch: never }), /contains a line break/)
  await assert.rejects(plugin.listPages({ ...CONFIG, baseUrl: 'ftp://example.test' }, { fetch: never }), /http or https/)
  await assert.rejects(plugin.listPages({ ...CONFIG, baseUrl: 'not a url' }, { fetch: never }), /not a valid web address/)
  await assert.rejects(plugin.listPages({ ...CONFIG, baseUrl: 'https://u:p@example.test/wiki' }, { fetch: never }), /must not contain a username or password/)
  await assert.rejects(plugin.listPages({ ...CONFIG, spaceId: '' }, { fetch: never }), /numeric id.*spaceId/s)
  await assert.rejects(plugin.listPages({ ...CONFIG, spaceId: 'ENG' }, { fetch: never }), /space key is not accepted/)
  await assert.rejects(plugin.getPage(CONFIG, 'not-an-id', { fetch: never }), /numeric id/)
  await assert.rejects(plugin.createPage(CONFIG, '   ', { fetch: never }), /title is required/)
})

test('every request carries HTTP Basic built from email and apiToken, pre-emptively and UTF-8 encoded', async () => {
  const email = 'josé@example.com'
  const token = 'tøken-✓'
  const expected = 'Basic ' + Buffer.from(`${email}:${token}`, 'utf8').toString('base64')
  assert.equal(plugin.basicAuth(email, token), expected)
  const { fetch, calls } = recorder(() => json(200, { results: [], _links: {} }))
  assert.deepEqual(await plugin.listPages({ ...CONFIG, email, apiToken: token }, { fetch }), { count: 0, pages: [] })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers.Authorization, expected)
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.headers.Accept, 'application/json')
})

test('baseUrl accepts a /wiki site address, a bare origin or the full API prefix and always calls /wiki/api/v2', async () => {
  for (const baseUrl of ['https://example.atlassian.net/wiki/', 'https://example.atlassian.net', 'https://example.atlassian.net/wiki/api/v2']) {
    const { fetch, calls } = recorder(() => json(200, { results: [], _links: { base: 'https://example.atlassian.net/wiki' } }))
    await plugin.listPages({ ...CONFIG, baseUrl }, { fetch })
    assert.equal(calls[0].url, 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?limit=250')
    assert.equal(plugin.apiBaseFor(baseUrl), 'https://example.atlassian.net/wiki/api/v2')
  }
  assert.equal(plugin.apiBaseFor('http://127.0.0.1:4010'), 'http://127.0.0.1:4010/wiki/api/v2')
  assert.equal(plugin.apiBaseFor('http://127.0.0.1:4010/confluence/wiki'), 'http://127.0.0.1:4010/confluence/wiki/api/v2')
})

test('listPages follows relative cursors to the last page, counts every row and builds working web links', async () => {
  const all = Array.from({ length: 12 }, (_, i) => rawPage(i + 1))
  const { fetch, calls } = recorder((_i, call) => {
    const url = new URL(call.url)
    assert.equal(url.origin + url.pathname, 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages')
    const start = Number(url.searchParams.get('cursor') ?? 0)
    const end = Math.min(start + 5, all.length)
    const next = end < all.length ? `/wiki/api/v2/spaces/4242/pages?cursor=${end}&limit=250` : undefined
    return json(200, { results: all.slice(start, end), _links: { base: 'https://example.atlassian.net/wiki', ...(next ? { next } : {}) } })
  })
  const result = await plugin.listPages(CONFIG, { fetch })
  assert.equal(result.count, 12)
  assert.equal(result.pages.length, 12)
  assert.deepEqual(result.pages[0], { id: '10001', title: 'Page 1', link: 'https://example.atlassian.net/wiki/spaces/ENG/pages/10001/Page-1' })
  assert.equal(result.pages[11].title, 'Page 12')
  assert.equal(result.pages[11].link, 'https://example.atlassian.net/wiki/spaces/ENG/pages/10012/Page-12')
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?limit=250')
  assert.equal(calls[1].url, 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=5&limit=250')
  assert.equal(calls[2].url, 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=10&limit=250')
  for (const call of calls) assert.equal(call.init.headers.Authorization, AUTH)
})

test('one visible page is returned as one row with its title and link', async () => {
  const { fetch } = recorder(() => json(200, { results: [rawPage(7)], _links: { base: 'https://example.atlassian.net/wiki' } }))
  const result = await plugin.listPages(CONFIG, { fetch })
  assert.equal(result.count, 1)
  assert.equal(result.pages[0].title, 'Page 7')
  assert.match(result.pages[0].link, /^https:\/\/example\.atlassian\.net\/wiki\/spaces\/ENG\/pages\/10007\/Page-7$/)
})

test('page links handle absolute webui, relative webui, a root base and prefixes already present', () => {
  assert.equal(plugin.pageLinkOf('/spaces/ENG/pages/1/Title', 'https://x.atlassian.net/wiki'), 'https://x.atlassian.net/wiki/spaces/ENG/pages/1/Title')
  assert.equal(plugin.pageLinkOf('/wiki/spaces/ENG/pages/1/Title', 'https://x.atlassian.net/wiki'), 'https://x.atlassian.net/wiki/spaces/ENG/pages/1/Title')
  assert.equal(plugin.pageLinkOf('spaces/ENG/pages/1/Title', 'https://x.atlassian.net/wiki'), 'https://x.atlassian.net/wiki/spaces/ENG/pages/1/Title')
  assert.equal(plugin.pageLinkOf('https://x.atlassian.net/wiki/spaces/ENG/pages/1/Title', 'https://x.atlassian.net/wiki'), 'https://x.atlassian.net/wiki/spaces/ENG/pages/1/Title')
  assert.equal(plugin.pageLinkOf('/spaces/ENG/pages/1/Title', 'http://127.0.0.1:4010'), 'http://127.0.0.1:4010/spaces/ENG/pages/1/Title')
})

test('resolveNext keeps opaque cursors, accepts API-relative links, and refuses another origin', () => {
  const apiBase = 'https://example.atlassian.net/wiki/api/v2'
  const currentUrl = apiBase + '/spaces/4242/pages?limit=250'
  assert.equal(plugin.resolveNext('/wiki/api/v2/spaces/4242/pages?cursor=abc%2B123', { currentUrl, apiBase }), 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=abc%2B123')
  assert.equal(plugin.resolveNext('/spaces/4242/pages?cursor=next', { currentUrl, apiBase }), 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=next')
  assert.equal(plugin.resolveNext('?cursor=fromcurrent', { currentUrl, apiBase }), 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=fromcurrent')
  assert.equal(plugin.resolveNext('https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=absolute', { currentUrl, apiBase }), 'https://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=absolute')
  assert.throws(() => plugin.resolveNext('https://evil.example/steal', { currentUrl, apiBase }), /another site/)
  assert.throws(() => plugin.resolveNext('//evil.example/steal', { currentUrl, apiBase }), /another site/)
  assert.throws(() => plugin.resolveNext('http://example.atlassian.net/wiki/api/v2/spaces/4242/pages?cursor=downgrade', { currentUrl, apiBase }), /another site/)
  assert.throws(() => plugin.resolveNext('#nothing', { currentUrl, apiBase }), /not a valid URL/)
})

test('a failed, malformed or looping later page fails the whole read and returns no partial list', async () => {
  const first = () => json(200, { results: [rawPage(1), rawPage(2)], _links: { base: 'https://example.atlassian.net/wiki', next: '/wiki/api/v2/spaces/4242/pages?cursor=second' } })
  const cases = [
    [() => json(500, { message: 'server exploded' }), /HTTP 500.*server exploded/],
    [() => json(200, { results: [rawPage(3), { id: '4', title: '' }] }), /missing its id or title/],
    [() => json(200, { results: [{ id: '3', title: 'No link' }] }), /no usable web link/],
    [() => json(200, { nope: [] }), /no results list/],
    [() => json(200, 'not an object'), /no results list/],
    [() => new Response('<html>bad gateway</html>', { status: 200 }), /no results list/],
    [() => json(200, { results: [], _links: { next: '/wiki/api/v2/spaces/4242/pages?cursor=second' } }), /repeated a cursor/],
    [() => json(200, { results: [], _links: { next: 'https://evil.example/next' } }), /another site/],
  ]
  for (const [second, pattern] of cases) {
    const { fetch, calls } = recorder(i => i === 0 ? first() : second())
    await assert.rejects(plugin.listPages(CONFIG, { fetch }), pattern)
    assert.equal(calls.length, 2)
  }
  // A next link equal to the address already read is also a loop.
  const loop = recorder(() => json(200, { results: [], _links: { next: '/wiki/api/v2/spaces/4242/pages?limit=250' } }))
  await assert.rejects(plugin.listPages(CONFIG, { fetch: loop.fetch }), /repeated a cursor/)
  assert.equal(loop.calls.length, 1)
})

test('getPage asks for body-format=storage by name and returns the storage XHTML body verbatim', async () => {
  const html = '<p>Release <strong>notes</strong> &amp; more</p>'
  const { fetch, calls } = recorder(() => json(200, { id: '987', title: 'Release notes', status: 'current', body: { storage: { representation: 'storage', value: html } }, _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/987/Release-notes' } }))
  const result = await plugin.getPage(CONFIG, '987', { fetch })
  assert.deepEqual(result, { id: '987', title: 'Release notes', link: 'https://example.atlassian.net/wiki/spaces/ENG/pages/987/Release-notes', format: 'storage', body: html })
  assert.equal(calls.length, 1)
  const url = new URL(calls[0].url)
  assert.equal(url.origin + url.pathname, 'https://example.atlassian.net/wiki/api/v2/pages/987')
  assert.deepEqual([...url.searchParams], [['body-format', 'storage']])
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.headers.Authorization, AUTH)
})

test('getPage fails clearly when the answer has no storage body', async () => {
  for (const body of [{}, { body: {} }, { body: { view: { representation: 'view', value: '<p>wrong format</p>' } } }, { body: { storage: { representation: 'storage' } } }]) {
    const { fetch } = recorder(() => json(200, { id: '987', title: 'No body', ...body }))
    await assert.rejects(plugin.getPage(CONFIG, '987', { fetch }), /without its storage-format body/)
  }
})

test('createPage posts the numeric space id, title and one storage paragraph and returns Published plus the title', async () => {
  const { fetch, calls } = recorder(() => json(200, { id: '5555', title: 'Roadmap 2027', status: 'current', spaceId: SPACE, body: { storage: { representation: 'storage', value: plugin.DRAFT_BODY } }, _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/5555/Roadmap-2027' } }))
  const result = await plugin.createPage({ ...CONFIG, spaceId: '4242', title: undefined }, '  Roadmap 2027  ', { fetch })
  assert.deepEqual(result, { id: '5555', title: 'Roadmap 2027', link: 'https://example.atlassian.net/wiki/spaces/ENG/pages/5555/Roadmap-2027', status: 'current', message: 'Published Roadmap 2027' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://example.atlassian.net/wiki/api/v2/pages')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.Authorization, AUTH)
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
  assert.deepEqual(calls[0].body, { spaceId: '4242', status: 'current', title: 'Roadmap 2027', body: { representation: 'storage', value: '<p>Drafted by Release Notes</p>' } })
  assert.equal(calls[0].body.body.representation, 'storage')
  assert.equal(calls[0].body.body.value, '<p>Drafted by Release Notes</p>')
  // The body is XHTML storage, never Markdown or a hash heading.
  assert.equal(calls[0].body.body.value.includes('#'), false)
  assert.equal(calls[0].body.body.value.includes('*'), false)
})

test('createPage refuses a non-numeric space and keeps numeric space ids as strings', async () => {
  const { fetch, calls } = recorder(() => json(200, { id: '1', title: 'Valid', status: 'current' }))
  await assert.rejects(plugin.createPage({ ...CONFIG, spaceId: 'ENG' }, 'Valid', { fetch }), /spaceId.*numeric id/)
  assert.equal(calls.length, 0)
  const result = await plugin.createPage({ ...CONFIG, spaceId: 4242 }, 'Valid', { fetch })
  assert.equal(calls[0].body.spaceId, '4242')
  assert.equal(result.message, 'Published Valid')
})

test('401 names email and apiToken settings, carries status 401, and never echoes the token or its basic-auth encoding', async () => {
  const credentials = store()
  credentials.kept.set(plugin.CREDENTIAL, 'wrong-secret-token')
  const auth = Buffer.from(`${EMAIL}:wrong-secret-token`, 'utf8').toString('base64')
  const { fetch } = recorder(() => json(401, { message: `Unauthorized for wrong-secret-token and ${auth}`, code: 'UNAUTHORIZED' }))
  const service = plugin.serviceFor(ctxWith(credentials), { email: EMAIL, baseUrl: BASE, spaceId: SPACE }, { fetch })
  for (const call of [() => service.listPages(), () => service.getPage('987'), () => service.createPage('Roadmap 2027')]) {
    await assert.rejects(call(), error => {
      assert.equal(error.status, 401)
      assert.match(error.message, /refused the credentials \(HTTP 401\)/)
      assert.match(error.message, /`email` setting/)
      assert.match(error.message, /`apiToken`/)
      assert.match(error.message, /API token/)
      assert.equal(error.message.includes('wrong-secret-token'), false)
      assert.equal(error.message.includes(auth), false)
      assert.match(error.message, /\[redacted\]/)
      return true
    })
  }
})

test('other HTTP failures are readable and keep their status without exposing the token', async () => {
  const cases = [
    ['listPages', 400, { message: 'Invalid space id' }, /rejected the request as invalid \(HTTP 400\).*Invalid space id/],
    ['listPages', 403, { message: 'Not permitted' }, /denied permission.*HTTP 403.*Not permitted/],
    ['listPages', 404, { message: 'Space not found' }, /could not find space 4242.*HTTP 404.*Space not found/],
    ['getPage', 404, { message: 'Page not found' }, /could not find page 987.*HTTP 404.*Page not found/],
    ['createPage', 413, { message: 'Request entity too large' }, /too large \(HTTP 413\).*Request entity too large/],
    ['createPage', 500, { message: `boom ${TOKEN}` }, /HTTP 500.*boom \[redacted\]/],
  ]
  for (const [op, status, body, pattern] of cases) {
    const { fetch } = recorder(() => json(status, body))
    const run = op === 'listPages' ? plugin.listPages(CONFIG, { fetch }) : op === 'getPage' ? plugin.getPage(CONFIG, '987', { fetch }) : plugin.createPage(CONFIG, 'Roadmap 2027', { fetch })
    await assert.rejects(run, error => {
      assert.match(error.message, pattern)
      assert.equal(error.status, status)
      assert.equal(error.message.includes(TOKEN), false)
      return true
    })
  }
})

test('Retry-After accepts seconds and HTTP dates and ignores unusable values', () => {
  assert.equal(plugin.retryAfterSeconds('2'), 2)
  assert.equal(plugin.retryAfterSeconds('0'), 0)
  assert.equal(plugin.retryAfterSeconds('1.5'), 1.5)
  assert.equal(plugin.retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT', Date.parse('2026-10-21T07:27:58.500Z')), 1.5)
  assert.equal(plugin.retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT', Date.parse('2026-10-21T07:29:00Z')), 0)
  assert.equal(plugin.retryAfterSeconds(undefined), undefined)
  assert.equal(plugin.retryAfterSeconds('soon'), undefined)
  assert.equal(plugin.retryAfterSeconds('-2'), undefined)
})

test('a rate-limited read waits as asked, repeats the identical request, and gives up within bounds', async () => {
  let n = 0
  const { fetch, calls } = recorder(() => (++n < 3 ? json(429, { message: 'Slow down' }, { 'retry-after': '2' }) : json(200, { results: [rawPage(1)], _links: { base: 'https://example.atlassian.net/wiki' } })))
  const { waits, sleep } = noSleep()
  const result = await plugin.listPages(CONFIG, { fetch, sleep })
  assert.equal(result.count, 1)
  assert.deepEqual(waits, [2000, 2000])
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, calls[1].url)
  assert.equal(calls[1].url, calls[2].url)
  assert.equal(calls[0].init.method, 'GET')

  let always = 0
  const limited = recorder(() => { always++; return json(429, { message: 'Still too fast' }) })
  const backoff = noSleep()
  await assert.rejects(plugin.listPages(CONFIG, { fetch: limited.fetch, sleep: backoff.sleep }), error => {
    assert.equal(error.status, 429)
    assert.match(error.message, /still rate limiting requests \(HTTP 429\) after 3 retries/)
    return true
  })
  assert.equal(limited.calls.length, 4)
  assert.deepEqual(backoff.waits, [1000, 2000, 4000])

  const long = recorder(() => json(429, {}, { 'retry-after': '61' }))
  const never = noSleep()
  await assert.rejects(plugin.listPages(CONFIG, { fetch: long.fetch, sleep: never.sleep }), /wait 61 seconds.*longer than the 60-second limit/)
  assert.equal(long.calls.length, 1)
  assert.deepEqual(never.waits, [])
})

test('a 503 is retried only with Retry-After, and a 429 on a later cursor page repeats that cursor', async () => {
  let n = 0
  const transient = recorder(() => (++n === 1 ? json(503, { message: 'Try again' }, { 'retry-after': '1' }) : json(200, { results: [], _links: {} })))
  const a = noSleep()
  await plugin.listPages(CONFIG, { fetch: transient.fetch, sleep: a.sleep })
  assert.deepEqual(a.waits, [1000])
  assert.equal(transient.calls.length, 2)

  const plain = recorder(() => json(503, { message: 'Unavailable' }))
  const b = noSleep()
  await assert.rejects(plugin.listPages(CONFIG, { fetch: plain.fetch, sleep: b.sleep }), error => error.status === 503 && /Unavailable/.test(error.message))
  assert.equal(plain.calls.length, 1)
  assert.deepEqual(b.waits, [])

  let m = 0
  const second = recorder((_i, call) => {
    if (new URL(call.url).searchParams.get('cursor') !== 'later') return json(200, { results: [rawPage(1)], _links: { base: 'https://example.atlassian.net/wiki', next: '/wiki/api/v2/spaces/4242/pages?cursor=later' } })
    m++
    return m === 1 ? json(429, { message: 'Slow down' }, { 'retry-after': '0' }) : json(200, { results: [rawPage(2)], _links: { base: 'https://example.atlassian.net/wiki' } })
  })
  const c = noSleep()
  const result = await plugin.listPages(CONFIG, { fetch: second.fetch, sleep: c.sleep })
  assert.equal(result.count, 2)
  assert.equal(second.calls.length, 3)
  assert.equal(second.calls[1].url, second.calls[2].url)
  assert.match(second.calls[1].url, /cursor=later/)
})

test('a 429 refusal on create is retried with the identical POST, but an ambiguous network failure is not', async () => {
  let n = 0
  const { fetch, calls } = recorder(() => (++n === 1 ? json(429, { message: 'Too many requests' }, { 'retry-after': '2' }) : json(200, { id: '5555', title: 'Roadmap 2027', status: 'current', _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/5555/Roadmap-2027' } })))
  const { waits, sleep } = noSleep()
  const result = await plugin.createPage(CONFIG, 'Roadmap 2027', { fetch, sleep })
  assert.equal(result.message, 'Published Roadmap 2027')
  assert.deepEqual(waits, [2000])
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.body, calls[1].init.body)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[1].init.headers.Authorization, AUTH)

  const ambiguous = recorder(() => { throw new TypeError('socket hang up') })
  const b = noSleep()
  await assert.rejects(plugin.createPage(CONFIG, 'Roadmap 2027', { fetch: ambiguous.fetch, sleep: b.sleep }), error => /Could not reach Confluence/.test(error.message) && /may or may not have been published/.test(error.message) && /not be retried|check Confluence before trying again/.test(error.message))
  assert.equal(ambiguous.calls.length, 1)
  assert.deepEqual(b.waits, [])
})

test('the service reads the saved token again at each call and uses the same operations as the tools', async () => {
  const credentials = store()
  credentials.kept.set(plugin.CREDENTIAL, 'first-saved-token')
  const { fetch, calls } = recorder((_i, call) => {
    if (call.init.method === 'POST') return json(200, { id: '5555', title: 'Roadmap 2027', status: 'current', _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/5555/Roadmap-2027' } })
    if (call.url.includes('/pages/987')) return json(200, { id: '987', title: 'Release notes', body: { storage: { representation: 'storage', value: '<p>Hello <em>there</em></p>' } }, _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/987/Release-notes' } })
    return json(200, { results: [rawPage(1)], _links: { base: 'https://example.atlassian.net/wiki' } })
  })
  const service = plugin.serviceFor(ctxWith(credentials), { email: EMAIL, apiToken: 'trial-fallback', baseUrl: BASE, spaceId: SPACE }, { fetch })
  const listed = await service.listPages()
  assert.equal(listed.count, 1)
  assert.equal(listed.pages[0].title, 'Page 1')
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + Buffer.from(`${EMAIL}:first-saved-token`).toString('base64'))
  credentials.kept.set(plugin.CREDENTIAL, 'rotated-token')
  const page = await service.getPage('987')
  assert.equal(page.body, '<p>Hello <em>there</em></p>')
  assert.equal(page.format, 'storage')
  assert.equal(calls[1].init.headers.Authorization, 'Basic ' + Buffer.from(`${EMAIL}:rotated-token`).toString('base64'))
  const made = await service.createPage('Roadmap 2027')
  assert.equal(made.message, 'Published Roadmap 2027')
  assert.equal(calls[2].init.headers.Authorization, 'Basic ' + Buffer.from(`${EMAIL}:rotated-token`).toString('base64'))
  assert.equal(calls[2].body.body.value, '<p>Drafted by Release Notes</p>')
})

test('the registered native tools execute all three operations and render readable results', async () => {
  const credentials = store()
  credentials.kept.set(plugin.CREDENTIAL, TOKEN)
  const originalFetch = globalThis.fetch
  const { fetch, calls } = recorder((_i, call) => {
    if (call.init.method === 'POST') return json(200, { id: '5555', title: 'Roadmap 2027', status: 'current', _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/5555/Roadmap-2027' } })
    if (call.url.includes('/pages/987')) return json(200, { id: '987', title: 'Release notes', body: { storage: { representation: 'storage', value: '<p>Release <strong>notes</strong></p>' } }, _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/987/Release-notes' } })
    return json(200, { results: [rawPage(1), rawPage(2)], _links: { base: 'https://example.atlassian.net/wiki' } })
  })
  globalThis.fetch = fetch
  try {
    const { tools } = applyTo(credentials, plugin.Config({ email: EMAIL, baseUrl: BASE, spaceId: SPACE }))
    const listed = await tools[0].execute({})
    assert.equal(listed.count, 2)
    const listedText = tools[0].output.render({}, listed)[0].text
    assert.match(listedText, /^2 pages in the configured Confluence space\./)
    assert.match(listedText, /- Page 1 — https:\/\/example\.atlassian\.net\/wiki\/spaces\/ENG\/pages\/10001\/Page-1/)
    const page = await tools[1].execute({ pageId: '987' })
    assert.equal(page.body, '<p>Release <strong>notes</strong></p>')
    const pageText = tools[1].output.render({}, page)[0].text
    assert.match(pageText, /Release notes/)
    assert.match(pageText, /storage format/)
    assert.ok(pageText.includes('<p>Release <strong>notes</strong></p>'))
    const made = await tools[2].execute({ title: 'Roadmap 2027' })
    assert.equal(made.message, 'Published Roadmap 2027')
    assert.deepEqual(tools[2].output.render({}, made), [{ type: 'text', text: 'Published Roadmap 2027' }])
    assert.equal(calls.length, 3)
    assert.equal(calls[0].init.headers.Authorization, AUTH)
    assert.equal(calls[2].body.body.value, '<p>Drafted by Release Notes</p>')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('the form route saves, reports and removes the API token and never returns it', async () => {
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
