import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../index.js'

const TOKEN = 'unit-test-dropbox-token'
const SAMPLE = new URL('./notes.txt', import.meta.url)

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
const fileEntry = (name, size, extra = {}) => ({ '.tag': 'file', name, size, id: 'id:' + name, path_display: '/' + name, ...extra })
const folderEntry = (name, extra = {}) => ({ '.tag': 'folder', name, id: 'id:' + name, path_display: '/' + name, ...extra })
const uploaded = (name, size, folder = '/Intake') => ({ '.tag': 'file', name, size, id: 'id:uploaded', rev: 'abc123', path_display: (folder === '' ? '' : folder) + '/' + name })

const provided = {}
const tools = []
const routes = []
const credentials = (initial = {}) => {
  const kept = new Map(Object.entries(initial))
  return { kept, resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined, describe: async ref => ({ configured: kept.has(ref), writable: true }), set: async (ref, value) => { kept.set(ref, value) }, unset: async ref => { kept.delete(ref) } }
}
const ctxFor = (store, extra = {}) => ({
  provide: (name, value) => { provided[name] = value; return () => {} },
  get: name => name === 'credentials' ? store : undefined,
  tools: { register: tool => { tools.push(tool); return () => {} } },
  effect: start => start(),
  inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
  ...extra,
})

test('the settings default to the real Dropbox hosts and keep token as a secret trial override', () => {
  const config = plugin.Config({})
  assert.equal(config.token, '')
  assert.equal(config.apiBaseUrl, 'https://api.dropboxapi.com')
  assert.equal(config.contentBaseUrl, 'https://content.dropboxapi.com')
  assert.equal(plugin.MAX_UPLOAD_BYTES, 157_286_400)
  assert.equal(plugin.CREDENTIAL, 'DROPBOX_ACCESS_TOKEN')
  assert.equal(plugin.MAX_RETRIES, 5)
})

