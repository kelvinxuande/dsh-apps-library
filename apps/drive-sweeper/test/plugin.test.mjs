import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import http from 'node:http'
import * as plugin from '../index.js'

const TOKEN = 'test-token-not-for-logs'
const config = { token: TOKEN, folderId: 'folder-123', baseUrl: 'https://drive.example.test/drive/v3' }

const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})

const item = (over = {}) => ({
  id: 'file-1',
  name: 'Notes.txt',
  size: '2048',
  mimeType: 'text/plain',
  modifiedTime: '2026-12-18T10:30:00.000Z',
  webViewLink: 'https://drive.google.com/file/d/file-1/view',
  trashed: false,
  ...over,
})

function recorder(replies) {
  const calls = []
  const fetch = async (url, options) => {
    calls.push({ url, options })
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]
    const made = typeof reply === 'function' ? reply(url, options, calls.length) : reply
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

test('settings have the documented defaults and the token is a secret', () => {
  const defaults = plugin.Config({})
  assert.equal(defaults.token, '')
  assert.equal(defaults.folderId, '')
  assert.equal(defaults.baseUrl, 'https://www.googleapis.com/drive/v3')
})

test('the Drive address is built from baseUrl without losing a path prefix', () => {
  assert.deepEqual(plugin.filesEndpoints().map(String), ['https://www.googleapis.com/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'https://www.googleapis.com/drive/v3/' }).map(String), ['https://www.googleapis.com/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'https://proxy.example.test/drive/v3' }).map(String), ['https://proxy.example.test/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'https://proxy.example.test/drive/v3/files' }).map(String), ['https://proxy.example.test/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'https://proxy.example.test/drive/v3/files/' }).map(String), ['https://proxy.example.test/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'http://127.0.0.1:4010' }).map(String), ['http://127.0.0.1:4010/files', 'http://127.0.0.1:4010/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'http://127.0.0.1:4010/' }).map(String), ['http://127.0.0.1:4010/files', 'http://127.0.0.1:4010/drive/v3/files'])
  assert.deepEqual(plugin.filesEndpoints({ baseUrl: 'https://proxy.example.test/mock' }).map(String), ['https://proxy.example.test/mock/files', 'https://proxy.example.test/mock/drive/v3/files'])
})

test('a bad baseUrl is refused in words before any request', async () => {
  for (const [baseUrl, pattern] of [
    ['not a url', /not a valid web address/],
    ['ftp://drive.example.test/drive/v3', /must be an http or https/],
    ['https://user:pass@drive.example.test/drive/v3', /must not contain a username or password/],
    ['https://drive.example.test/drive/v3?key=1', /without a query or fragment/],
    ['https://drive.example.test/drive/v3#x', /without a query or fragment/],
  ]) {
    const { calls, fetch } = recorder([])
    await assert.rejects(plugin.run({}, { ...config, baseUrl }, depsFor(fetch).deps), pattern)
    assert.equal(calls.length, 0)
  }
})

test('a missing token is named first, then a missing folder, and neither calls Drive', async () => {
  const { calls, fetch } = recorder([])
  const { deps } = depsFor(fetch)
  await assert.rejects(plugin.run({}, { baseUrl: config.baseUrl }, deps), error => {
    assert.match(error.message, /No Google Drive access token is set/)
    assert.match(error.message, /`token` setting/)
    assert.match(error.message, /under Plugins/)
    assert.doesNotMatch(error.message, /folderId/)
    return true
  })
  await assert.rejects(plugin.run({}, { token: '   ', folderId: '' }, deps), /No Google Drive access token is set/)
  await assert.rejects(plugin.run({}, { token: 'abc', folderId: '  ' }, deps), /No Google Drive folder is set/)
  assert.equal(calls.length, 0)
})

test('the query is scoped to the folder, escapes quotes and backslashes, and excludes folders and trash', () => {
  assert.equal(plugin.escapeQueryValue("a'b\\c"), "a\\'b\\\\c")
  assert.equal(
    plugin.queryFor("folder-'x'\\y"),
    "'folder-\\'x\\'\\\\y' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'",
  )
  const url = plugin.pageUrl(plugin.filesEndpoints()[0], 'folder-123')
  assert.equal(url.origin + url.pathname, 'https://www.googleapis.com/drive/v3/files')
  assert.equal(url.searchParams.get('q'), "'folder-123' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'")
  assert.equal(url.searchParams.get('fields'), plugin.FILE_FIELDS)
  for (const field of ['nextPageToken', 'incompleteSearch', 'id', 'name', 'size', 'mimeType', 'modifiedTime', 'webViewLink', 'trashed']) {
    assert.ok(plugin.FILE_FIELDS.includes(field), `fields names ${field}`)
  }
  assert.equal(url.searchParams.get('pageSize'), '100')
  assert.equal(url.searchParams.get('supportsAllDrives'), 'true')
  assert.equal(url.searchParams.get('includeItemsFromAllDrives'), 'true')
  assert.equal(url.searchParams.get('corpora'), 'allDrives')
  assert.equal(url.searchParams.has('pageToken'), false)
  const second = plugin.pageUrl(plugin.filesEndpoints()[0], 'folder-123', 'opaque+/=')
  assert.equal(second.searchParams.get('pageToken'), 'opaque+/=')
  assert.equal(second.searchParams.get('q'), url.searchParams.get('q'))
})

test('it sends the Bearer token and named fields, and follows every nextPageToken', async () => {
  const { calls, fetch } = recorder([
    json({ files: [item({ id: 'a', name: 'First.txt' })], nextPageToken: 'opaque+/=token', incompleteSearch: false }),
    json({ files: [item({ id: 'b', name: 'Second.txt' })], incompleteSearch: false }),
  ])
  const { deps } = depsFor(fetch)
  const files = await plugin.readFolderFiles(config, deps)
  assert.deepEqual(files.map(file => file.name), ['First.txt', 'Second.txt'])
  assert.equal(calls.length, 2)
  const first = new URL(calls[0].url)
  const second = new URL(calls[1].url)
  assert.equal(first.href.split('?')[0], 'https://drive.example.test/drive/v3/files')
  assert.equal(second.href.split('?')[0], 'https://drive.example.test/drive/v3/files')
  assert.equal(first.searchParams.has('pageToken'), false)
  assert.equal(second.searchParams.get('pageToken'), 'opaque+/=token')
  assert.equal(second.searchParams.get('q'), first.searchParams.get('q'))
  assert.equal(second.searchParams.get('fields'), plugin.FILE_FIELDS)
  for (const call of calls) {
    assert.equal(call.options.method, 'GET')
    assert.equal(call.options.headers.Authorization, `Bearer ${TOKEN}`)
    assert.equal(call.options.headers.Accept, 'application/json')
  }
})

test('sizes are whole KB rounded to nearest, with a dash for Workspace files and missing sizes', () => {
  assert.equal(plugin.formatSize({ size: '12288' }), '12 KB')
  assert.equal(plugin.formatSize({ size: '1024', mimeType: 'application/pdf' }), '1 KB')
  assert.equal(plugin.formatSize({ size: 12288 }), '12 KB')
  assert.equal(plugin.formatSize({ size: '1536' }), '2 KB')
  assert.equal(plugin.formatSize({ size: '512' }), '1 KB')
  assert.equal(plugin.formatSize({ size: '511' }), '0 KB')
  assert.equal(plugin.formatSize({ size: '0' }), '0 KB')
  assert.equal(plugin.formatSize({ size: '5497558138880' }), '5368709120 KB')
  assert.equal(plugin.formatSize({ size: undefined, mimeType: 'application/vnd.google-apps.document' }), '—')
  assert.equal(plugin.formatSize({ size: '12288', mimeType: 'application/vnd.google-apps.document' }), '—')
  assert.equal(plugin.formatSize({ mimeType: 'application/vnd.google-apps.spreadsheet' }), '—')
  assert.equal(plugin.formatSize({ mimeType: 'application/pdf' }), '—')
  assert.equal(plugin.formatSize({ size: '  ', mimeType: 'application/pdf' }), '—')
  for (const bad of ['-1', '12.5', 'twelve', -1, 1.5, Number.NaN]) {
    assert.throws(() => plugin.formatSize({ size: bad }), /unexpected shape.*byte size/)
  }
})

test('last-changed times become readable UTC dates', () => {
  assert.equal(plugin.formatLastChanged('2026-12-18T10:30:00.000Z'), 'Dec 18, 2026')
  assert.equal(plugin.formatLastChanged('2026-01-01T00:00:00Z'), 'Jan 1, 2026')
  assert.equal(plugin.formatLastChanged('2025-07-04T23:59:59-05:00'), 'Jul 5, 2025')
  assert.equal(plugin.formatLastChanged('not a date'), null)
  assert.equal(plugin.formatLastChanged(undefined), null)
})

test('folders and trashed items are dropped defensively, even when the server sends them', async () => {
  const { fetch } = recorder([json({
    files: [
      item({ id: 'doc', name: 'Plan', mimeType: 'application/vnd.google-apps.document', size: undefined, webViewLink: 'https://docs.google.com/document/d/doc/edit' }),
      item({ id: 'sub', name: 'Subfolder', mimeType: 'application/vnd.google-apps.folder', size: undefined }),
      item({ id: 'bin', name: 'Old notes', trashed: true }),
      item({ id: 'pdf', name: 'Report.pdf', size: '12288', mimeType: 'application/pdf' }),
    ],
  })])
  const { deps } = depsFor(fetch)
  const result = await plugin.run({}, config, deps)
  assert.equal(result.summary, '2 files')
  assert.deepEqual(result.rows.map(row => row.Name), ['Plan', 'Report.pdf'])
  assert.deepEqual(result.rows[0], {
    Name: 'Plan',
    Size: '—',
    'Last changed': 'Dec 18, 2026',
    Link: 'https://docs.google.com/document/d/doc/edit',
  })
})

test('rows are keyed by the four column headings and use webViewLink, falling back to the Drive address', () => {
  const file = item({ id: 'pdf 1', name: 'Report.pdf', size: '12288', mimeType: 'application/pdf', webViewLink: 'https://drive.google.com/file/d/pdf/view', modifiedTime: '2026-12-18T10:30:00.000Z' })
  const both = plugin.fileFrom(file)
  assert.deepEqual(Object.keys(plugin.toRow(both)), ['Name', 'Size', 'Last changed', 'Link'])
  assert.deepEqual(plugin.toRow(both), {
    Name: 'Report.pdf',
    Size: '12 KB',
    'Last changed': 'Dec 18, 2026',
    Link: 'https://drive.google.com/file/d/pdf/view',
  })
  assert.equal(plugin.fileFrom({ ...file, webViewLink: undefined }).link, 'https://drive.google.com/file/d/pdf%201/view')
  assert.equal(plugin.fileFrom({ ...file, webViewLink: 'javascript:alert(1)' }).link, 'https://drive.google.com/file/d/pdf%201/view')
  assert.equal(plugin.fileFrom(file).link, file.webViewLink)
  assert.throws(() => plugin.fileFrom({ ...file, webViewLink: undefined, id: undefined }), /unexpected shape.*missing Drive link/)
})

test('malformed file entries and replies never become rows', async () => {
  const badItems = [
    [null, /not an object/],
    [item({ name: undefined }), /missing file name/],
    [item({ modifiedTime: undefined }), /missing or unreadable last-changed time/],
    [item({ modifiedTime: 'yesterday' }), /missing or unreadable last-changed time/],
    [item({ size: '12 KB' }), /unreadable byte size/],
    [item({ mimeType: 42 }), /unreadable file type/],
    [item({ webViewLink: undefined, id: undefined }), /missing Drive link/],
  ]
  for (const [bad, pattern] of badItems) {
    const { fetch } = recorder([json({ files: [bad] })])
    await assert.rejects(plugin.readFolderFiles(config, depsFor(fetch).deps), pattern)
  }
  for (const [body, pattern] of [
    ['not json', /could not be read as JSON/],
    [[], /unexpected reply while listing files/],
    ['hello', /unexpected reply while listing files/],
    [{ files: {} }, /expected a list of files/],
    [{ files: [], nextPageToken: 7 }, /unexpected next-page token/],
    [{ files: [item()], incompleteSearch: true }, /could not finish searching the whole folder/],
  ]) {
    const { fetch } = recorder([typeof body === 'string' && body === 'not json' ? new Response(body, { status: 200 }) : json(body)])
    await assert.rejects(plugin.readFolderFiles(config, depsFor(fetch).deps), pattern)
  }
  const empty = recorder([json({})])
  assert.deepEqual(await plugin.readFolderFiles(config, depsFor(empty.fetch).deps), [])
})

test('narrowing is a case-insensitive substring anywhere in the name, and clearing restores every file', async () => {
  const files = [
    { name: 'Quarterly Report.pdf', size: '12288', lastChanged: 'Dec 18, 2026', link: 'https://drive.google.com/file/d/a/view' },
    { name: 'report-notes.txt', size: '2 KB', lastChanged: 'Dec 17, 2026', link: 'https://drive.google.com/file/d/b/view' },
    { name: 'Budget REPORT final.xlsx', size: '1 KB', lastChanged: 'Dec 16, 2026', link: 'https://drive.google.com/file/d/c/view' },
    { name: 'Team photo.jpg', size: '9 KB', lastChanged: 'Dec 15, 2026', link: 'https://drive.google.com/file/d/d/view' },
  ]
  assert.deepEqual(plugin.matching(files, 'report').map(file => file.name), ['Quarterly Report.pdf', 'report-notes.txt', 'Budget REPORT final.xlsx'])
  assert.deepEqual(plugin.matching(files, '  REPORT  ').map(file => file.name), ['Quarterly Report.pdf', 'report-notes.txt', 'Budget REPORT final.xlsx'])
  assert.deepEqual(plugin.matching(files, 'arterly Rep').map(file => file.name), ['Quarterly Report.pdf'])
  assert.deepEqual(plugin.matching(files, '').map(file => file.name), files.map(file => file.name))
  assert.deepEqual(plugin.matching(files, '   ').map(file => file.name), files.map(file => file.name))
  assert.deepEqual(plugin.matching(files, 'missing'), [])
  assert.equal(plugin.summaryFor(0), '0 files')
  assert.equal(plugin.summaryFor(1), '1 file')
  assert.equal(plugin.summaryFor(3), '3 files')
  assert.equal(plugin.summaryFor(12), '12 files')
})

test('run reads both pages, narrows, counts and answers the tool in text', async () => {
  const page1 = json({
    files: [
      item({ id: 'r1', name: 'Quarterly Report.pdf', size: '12288', mimeType: 'application/pdf' }),
      item({ id: 'd1', name: 'Board Report', mimeType: 'application/vnd.google-apps.document', size: undefined, webViewLink: 'https://docs.google.com/document/d/d1/edit' }),
      item({ id: 'sub', name: 'Subfolder', mimeType: 'application/vnd.google-apps.folder', size: undefined }),
      item({ id: 'bin', name: 'Trashed Report', trashed: true }),
    ],
    nextPageToken: 'page two',
  })
  const page2 = json({
    files: [
      item({ id: 'r2', name: 'annual report appendix.xlsx', size: '1024', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      item({ id: 'x', name: 'Photo.jpg', size: '2048', mimeType: 'image/jpeg' }),
    ],
  })
  const firstRead = recorder([page1, page2])
  const all = await plugin.run({}, config, depsFor(firstRead.fetch).deps)
  assert.equal(all.summary, '4 files')
  assert.equal(firstRead.calls.length, 2)
  assert.deepEqual(all.rows.map(row => row.Name), ['Quarterly Report.pdf', 'Board Report', 'annual report appendix.xlsx', 'Photo.jpg'])
  const secondRead = recorder([page1, page2])
  const narrowed = await plugin.run({ action: 'Search', nameContains: 'REPORT' }, config, depsFor(secondRead.fetch).deps)
  assert.equal(narrowed.summary, '3 files')
  assert.equal(secondRead.calls.length, 2)
  assert.deepEqual(narrowed.rows.map(row => row.Name), ['Quarterly Report.pdf', 'Board Report', 'annual report appendix.xlsx'])
  assert.equal(narrowed.rows[1].Size, '—')
  assert.equal(narrowed.rows[2].Size, '1 KB')
  const text = plugin.agentText(narrowed)
  assert.match(text, /^3 files\n/)
  assert.match(text, /Quarterly Report\.pdf — Size: 12 KB — Last changed: Dec 18, 2026 — https:\/\/drive\.google\.com\/file\/d\/file-1\/view/)
  assert.match(text, /annual report appendix\.xlsx — Size: 1 KB/)
  assert.equal(text.split('\n').length, 4)
  const thirdRead = recorder([page1, page2])
  const none = await plugin.run({ nameContains: 'nothing matches this' }, config, depsFor(thirdRead.fetch).deps)
  assert.deepEqual(none, { summary: '0 files', rows: [] })
  await assert.rejects(plugin.run({ action: 'Explode' }, config, depsFor(thirdRead.fetch).deps), /is not one of/)
})

test('a baseUrl given as a bare origin tries /files, then /drive/v3/files, and keeps the one that worked for page 2', async () => {
  const { fetch, calls } = recorder([
    json({ error: { code: 404, message: 'Not Found' } }, 404),
    json({ files: [item({ id: 'one', name: 'One.txt' })], nextPageToken: 'next' }),
    json({ files: [item({ id: 'two', name: 'Two.txt' })] }),
  ])
  const { deps } = depsFor(fetch)
  const result = await plugin.run({}, { ...config, baseUrl: 'http://127.0.0.1:4010' }, deps)
  assert.equal(result.summary, '2 files')
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ['/files', '/drive/v3/files', '/drive/v3/files'])
  assert.equal(new URL(calls[2].url).searchParams.get('pageToken'), 'next')
  assert.equal(new URL(calls[2].url).searchParams.get('q'), "'folder-123' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'")
  for (const call of calls) assert.equal(call.options.headers.Authorization, `Bearer ${TOKEN}`)

  const notFound = recorder([json({ error: { code: 404, message: 'Not Found' } }, 404)])
  await assert.rejects(plugin.run({}, { ...config, baseUrl: 'https://drive.example.test' }, depsFor(notFound.fetch).deps), /could not find that folder or endpoint.*`folderId`, `baseUrl` and `token`.*Nothing was listed/s)
  assert.equal(notFound.calls.length, 2)

  const defaultOnly = recorder([json({ error: { code: 404, message: 'Not Found' } }, 404)])
  await assert.rejects(plugin.run({}, { token: TOKEN, folderId: 'folder-123', baseUrl: '' }, depsFor(defaultOnly.fetch).deps), /could not find that folder or endpoint/)
  assert.deepEqual(defaultOnly.calls.map(call => new URL(call.url).origin + new URL(call.url).pathname), ['https://www.googleapis.com/drive/v3/files'])
})

test('missing, refused and rejected requests are explained without leaking the token', async () => {
  const cases = [
    [401, { error: { code: 401, message: 'Invalid Credentials' } }, /refused the access token \(HTTP 401\).*invalid or expired.*`token` setting/s],
    [403, { error: { code: 403, message: 'The user does not have sufficient permissions for this file.', errors: [{ reason: 'insufficientPermissions' }] } }, /refused access to this folder \(HTTP 403.*sufficient permissions.*`token` setting/s],
    [400, { error: { code: 400, message: 'Invalid Value', errors: [{ reason: 'invalid' }] } }, /rejected the request \(HTTP 400: Invalid Value\).*`folderId` and `baseUrl`/s],
    [418, { error: { code: 418, message: 'I am a teapot' } }, /HTTP 418 while reading this folder: I am a teapot.*Nothing was listed/s],
  ]
  for (const [status, body, pattern] of cases) {
    const { fetch, calls } = recorder([json(body, status)])
    const { deps, sleeps } = depsFor(fetch)
    await assert.rejects(plugin.readFolderFiles(config, deps), error => {
      assert.match(error.message, pattern)
      assert.equal(error.message.includes(TOKEN), false)
      return true
    })
    assert.equal(calls.length, 1)
    assert.deepEqual(sleeps, [])
  }
  const network = recorder([async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }) }])
  await assert.rejects(plugin.readFolderFiles(config, depsFor(network.fetch).deps), error => {
    assert.match(error.message, /Could not reach Google Drive at https:\/\/drive\.example\.test/)
    assert.match(error.message, /network connection and the `baseUrl` setting \(ENOTFOUND\)/)
    assert.equal(error.message.includes(TOKEN), false)
    return true
  })
  assert.equal(network.calls.length, 1)
})

test('429 honors Retry-After in seconds or as an HTTP date, then succeeds', async () => {
  const limit = () => json({ error: { code: 429, message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } }, 429, { 'retry-after': '2' })
  const { fetch, calls } = recorder([limit, json({ files: [item()] })])
  const { deps, sleeps } = depsFor(fetch)
  const files = await plugin.readFolderFiles(config, deps)
  assert.equal(files.length, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(sleeps, [2000])
  assert.equal(calls[1].url, calls[0].url)
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${TOKEN}`)

  const now = Date.UTC(2026, 11, 18, 10, 0, 0)
  const httpDate = new Date(now + 3000).toUTCString()
  const second = recorder([json({ error: { code: 429, message: 'Rate Limit Exceeded' } }, 429, { 'retry-after': httpDate }), json({ files: [] })])
  const secondDeps = depsFor(second.fetch, { now: () => now })
  await plugin.readFolderFiles(config, secondDeps.deps)
  assert.deepEqual(secondDeps.sleeps, [3000])
  assert.equal(second.calls.length, 2)
})

test('a rate-limit 403 is retried; a permission 403 is not', async () => {
  const limited = recorder([
    json({ error: { code: 403, message: 'User Rate Limit Exceeded', errors: [{ reason: 'userRateLimitExceeded' }] } }, 403),
    json({ files: [item()] }),
  ])
  const limitedDeps = depsFor(limited.fetch)
  assert.equal((await plugin.readFolderFiles(config, limitedDeps.deps)).length, 1)
  assert.equal(limited.calls.length, 2)
  assert.deepEqual(limitedDeps.sleeps, [500])

  const quota = recorder([
    json({ error: { code: 403, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, 403, { 'retry-after': '1' }),
    json({ files: [] }),
  ])
  const quotaDeps = depsFor(quota.fetch)
  await plugin.readFolderFiles(config, quotaDeps.deps)
  assert.deepEqual(quotaDeps.sleeps, [1000])

  const denied = recorder([json({ error: { code: 403, message: 'Forbidden', errors: [{ reason: 'forbidden' }] } }, 403)])
  const deniedDeps = depsFor(denied.fetch)
  await assert.rejects(plugin.readFolderFiles(config, deniedDeps.deps), /refused access to this folder \(HTTP 403: Forbidden\)/)
  assert.equal(denied.calls.length, 1)
  assert.deepEqual(deniedDeps.sleeps, [])
})

test('server failures back off exponentially with jitter and stop after three retries', async () => {
  const { fetch, calls } = recorder([json({ error: { code: 503, message: 'Backend Error' } }, 503), json({ files: [item()] })])
  const first = depsFor(fetch, { random: () => 0.5 })
  assert.equal((await plugin.readFolderFiles(config, first.deps)).length, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(first.sleeps, [750])

  const always = recorder([json({ error: { code: 503, message: 'The service is currently unavailable.' } }, 503)])
  const exhausted = depsFor(always.fetch, { random: () => 0 })
  await assert.rejects(plugin.readFolderFiles(config, exhausted.deps), error => {
    assert.match(error.message, /still unavailable \(HTTP 503\) after 3 retries/)
    assert.equal(error.message.includes(TOKEN), false)
    return true
  })
  assert.equal(always.calls.length, 4)
  assert.deepEqual(exhausted.sleeps, [500, 1000, 2000])

  const limited = recorder([json({ error: { code: 429, message: 'Rate Limit Exceeded' } }, 429)])
  const limitedDeps = depsFor(limited.fetch, { random: () => 0.999999 })
  await assert.rejects(plugin.readFolderFiles(config, limitedDeps.deps), /still limiting requests \(HTTP 429\) after 3 retries/)
  assert.equal(limited.calls.length, 4)
  assert.deepEqual(limitedDeps.sleeps, [999, 1499, 2499])

  const badHeader = recorder([json({}, 500, { 'retry-after': 'soon' }), json({ files: [] })])
  const badDeps = depsFor(badHeader.fetch)
  await plugin.readFolderFiles(config, badDeps.deps)
  assert.deepEqual(badDeps.sleeps, [500])
})

test('a requested wait over 60 seconds is reported instead of waited out', async () => {
  for (const header of ['61', new Date(1_700_000_120_000).toUTCString()]) {
    const { fetch, calls } = recorder([json({ error: { code: 429, message: 'Rate Limit Exceeded' } }, 429, { 'retry-after': header })])
    const { deps, sleeps } = depsFor(fetch)
    await assert.rejects(plugin.readFolderFiles(config, deps), /asked us to wait (61|120) seconds \(HTTP 429\).*Nothing was listed/s)
    assert.equal(calls.length, 1)
    assert.deepEqual(sleeps, [])
  }
  assert.equal(plugin.retryAfterMs(new Headers({ 'retry-after': '0' })), 0)
  assert.equal(plugin.retryAfterMs(new Headers(), 0), null)
  assert.equal(plugin.retryAfterMs(new Headers({ 'retry-after': 'nonsense' }), 0), null)
})

test('a failure on a later page rejects the whole read and never returns the earlier pages', async () => {
  const { fetch, calls } = recorder([
    json({ files: [item({ id: 'first', name: 'First page.txt' })], nextPageToken: 'second' }),
    json({ error: { code: 401, message: 'Invalid Credentials' } }, 401),
  ])
  const { deps } = depsFor(fetch)
  await assert.rejects(plugin.readFolderFiles(config, deps), /refused the access token/)
  assert.equal(calls.length, 2)
  assert.equal(new URL(calls[1].url).searchParams.get('pageToken'), 'second')

  const repeated = recorder([
    json({ files: [item()], nextPageToken: 'same' }),
    json({ files: [item()], nextPageToken: 'same' }),
  ])
  await assert.rejects(plugin.readFolderFiles(config, depsFor(repeated.fetch).deps), /repeated a page token.*Nothing was listed/s)
  assert.equal(repeated.calls.length, 2)
})

test('the plugin registers the drive_sweeper tool and its route when dsh has a web server', () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx, config)
  assert.deepEqual(tools.map(t => t.name), ['drive_sweeper'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.equal(routes[0].kind, 'exact')
  assert.equal(plugin.ROUTE, '/drive-sweeper/run')
})

test('the route gives the screen the same rows as run, and a reason alone when it fails', async () => {
  const call = async (method, body, cfg = config, reply = () => json({ files: [item({ name: 'Report.pdf', size: '12288' })] })) => {
    const { fetch, calls } = recorder([reply])
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    const { deps } = depsFor(fetch)
    await plugin.handle(req, res, cfg, deps)
    return { res, calls }
  }
  const ok = await call('POST', JSON.stringify({ action: 'Search', nameContains: 'report' }))
  assert.equal(ok.res.statusCode, 200)
  assert.deepEqual(ok.res.body, { summary: '1 file', rows: [{ Name: 'Report.pdf', Size: '12 KB', 'Last changed': 'Dec 18, 2026', Link: 'https://drive.google.com/file/d/file-1/view' }] })

  const unfiltered = await call('POST', '{}')
  assert.equal(unfiltered.res.body.summary, '1 file')

  const bad = await call('POST', 'not json')
  assert.equal(bad.res.statusCode, 400)
  assert.ok(bad.res.body.error)
  assert.equal('rows' in bad.res.body, false)

  const array = await call('POST', '[]')
  assert.equal(array.res.statusCode, 400)
  assert.equal(array.calls.length, 0)

  const wrongMethod = await call('GET', '')
  assert.equal(wrongMethod.res.statusCode, 405)
  assert.equal(wrongMethod.calls.length, 0)

  const missing = await call('POST', '{}', { token: '', folderId: '' })
  assert.equal(missing.res.statusCode, 400)
  assert.match(missing.res.body.error, /No Google Drive access token is set/)
  assert.equal(missing.calls.length, 0)
  assert.equal('rows' in missing.res.body, false)
})

test('real HTTP against a local Drive-shaped server: tool, route and page 2 all work', async () => {
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }))
    }
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname !== '/drive/v3/files') {
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { code: 404, message: 'File not found' } }))
    }
    const second = url.searchParams.get('pageToken') === 'next-page'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(second
      ? { files: [{ ...item({ id: 'doc', name: 'Report Outline', size: undefined, mimeType: 'application/vnd.google-apps.document' }) }] }
      : { files: [item({ id: 'pdf', name: 'Quarterly Report.pdf', size: '12288', mimeType: 'application/pdf' })], nextPageToken: 'next-page' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const cfg = { ...config, baseUrl: `http://127.0.0.1:${address.port}/drive/v3` }
  try {
    const result = await plugin.run({ nameContains: 'report' }, cfg)
    assert.equal(result.summary, '2 files')
    assert.deepEqual(result.rows.map(row => [row.Name, row.Size]), [['Quarterly Report.pdf', '12 KB'], ['Report Outline', '—']])
    assert.equal(requests.length, 2)
    assert.equal(requests[0].method, 'GET')
    assert.equal(requests[0].auth, `Bearer ${TOKEN}`)
    const firstUrl = new URL(requests[0].url, 'http://127.0.0.1')
    assert.equal(firstUrl.searchParams.get('q'), "'folder-123' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'")
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