test('apply registers the service, both tools and the credential route, and nothing is sent without a token', async () => {
  provided.dropbox = undefined
  tools.length = 0
  routes.length = 0
  const store = credentials()
  plugin.apply(ctxFor(store), plugin.Config({}))
  assert.deepEqual(tools.map(tool => tool.name), ['dropbox_list_folder', 'dropbox_upload_file'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
  assert.equal(typeof provided.dropbox.listFolder, 'function')
  assert.equal(typeof provided.dropbox.uploadFile, 'function')
  assert.equal(await plugin.keyOf(ctxFor(store), plugin.Config({})), undefined)
  await assert.rejects(provided.dropbox.listFolder('/Intake'), error => error.message === plugin.NO_TOKEN)
  await assert.rejects(provided.dropbox.uploadFile({ name: 'notes.txt', bytes: Buffer.from('x'), folder: '/Intake' }), error => error.message === plugin.NO_TOKEN)
})

test('keyOf prefers a trial token and otherwise reads the saved credential each time', async () => {
  const store = credentials({ [plugin.CREDENTIAL]: 'saved-one' })
  const ctx = ctxFor(store)
  assert.equal(await plugin.keyOf(ctx, plugin.Config({})), 'saved-one')
  assert.equal(await plugin.keyOf(ctx, plugin.Config({ token: ' trial-token ' })), 'trial-token')
  store.kept.set(plugin.CREDENTIAL, 'saved-two')
  assert.equal(await plugin.keyOf(ctx, plugin.Config({})), 'saved-two')
  assert.equal(await plugin.keyOf({ get: () => undefined }, plugin.Config({})), undefined)
})

test('a missing, blank, non-string or multi-line token is refused before any request', () => {
  for (const token of [undefined, null, '', '   ', Promise.resolve('token'), 123]) {
    assert.throws(() => plugin.requireToken(token), error => error.message === plugin.NO_TOKEN && /Plugins/.test(error.message) && /Save token/.test(error.message))
  }
  assert.equal(plugin.requireToken('  abc  '), 'abc')
  assert.throws(() => plugin.requireToken('abc\r\nX-Evil: 1'), /contains a line break/)
  assert.throws(() => plugin.requireToken('abc\ndef'), /contains a line break/)
})

test('folder paths normalize with the root as the empty string', () => {
  for (const root of [undefined, null, '', '   ', '/', '///', '  /  ']) assert.equal(plugin.normalizeFolder(root), '')
  assert.equal(plugin.normalizeFolder('Intake'), '/Intake')
  assert.equal(plugin.normalizeFolder('/Intake'), '/Intake')
  assert.equal(plugin.normalizeFolder(' /Intake/ '), '/Intake')
  assert.equal(plugin.normalizeFolder('//Intake//'), '/Intake')
  assert.equal(plugin.normalizeFolder('/Missing Folder'), '/Missing Folder')
  assert.equal(plugin.normalizeFolder('/Team/Intake'), '/Team/Intake')
  assert.throws(() => plugin.normalizeFolder(42), /must be text/)
})

test('base URLs are normalized and unsafe or malformed bases are refused', () => {
  assert.equal(plugin.normalizeBaseUrl(undefined, plugin.DEFAULT_API_BASE_URL), 'https://api.dropboxapi.com')
  assert.equal(plugin.normalizeBaseUrl('', plugin.DEFAULT_CONTENT_BASE_URL), 'https://content.dropboxapi.com')
  assert.equal(plugin.normalizeBaseUrl('http://127.0.0.1:43128/', plugin.DEFAULT_API_BASE_URL), 'http://127.0.0.1:43128')
  assert.equal(plugin.normalizeBaseUrl('http://127.0.0.1:43128/content///', plugin.DEFAULT_CONTENT_BASE_URL), 'http://127.0.0.1:43128/content')
  for (const bad of ['ftp://example.test', 'not a url', 'file:///tmp/socket', 'https://user:pass@example.test', 'https://example.test/?x=1', 'https://example.test/#frag']) {
    assert.throws(() => plugin.normalizeBaseUrl(bad, plugin.DEFAULT_API_BASE_URL, 'apiBaseUrl setting'), /apiBaseUrl setting/)
  }
})

test('encodeApiArg emits ASCII-only JSON that parses back exactly, escaping non-ASCII and 0x7F as \\uXXXX', () => {
  const arg = { path: '/Intake/café-日本-😀-\u007f.txt', mode: 'add', autorename: false }
  const encoded = plugin.encodeApiArg(arg)
  assert.ok([...encoded].every(character => character.charCodeAt(0) <= 0x7e))
  assert.deepEqual(JSON.parse(encoded), arg)
  assert.ok(encoded.includes('\\u00e9'))
  assert.ok(encoded.includes('\\u65e5'))
  assert.ok(encoded.includes('\\u007f'))
  assert.ok(encoded.includes('\\ud83d'))
  assert.equal(plugin.encodeApiArg({ path: '/Intake/notes.txt', mode: 'add', autorename: true }), '{"path":"/Intake/notes.txt","mode":"add","autorename":true}')
})

test('upload names and remote paths accept valid names and refuse unsafe ones', () => {
  assert.equal(plugin.uploadFileName('notes.txt'), 'notes.txt')
  assert.equal(plugin.uploadFileName('  notes.txt  '), 'notes.txt')
  assert.equal(plugin.uploadFileName(' quarterly report (2).pdf '), 'quarterly report (2).pdf')
  for (const bad of ['', '   ', '.', '..', 42, undefined]) assert.throws(() => plugin.uploadFileName(bad), /needs a (?:real )?(?:file )?name/)
  for (const bad of ['a/b.txt', 'a\\b.txt', 'a\u0000b', 'a\nb', 'a\u007fb']) assert.throws(() => plugin.uploadFileName(bad), /cannot contain slashes or control characters/)
  assert.equal(plugin.remotePath('', 'notes.txt'), '/notes.txt')
  assert.equal(plugin.remotePath('/', 'notes.txt'), '/notes.txt')
  assert.equal(plugin.remotePath('/Intake', 'notes.txt'), '/Intake/notes.txt')
  assert.equal(plugin.remotePath(' Intake/ ', 'notes.txt'), '/Intake/notes.txt')
})

test('listFolder uses POST JSON on the api base and follows every cursor page with only the cursor', async () => {
  const calls = []
  const replies = [
    { entries: [fileEntry('welcome.txt', 128), folderEntry('Processed'), { '.tag': 'deleted', name: 'gone.txt' }], cursor: 'cursor-1', has_more: true },
    { entries: [fileEntry('empty.bin', 0), fileEntry('scan.png', 184320)], cursor: 'cursor-2', has_more: true },
    { entries: [folderEntry('Originals'), fileEntry('budget.xlsx', 20480)], cursor: 'final-cursor', has_more: false },
  ]
  const doFetch = async (url, init) => {
    calls.push({ url, init })
    return json(replies[calls.length - 1])
  }
  const answer = await plugin.listFolder({ folder: '/', token: TOKEN, doFetch })
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, 'https://api.dropboxapi.com/2/files/list_folder')
  assert.equal(calls[1].url, 'https://api.dropboxapi.com/2/files/list_folder/continue')
  assert.equal(calls[2].url, 'https://api.dropboxapi.com/2/files/list_folder/continue')
  for (const call of calls) {
    assert.equal(call.init.method, 'POST')
    assert.equal(call.init.redirect, 'error')
    assert.equal(call.init.headers.authorization, 'Bearer ' + TOKEN)
    assert.equal(call.init.headers['content-type'], 'application/json')
    assert.equal(typeof call.init.body, 'string')
  }
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: '', recursive: false })
  assert.deepEqual(JSON.parse(calls[1].init.body), { cursor: 'cursor-1' })
  assert.deepEqual(JSON.parse(calls[2].init.body), { cursor: 'cursor-2' })
  assert.deepEqual(Object.keys(JSON.parse(calls[1].init.body)), ['cursor'])
  assert.deepEqual(Object.keys(JSON.parse(calls[2].init.body)), ['cursor'])
  assert.deepEqual(answer, {
    folder: '', count: 6, pages: 3,
    entries: [
      { type: 'file', name: 'welcome.txt', path: '/welcome.txt', id: 'id:welcome.txt', size: 128 },
      { type: 'folder', name: 'Processed', path: '/Processed', id: 'id:Processed' },
      { type: 'file', name: 'empty.bin', path: '/empty.bin', id: 'id:empty.bin', size: 0 },
      { type: 'file', name: 'scan.png', path: '/scan.png', id: 'id:scan.png', size: 184320 },
      { type: 'folder', name: 'Originals', path: '/Originals', id: 'id:Originals' },
      { type: 'file', name: 'budget.xlsx', path: '/budget.xlsx', id: 'id:budget.xlsx', size: 20480 },
    ],
  })
})

test('listFolder sends a non-root normalized folder, keeps optional metadata optional, and uses configured api base', async () => {
  const calls = []
  const doFetch = async (url, init) => {
    calls.push({ url, init })
    return json({ entries: [{ '.tag': 'file', name: 'minimal.txt', size: 7 }, { tag: 'folder', name: 'Bare' }], cursor: 'c', has_more: false })
  }
  const answer = await plugin.listFolder({ folder: '  /Team/Intake/  ', token: TOKEN, apiBaseUrl: 'http://127.0.0.1:43128/api-prefix/', doFetch })
  assert.equal(calls[0].url, 'http://127.0.0.1:43128/api-prefix/2/files/list_folder')
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: '/Team/Intake', recursive: false })
  assert.deepEqual(answer, { folder: '/Team/Intake', count: 2, pages: 1, entries: [{ type: 'file', name: 'minimal.txt', size: 7 }, { type: 'folder', name: 'Bare' }] })
  // An empty folder is a successful, complete listing with no entries.
  calls.length = 0
  const empty = await plugin.listFolder({ folder: '/Empty', token: TOKEN, apiBaseUrl: 'http://127.0.0.1:43128', doFetch: async (url, init) => { calls.push({ url, init }); return json({ entries: [], cursor: 'c', has_more: false }) } })
  assert.deepEqual(empty, { folder: '/Empty', count: 0, pages: 1, entries: [] })
})

test('a 429 on list_folder/continue waits Retry-After seconds and retries the same cursor request', async () => {
  const calls = []
  const sleeps = []
  const doFetch = async (url, init) => {
    calls.push({ url, init })
    if (calls.length === 1) return json({ entries: [fileEntry('one.txt', 1)], cursor: 'page-two', has_more: true })
    if (calls.length === 2) return json({ error_summary: 'too_many_requests/..', error: { '.tag': 'too_many_requests', retry_after: 7 } }, 429, { 'retry-after': '1' })
    return json({ entries: [fileEntry('two.txt', 2)], cursor: 'done', has_more: false })
  }
  const answer = await plugin.listFolder({ folder: '', token: TOKEN, doFetch, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(calls.length, 3)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] >= 1000 && sleeps[0] < 1100, `waited ${sleeps[0]}ms for Retry-After: 1`)
  assert.equal(calls[1].url, calls[2].url)
  assert.equal(calls[1].init.body, calls[2].init.body)
  assert.deepEqual(calls[2].init.headers, calls[1].init.headers)
  assert.equal(calls[2].init.body, '{"cursor":"page-two"}')
  assert.deepEqual(answer.entries.map(entry => entry.name), ['one.txt', 'two.txt'])
})

test('retry hints: HTTP-date, error.retry_after, zero, and the one-second fallback', () => {
  const now = Date.UTC(2026, 11, 20, 12, 0, 0)
  const at = (headers, parsed) => ({ headers: new Headers(headers) })
  assert.equal(plugin.retryAfterMs(at({ 'retry-after': '2' }), undefined, now), 2000)
  assert.equal(plugin.retryAfterMs(at({ 'retry-after': new Date(now + 4000).toUTCString() }), undefined, now), 4000)
  assert.equal(plugin.retryAfterMs(at({ 'retry-after': new Date(now - 5000).toUTCString() }), undefined, now), 0)
  assert.equal(plugin.retryAfterMs(at({ 'retry-after': 'nonsense' }), { error: { retry_after: 3 } }, now), 3000)
  assert.equal(plugin.retryAfterMs(at({}), { error: { retry_after: 1.5 } }, now), 1500)
  assert.equal(plugin.retryAfterMs(at({}), undefined, now), null)
  assert.equal(plugin.retryAfterMs(at({ 'retry-after': '-1' }), { error: { retry_after: 4 } }, now), 4000)
})

test('429 without a header uses error.retry_after, and without either waits the default second', async () => {
  for (const [headers, body, low, high] of [
    [{}, { error_summary: 'too_many_requests/..', error: { '.tag': 'too_many_requests', retry_after: 2 } }, 2000, 2100],
    [{}, { error_summary: 'too_many_requests/..', error: { '.tag': 'too_many_requests' } }, 1000, 1100],
    [{ 'retry-after': new Date(Date.now() + 2000).toUTCString() }, { error_summary: 'too_many_requests/..' }, 1, 2100],
  ]) {
    let calls = 0
    const sleeps = []
    const doFetch = async () => { calls += 1; return calls === 1 ? json(body, 429, headers) : json({ entries: [], cursor: 'c', has_more: false }) }
    const result = await plugin.listFolder({ folder: '/Intake', token: TOKEN, doFetch, sleep: async ms => { sleeps.push(ms) } })
    assert.equal(result.count, 0)
    assert.equal(calls, 2)
    assert.ok(sleeps[0] >= low && sleeps[0] < high, `${sleeps[0]}ms should be in [${low}, ${high})`)
  }
})

test('rate limiting is retried a bounded number of times, then refused in words with no partial result', async () => {
  const calls = []
  const sleeps = []
  const doFetch = async (url, init) => { calls.push({ url, init }); return json({ error_summary: 'too_many_requests/..', error: { '.tag': 'too_many_requests', retry_after: 1 } }, 429, { 'retry-after': '1' }) }
  await assert.rejects(plugin.listFolder({ folder: '/Intake', token: TOKEN, doFetch, sleep: async ms => { sleeps.push(ms) } }), error => {
    assert.ok(error instanceof plugin.DropboxError)
    assert.equal(error.status, 429)
    assert.equal(error.retryAfterSeconds, 1)
    assert.match(error.message, /Dropbox is rate limiting requests \(HTTP 429, too_many_requests\/\.\.\) while listing the folder "\/Intake"\. Wait 1 second before trying again\./)
    return true
  })
  assert.equal(calls.length, 6)
  assert.equal(sleeps.length, 5)
  // A server asking for longer than the connector will wait is refused immediately, not slept on.
  const longCalls = []
  const longSleeps = []
  await assert.rejects(plugin.listFolder({ folder: '', token: TOKEN, maxDelayMs: 120_000, doFetch: async (url, init) => { longCalls.push({ url, init }); return json({ error_summary: 'too_many_requests/..' }, 429, { 'retry-after': '999' }) }, sleep: async ms => { longSleeps.push(ms) } }), /HTTP 429.*Wait 999 seconds/)
  assert.equal(longCalls.length, 1)
  assert.equal(longSleeps.length, 0)
})

test('401, 403 and server errors are readable refusals that never leak the token', async () => {
  const secret = 'very-secret-unit-token'
  const cases = [
    [401, { error_summary: 'invalid_access_token/..', error: { '.tag': 'invalid_access_token' } }, /Dropbox refused the access token \(HTTP 401\) while listing the folder "\/Intake".*Plugins/],
    [403, { error_summary: 'missing_scope/files.metadata.read/..', error: { '.tag': 'missing_scope' } }, /Dropbox refused the request \(HTTP 403, missing_scope\/files\.metadata\.read\/\.\.\) while listing.*files\.metadata\.read.*files\.content\.write/],
    [500, { error_summary: 'internal_error/..', error: { '.tag': 'internal_error' } }, /Dropbox returned HTTP 500 \(internal_error\/\.\.\) while listing the folder "\/Intake"\./],
    [409, { error_summary: 'path/conflict/..', error: { '.tag': 'path', path: { '.tag': 'conflict' } } }, /Dropbox returned HTTP 409 \(path\/conflict\/\.\.\) while listing/],
  ]
  for (const [status, body, pattern] of cases) {
    await assert.rejects(plugin.listFolder({ folder: '/Intake', token: secret, doFetch: async () => json(body, status) }), error => {
      assert.ok(error instanceof plugin.DropboxError)
      assert.equal(error.status, status)
      assert.match(error.message, pattern)
      assert.ok(!error.message.includes(secret))
      assert.ok(!JSON.stringify(error).includes(secret))
      return true
    })
  }
  // Even a misbehaving service that echoes the token back cannot put it in an error.
  await assert.rejects(plugin.listFolder({ folder: '/Intake', token: secret, doFetch: async () => new Response('upstream echoed ' + secret, { status: 502 }) }), error => {
    assert.match(error.message, /HTTP 502/)
    assert.match(error.message, /upstream echoed \[redacted\]/)
    assert.ok(!error.message.includes(secret))
    return true
  })
})

test('HTTP 409 path/not_found is reported as a missing folder, never as an empty folder or a 404', async () => {
  let calls = 0
  await assert.rejects(plugin.listFolder({ folder: '/Missing Folder', token: TOKEN, doFetch: async () => { calls += 1; return json({ error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409) } }), error => {
    assert.ok(error instanceof plugin.DropboxError)
    assert.equal(error.status, 409)
    assert.equal(error.tag, 'path')
    assert.equal(error.pathTag, 'not_found')
    assert.equal(error.summary, 'path/not_found/..')
    assert.equal(error.message, 'Dropbox could not find the folder "/Missing Folder" (HTTP 409, path/not_found/..). Check that the folder exists and that the access token can reach it.')
    return true
  })
  assert.equal(calls, 1)
})

test('malformed listing responses stop with a readable error instead of returning partial entries', async () => {
  const cases = [
    [async () => new Response('<html>no</html>', { status: 200 }), /unreadable response/],
    [async () => json({ cursor: 'c', has_more: false }), /without an entries list/],
    [async () => json({ entries: 'not a list', cursor: 'c', has_more: false }), /without an entries list/],
    [async () => json({ entries: [], cursor: 'c' }), /without has_more/],
    [async () => json({ entries: [], has_more: true }), /without a cursor/],
    [async () => json({ entries: [], cursor: '', has_more: false }), /without a cursor/],
    [async () => json({ entries: [{ '.tag': 'file', name: 'missing-size.txt' }], cursor: 'c', has_more: false }), /without a valid byte size/],
    [async () => json({ entries: [{ '.tag': 'file', name: 'negative.txt', size: -1 }], cursor: 'c', has_more: false }), /without a valid byte size/],
    [async () => json({ entries: [{ '.tag': 'file', name: 'text-size.txt', size: '12' }], cursor: 'c', has_more: false }), /without a valid byte size/],
    [async () => json({ entries: [{ '.tag': 'folder' }], cursor: 'c', has_more: false }), /without a name/],
    [async () => json({ entries: [{ name: 'typeless.txt', size: 1 }], cursor: 'c', has_more: false }), /without a type/],
    [async () => json({ entries: [null], cursor: 'c', has_more: false }), /malformed folder entry/],
  ]
  for (const [doFetch, pattern] of cases) {
    await assert.rejects(plugin.listFolder({ folder: '/Intake', token: TOKEN, doFetch }), pattern)
  }
})

test('a repeated cursor is malformed and stops the listing', async () => {
  let calls = 0
  const responses = [
    { entries: [fileEntry('a.txt', 1)], cursor: 'stuck', has_more: true },
    { entries: [fileEntry('b.txt', 2)], cursor: 'stuck', has_more: true },
    { entries: [], cursor: 'never', has_more: false },
  ]
  await assert.rejects(plugin.listFolder({ folder: '/Intake', token: TOKEN, doFetch: async () => { const reply = responses[calls]; calls += 1; return json(reply) } }), /repeated a cursor.*same page forever/)
  assert.equal(calls, 2)
})

test('uploadFile sends raw bytes on the content base with Dropbox-API-Arg, never the JSON api base', async () => {
  const calls = []
  const bytes = await readFile(SAMPLE)
  assert.equal(bytes.length, 1024)
  const doFetch = async (url, init) => { calls.push({ url, init }); return json(uploaded('notes.txt', bytes.length)) }
  const result = await plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Intake', token: TOKEN, doFetch })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://content.dropboxapi.com/2/files/upload')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[0].init.headers.authorization, 'Bearer ' + TOKEN)
  assert.equal(calls[0].init.headers['content-type'], 'application/octet-stream')
  assert.equal(calls[0].init.headers['dropbox-api-arg'], '{"path":"/Intake/notes.txt","mode":"add","autorename":false}')
  assert.ok(Buffer.isBuffer(calls[0].init.body))
  assert.equal(calls[0].init.body.length, 1024)
  assert.deepEqual(calls[0].init.body, bytes)
  assert.ok(!calls.some(call => call.url.includes('api.dropboxapi.com')))
  assert.deepEqual(result, { name: 'notes.txt', size: 1024, folder: '/Intake', path: '/Intake/notes.txt', id: 'id:uploaded', rev: 'abc123' })
})

test('uploadFile uses configured bases separately and accepts Buffer views, Uint8Array and ArrayBuffer as raw bytes', async () => {
  const bytes = Uint8Array.from([0, 1, 2, 127, 128, 254, 255, 13, 10])
  const variants = [bytes, new Uint8ClampedArray(bytes), new DataView(bytes.buffer.slice(0)), bytes.buffer.slice(0), Buffer.from(bytes)]
  for (const variant of variants) {
    const calls = []
    const result = await plugin.uploadFile({
      name: 'bytes.bin', bytes: variant, folder: '', token: TOKEN,
      apiBaseUrl: 'http://127.0.0.1:43128', contentBaseUrl: 'http://127.0.0.1:43128/content/',
      doFetch: async (url, init) => { calls.push({ url, init }); return json(uploaded('bytes.bin', 9, '')) },
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'http://127.0.0.1:43128/content/2/files/upload')
    assert.deepEqual([...calls[0].init.body], [...bytes])
    assert.equal(calls[0].init.headers['dropbox-api-arg'], '{"path":"/bytes.bin","mode":"add","autorename":false}')
    assert.deepEqual(result, { name: 'bytes.bin', size: 9, folder: '', path: '/bytes.bin', id: 'id:uploaded', rev: 'abc123' })
  }
})

test('an empty file is valid raw content, and invalid content is refused before sending', async () => {
  let body
  const result = await plugin.uploadFile({ name: 'zero.txt', bytes: new Uint8Array(0), token: TOKEN, doFetch: async (_url, init) => { body = init.body; return json(uploaded('zero.txt', 0, '')) } })
  assert.equal(body.length, 0)
  assert.equal(result.size, 0)
  let called = false
  for (const bad of ['not bytes', 42, null, undefined, { length: 1 }]) {
    await assert.rejects(plugin.uploadFile({ name: 'x.bin', bytes: bad, token: TOKEN, doFetch: async () => { called = true; throw new Error('must not send') } }), /must be a Buffer, Uint8Array or other byte array/)
  }
  assert.equal(called, false)
})

test('non-ASCII and 0x7F names travel safely escaped in Dropbox-API-Arg and autorename reports the chosen name', async () => {
  const fileName = 'café-日本-😀.txt'
  const calls = []
  const result = await plugin.uploadFile({
    name: fileName, bytes: Buffer.from('hello'), folder: 'Intake', autorename: true, token: TOKEN,
    doFetch: async (url, init) => { calls.push({ url, init }); return json({ name: fileName, size: 5, path_display: '/Intake/' + fileName }, 200) },
  })
  const header = calls[0].init.headers['dropbox-api-arg']
  assert.ok([...header].every(character => character.charCodeAt(0) <= 0x7e))
  assert.deepEqual(JSON.parse(header), { path: '/Intake/' + fileName, mode: 'add', autorename: true })
  assert.equal(result.name, fileName)
  assert.equal(result.path, '/Intake/' + fileName)
  assert.equal(result.size, 5)
  let header2
  const renamed = await plugin.uploadFile({ name: 'notes.txt', bytes: Buffer.from('again'), folder: '/Intake', autorename: true, token: TOKEN, doFetch: async (_url, init) => { header2 = init.headers['dropbox-api-arg']; return json({ name: 'notes (2).txt', size: 5, path_display: '/Intake/notes (2).txt' }) } })
  assert.equal(JSON.parse(header2).autorename, true)
  assert.equal(renamed.name, 'notes (2).txt')
  assert.equal(renamed.path, '/Intake/notes (2).txt')
  assert.equal(renamed.folder, '/Intake')
})

test('upload refusals keep Dropbox status and error_summary readable, and a missing parent folder is named', async () => {
  const secret = 'secret-upload-token'
  const bytes = Buffer.from('abc')
  let calls = 0
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Intake', token: secret, doFetch: async () => { calls += 1; return json({ error_summary: 'path/conflict/file/..', error: { '.tag': 'path', path: { '.tag': 'conflict' } } }, 409) } }), error => {
    assert.ok(error instanceof plugin.DropboxError)
    assert.equal(error.status, 409)
    assert.equal(error.tag, 'path')
    assert.equal(error.pathTag, 'conflict')
    assert.match(error.message, /HTTP 409 \(path\/conflict\/file\/\.\.\).*uploading "notes\.txt" to "\/Intake\/notes\.txt"/)
    assert.ok(!error.message.includes(secret))
    return true
  })
  assert.equal(calls, 1, 'a conflict is not retried')
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Gone', token: secret, doFetch: async () => json({ error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409) }), /Dropbox could not find the destination folder "\/Gone" while uploading "notes\.txt" to "\/Gone\/notes\.txt" \(HTTP 409, path\/not_found\/\.\.\)/)
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, token: secret, doFetch: async () => json({ error_summary: 'invalid_access_token/..', error: { '.tag': 'invalid_access_token' } }, 401) }), /Dropbox refused the access token \(HTTP 401\) while uploading "notes\.txt".*Plugins/)
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, token: secret, doFetch: async () => json({ error_summary: 'missing_scope/files.content.write/..', error: { '.tag': 'missing_scope' } }, 403) }), /HTTP 403.*files\.content\.write/)
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, token: secret, doFetch: async () => json({ error_summary: 'internal_error/..', error: { '.tag': 'internal_error' } }, 503) }), /HTTP 503 \(internal_error\/\.\.\) while uploading/)
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, token: secret, doFetch: async () => json({ error_code: 'something else' }) }), /uploaded file record without a name/)
})

test('an upload larger than 150 MiB is refused before any network request', async () => {
  const tooBig = Buffer.alloc(plugin.MAX_UPLOAD_BYTES + 1)
  let called = false
  await assert.rejects(plugin.uploadFile({ name: 'huge.bin', bytes: tooBig, token: TOKEN, doFetch: async () => { called = true; return json(uploaded('huge.bin', tooBig.length)) } }), /157286401 bytes.*150 MiB \(157286400 bytes\)/)
  assert.equal(called, false)
})

test('upload retries an HTTP 429 after its hint with the same raw bytes; network failures are not blindly retried', async () => {
  const bytes = Buffer.from('retry me unchanged')
  const calls = []
  const sleeps = []
  const doFetch = async (url, init) => {
    calls.push({ url, body: Buffer.from(init.body) })
    if (calls.length === 1) return json({ error_summary: 'too_many_requests/..', error: { '.tag': 'too_many_requests', retry_after: 1 } }, 429, { 'retry-after': '1' })
    return json(uploaded('notes.txt', bytes.length))
  }
  const result = await plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Intake', token: TOKEN, doFetch, sleep: async ms => { sleeps.push(ms) } })
  assert.equal(result.name, 'notes.txt')
  assert.equal(calls.length, 2)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] >= 1000)
  assert.deepEqual(calls[0].body, bytes)
  assert.deepEqual(calls[1].body, bytes)

  let networkCalls = 0
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Intake', token: TOKEN, doFetch: async () => { networkCalls += 1; throw new TypeError('fetch failed', { cause: new Error('socket closed') }) } }), error => {
    assert.match(error.message, /Could not reach Dropbox while uploading "notes\.txt" to "\/Intake\/notes\.txt": socket closed.*contentBaseUrl setting/)
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
  assert.equal(networkCalls, 1, 'an upload with an unknown outcome must not be sent twice')
  await assert.rejects(plugin.uploadFile({ name: 'notes.txt', bytes, folder: '/Intake', token: TOKEN, doFetch: async () => { throw new TypeError('unexpected redirect') } }), /Could not reach Dropbox.*unexpected redirect/)
})

test('the credential route saves, reports and removes the token, never returns it, and refuses invalid saves', async () => {
  const store = credentials()
  const handle = plugin.credentialRoute(ctxFor(store))
  const call = async (method, body, type = 'application/json') => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: { 'content-type': type } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handle(req, res)
    return res
  }
  assert.deepEqual((await call('GET')).body, { saved: false })
  const saved = await call('POST', JSON.stringify({ value: ' my-secret-dropbox-token ' }))
  assert.deepEqual(saved.body, { saved: true })
  assert.equal(store.kept.get(plugin.CREDENTIAL), 'my-secret-dropbox-token')
  const read = await call('GET')
  assert.deepEqual(read.body, { saved: true })
  assert.ok(!read.text.includes('my-secret-dropbox-token'))
  assert.equal((await call('POST', JSON.stringify({ value: '   ' }))).statusCode, 400)
  assert.equal((await call('POST', JSON.stringify({ value: 'one\ntwo' }))).statusCode, 400)
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415)
  assert.equal((await call('PUT', '{}')).statusCode, 405)
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(store.kept.size, 0)
  const noStore = await (async () => {
    const res = { setHeader() {}, end(text) { this.body = JSON.parse(text) } }
    await plugin.credentialRoute({ get: () => undefined })({ method: 'GET', headers: {} }, res)
    return res
  })()
  assert.equal(noStore.statusCode, 503)
})

test('the service reads the saved token at every call and both tools call the same operations', async () => {
  const store = credentials({ [plugin.CREDENTIAL]: 'first-saved-token' })
  tools.length = 0
  provided.dropbox = undefined
  const ctx = ctxFor(store)
  plugin.apply(ctx, plugin.Config({}))
  const service = provided.dropbox
  const listTool = tools.find(tool => tool.name === 'dropbox_list_folder')
  const uploadTool = tools.find(tool => tool.name === 'dropbox_upload_file')
  const originalFetch = globalThis.fetch
  const seen = []
  const folder = await mkdtemp(join(tmpdir(), 'dropbox-connector-test-'))
  try {
    globalThis.fetch = async (url, init) => {
      seen.push({ url, headers: init.headers, body: Buffer.isBuffer(init.body) ? Buffer.from(init.body) : init.body })
      if (url.endsWith('/2/files/list_folder')) return json({ entries: [fileEntry('welcome.txt', 128), folderEntry('Processed')], cursor: 'done', has_more: false })
      const arg = JSON.parse(init.headers['dropbox-api-arg'])
      return json({ name: arg.path.split('/').pop(), size: init.body.length, path_display: arg.path })
    }
    const answer = await service.listFolder('/Intake')
    assert.equal(answer.count, 2)
    assert.equal(answer.entries[0].name, 'welcome.txt')
    assert.equal(seen[0].headers.authorization, 'Bearer first-saved-token')

    store.kept.set(plugin.CREDENTIAL, 'second-saved-token')
    const fromTool = await listTool.execute({ folder: '/Intake' })
    assert.equal(fromTool.folder, '/Intake')
    assert.equal(seen[1].headers.authorization, 'Bearer second-saved-token')
    assert.equal(listTool.output.render({}, fromTool)[0].text, 'Listed 2 entries in /Intake across 1 page.\n- welcome.txt — file, 128 bytes\n- Processed — folder')

    const source = await readFile(SAMPLE)
    await writeFile(join(folder, 'notes.txt'), source)
    const result = await uploadTool.execute({ path: 'notes.txt', folder: '/Intake', autorename: true }, { host: { cwd: folder } })
    assert.equal(seen[2].url, 'https://content.dropboxapi.com/2/files/upload')
    assert.equal(seen[2].headers.authorization, 'Bearer second-saved-token')
    assert.equal(seen[2].headers['content-type'], 'application/octet-stream')
    assert.deepEqual(JSON.parse(seen[2].headers['dropbox-api-arg']), { path: '/Intake/notes.txt', mode: 'add', autorename: true })
    assert.equal(seen[2].body.length, 1024)
    assert.deepEqual(seen[2].body, source)
    assert.deepEqual(result, { name: 'notes.txt', size: 1024, folder: '/Intake', path: '/Intake/notes.txt' })
    assert.equal(uploadTool.output.render({}, result)[0].text, 'Uploaded notes.txt (1024 bytes) to /Intake/notes.txt.')

    const viaService = await service.uploadFile({ name: 'notes.txt', bytes: Uint8Array.from(source), folder: '/Intake' })
    assert.equal(viaService.name, 'notes.txt')
    assert.equal(seen[3].headers.authorization, 'Bearer second-saved-token')
    assert.equal(JSON.parse(seen[3].headers['dropbox-api-arg']).autorename, true, 'the service lets Dropbox autorename a taken name by default')

    const viaToolDefault = await uploadTool.execute({ path: 'notes.txt', folder: '/Intake' }, { host: { cwd: folder } })
    assert.equal(viaToolDefault.name, 'notes.txt')
    assert.deepEqual(JSON.parse(seen[4].headers['dropbox-api-arg']), { path: '/Intake/notes.txt', mode: 'add', autorename: true }, 'the tool lets Dropbox autorename a taken name unless asked not to')
    await uploadTool.execute({ path: 'notes.txt', folder: '/Intake', autorename: false }, { host: { cwd: folder } })
    assert.equal(JSON.parse(seen[5].headers['dropbox-api-arg']).autorename, false)

    await assert.rejects(uploadTool.execute({ path: 'absent.txt', folder: '/Intake' }, { host: { cwd: folder } }), /workspace file to upload was not found: absent\.txt/)
    await assert.rejects(uploadTool.execute({ path: '.', folder: '/Intake' }, { host: { cwd: folder } }), /not a regular file/)
    await assert.rejects(uploadTool.execute({ path: '  ', folder: '/Intake' }, { host: { cwd: folder } }), /Give the path of a workspace file/)
    assert.equal(seen.length, 6, 'none of the invalid local files reached Dropbox')

    // A trial token overrides the saved one for that call; a saved token remains the normal path.
    const ctxOverride = ctxFor(credentials({ [plugin.CREDENTIAL]: 'saved-ignored-for-trial' }))
    plugin.apply(ctxOverride, plugin.Config({ token: 'trial-token' }))
    await provided.dropbox.listFolder('/Intake')
    assert.equal(seen[6].headers.authorization, 'Bearer trial-token')

    // A missing folder is a readable refusal result from the tool (not an exception, and not an
    // empty success); the service used by apps still rejects so it can show the failure.
    globalThis.fetch = async () => json({ error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }, 409)
    const refused = await listTool.execute({ folder: '/Missing Folder' })
    assert.equal(refused.refused, true)
    assert.equal(refused.status, 409)
    assert.equal(refused.folder, '/Missing Folder')
    assert.match(refused.message, /could not find the folder "\/Missing Folder"/)
    assert.match(refused.message, /HTTP 409/)
    assert.equal('entries' in refused, false)
    assert.equal('count' in refused, false)
    assert.equal(listTool.output.render({}, refused)[0].text, refused.message)
    await assert.rejects(service.listFolder('/Missing Folder'), /could not find the folder "\/Missing Folder"/)
  } finally {
    globalThis.fetch = originalFetch
    await rm(folder, { recursive: true, force: true })
  }
})
