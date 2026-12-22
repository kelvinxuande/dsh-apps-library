import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import * as plugin from '../index.js'

const TOKEN = 'graph-test-token'
const GRAPH = 'https://graph.example.test/v1.0'
const config = (more = {}) => ({ ...plugin.Config({ token: TOKEN }), ...more })
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
})
const driveItem = (name, size, id) => ({
  id, name, size, lastModifiedDateTime: '2026-12-18T16:20:00Z', webUrl: `https://standin.example.test/${encodeURIComponent(name)}`,
  file: { mimeType: 'application/octet-stream' },
})
const runtime = () => {
  const calls = []
  const sleeps = []
  return {
    calls, sleeps,
    sleep: async ms => { sleeps.push(ms) },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), init })
      throw new Error('The scripted stand-in has no reply for this request')
    },
  }
}

test('registers both tools and provides one service with the same two operations', () => {
  const tools = []
  const provided = {}
  const ctx = {
    provide: (name, value) => { provided[name] = value },
    tools: { register: tool => { tools.push(tool); return () => {} } },
  }
  plugin.apply(ctx, config())
  assert.deepEqual(tools.map(tool => tool.name), ['microsoft_graph_list_files', 'microsoft_graph_upload_file'])
  assert.deepEqual(Object.keys(provided[plugin.SERVICE]).sort(), ['listFiles', 'uploadFile'])
  assert.equal(typeof provided[plugin.SERVICE].listFiles, 'function')
  assert.equal(typeof provided[plugin.SERVICE].uploadFile, 'function')
  assert.deepEqual(tools[0].parameters.required ?? [], [])
  assert.deepEqual(tools[1].parameters.required, ['path'])
  assert.equal(tools[0].output.render({}, { folder: 'Handovers', count: 5, files: [{ name: 'Final checklist.txt', size: 2048 }] })[0].text, 'Found 5 files in Handovers.\n- Final checklist.txt (2048 bytes)')
  assert.equal(tools[1].output.render({}, { name: 'notes.txt', size: 1024, message: 'Uploaded notes.txt, 1024 bytes' })[0].text, 'Uploaded notes.txt, 1024 bytes')
  assert.equal(plugin.Config({}).token, '')
  assert.equal(plugin.Config({}).baseUrl, plugin.DEFAULT_BASE_URL)
  assert.equal(plugin.DEFAULT_FOLDER, 'Handovers')
  assert.equal(plugin.FRAGMENT_SIZE, 327680)
})

test('normalizes the Graph root, appending v1.0 to a bare host', () => {
  assert.equal(plugin.resolveBaseUrl(), 'https://graph.microsoft.com/v1.0')
  assert.equal(plugin.resolveBaseUrl('https://graph.microsoft.com'), 'https://graph.microsoft.com/v1.0')
  assert.equal(plugin.resolveBaseUrl('https://graph.microsoft.com/'), 'https://graph.microsoft.com/v1.0')
  assert.equal(plugin.resolveBaseUrl('https://graph.microsoft.com/v1.0///'), 'https://graph.microsoft.com/v1.0')
  assert.equal(plugin.resolveBaseUrl('http://127.0.0.1:4321'), 'http://127.0.0.1:4321/v1.0')
  assert.equal(plugin.resolveBaseUrl('http://127.0.0.1:4321/graph'), 'http://127.0.0.1:4321/graph')
  assert.throws(() => plugin.resolveBaseUrl('not a url'), /baseUrl/)
  assert.throws(() => plugin.resolveBaseUrl('https://user:secret@graph.example.test'), /credentials/)
})

test('a missing or blank token is refused before any request', async () => {
  for (const token of ['', '   ', undefined]) {
    let called = false
    const fetchImpl = async () => { called = true; return json(200, { value: [] }) }
    await assert.rejects(plugin.listFiles({ token, baseUrl: GRAPH }, 'Handovers', { fetchImpl, sleep: async () => {} }), /token/)
    await assert.rejects(plugin.uploadFile({ token, baseUrl: GRAPH }, { name: 'notes.txt', bytes: Buffer.alloc(1) }, { fetchImpl, sleep: async () => {} }), /token/)
    assert.equal(called, false)
  }
})

test('lists every file across pages, skipping folders and packages, and waits out a 429', async () => {
  const p1 = [
    driveItem('Handover summary.docx', 48213, '1'),
    driveItem('Onboarding checklist.pdf', 208744, '2'),
    driveItem('Payroll contacts.xlsx', 16722, '3'),
    { id: '4', name: 'Archive', size: 0, folder: { childCount: 2 } },
  ]
  const p2 = [
    driveItem('Final checklist.txt', 2048, '5'),
    { id: '6', name: 'Quick Notes', size: 0, package: { type: 'oneNote' } },
  ]
  const p3 = [driveItem('Handover notes.md', 5120, '7')]
  const page2 = `${GRAPH}/me/drive/root:/Handovers:/children?page=2`
  const page3 = `${GRAPH}/me/drive/root:/Handovers:/children?page=3`
  const rt = runtime()
  rt.fetchImpl = async (url, init = {}) => {
    rt.calls.push({ url: String(url), init })
    const at = rt.calls.length
    if (at === 1) return json(200, { value: p1, '@odata.nextLink': page2 })
    if (at === 2) return json(429, { error: { code: 'TooManyRequests', message: 'Too many requests.' } }, { 'Retry-After': '1' })
    if (at === 3) return json(200, { value: p2, '@odata.nextLink': page3 })
    if (at === 4) return json(200, { value: p3 })
    throw new Error('unexpected request')
  }
  const result = await plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), undefined, rt)
  assert.equal(result.folder, 'Handovers')
  assert.equal(result.count, 5)
  assert.deepEqual(result.files.map(file => file.name), ['Handover summary.docx', 'Onboarding checklist.pdf', 'Payroll contacts.xlsx', 'Final checklist.txt', 'Handover notes.md'])
  assert.deepEqual(result.files.find(file => file.name === 'Final checklist.txt'), {
    name: 'Final checklist.txt', size: 2048, id: '5', lastModifiedDateTime: '2026-12-18T16:20:00Z',
    webUrl: 'https://standin.example.test/Final%20checklist.txt',
  })
  const page1 = `${GRAPH}/me/drive/root:/Handovers:/children`
  assert.deepEqual(rt.calls.map(call => call.url), [page1, page2, page2, page3])
  assert.deepEqual(rt.sleeps, [1000])
  for (const call of rt.calls) {
    assert.equal(call.init.method, 'GET')
    assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`)
  }
})

test('encodes folder paths and addresses the drive root without a colon path', async () => {
  for (const folder of ['', '/', 'root', ' ROOT / ']) {
    const rt = runtime()
    rt.fetchImpl = async (url, init) => { rt.calls.push({ url: String(url), init }); return json(200, { value: [] }) }
    const result = await plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), folder, rt)
    assert.equal(rt.calls[0].url, `${GRAPH}/me/drive/root/children`)
    assert.deepEqual(result, { folder: 'root', count: 0, files: [] })
  }
  const rt = runtime()
  rt.fetchImpl = async (url, init) => { rt.calls.push({ url: String(url), init }); return json(200, { value: [] }) }
  const result = await plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), 'Archive/Handovers 2026', rt)
  assert.equal(rt.calls[0].url, `${GRAPH}/me/drive/root:/Archive/Handovers%202026:/children`)
  assert.equal(result.folder, 'Archive/Handovers 2026')
})

test('resolves a relative nextLink against the current page but refuses another origin', async () => {
  const rt = runtime()
  rt.fetchImpl = async (url, init) => {
    rt.calls.push({ url: String(url), init })
    if (rt.calls.length === 1) return json(200, { value: [], '@odata.nextLink': '/v1.0/me/drive/root:/Handovers:/children?skiptoken=next' })
    return json(200, { value: [driveItem('Final checklist.txt', 2048, '9')] })
  }
  const result = await plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), undefined, rt)
  assert.equal(rt.calls[1].url, 'https://graph.example.test/v1.0/me/drive/root:/Handovers:/children?skiptoken=next')
  assert.equal(result.count, 1)

  const leak = runtime()
  leak.fetchImpl = async (url, init) => {
    leak.calls.push({ url: String(url), init })
    return json(200, { value: [], '@odata.nextLink': 'https://elsewhere.example.test/steal' })
  }
  await assert.rejects(plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), undefined, leak), /other origin/)
  assert.equal(leak.calls.length, 1)

  const loop = runtime()
  loop.fetchImpl = async (url, init) => {
    loop.calls.push({ url: String(url), init })
    return json(200, { value: [], '@odata.nextLink': 'https://graph.example.test/v1.0/me/drive/root:/Handovers:/children' })
  }
  await assert.rejects(plugin.listFiles(config({ baseUrl: 'https://graph.example.test' }), undefined, loop), /repeated a page link/)
  assert.equal(loop.calls.length, 1)
})

test('retries temporary 5xx replies with the retry hint or exponential backoff, up to five retries', async () => {
  const rt = runtime()
  const replies = [
    json(503, { error: { code: 'serviceUnavailable', message: 'Try later.' } }, { 'Retry-After': '3' }),
    json(502, { error: { code: 'badGateway', message: 'Try later.' } }),
    json(200, { value: [] }),
  ]
  rt.fetchImpl = async (url, init) => { rt.calls.push({ url: String(url), init }); return replies[rt.calls.length - 1] }
  assert.deepEqual(await plugin.listFiles(config({ baseUrl: GRAPH }), undefined, rt), { folder: 'Handovers', count: 0, files: [] })
  assert.equal(rt.calls.length, 3)
  assert.deepEqual(rt.sleeps, [3000, 1000])

  const limited = runtime()
  limited.fetchImpl = async (url, init) => {
    limited.calls.push({ url: String(url), init })
    return json(503, { error: { code: 'serviceUnavailable', message: 'Still busy.' } })
  }
  await assert.rejects(plugin.listFiles(config({ baseUrl: GRAPH }), undefined, limited), /still unavailable.*HTTP 503.*after 5 retries/)
  assert.equal(limited.calls.length, 6)
  assert.deepEqual(limited.sleeps, [500, 1000, 2000, 4000, 8000])
})

test('refuses a Retry-After longer than 120 seconds without sleeping or retrying', async () => {
  const rt = runtime()
  rt.fetchImpl = async (url, init) => {
    rt.calls.push({ url: String(url), init })
    return json(429, { error: { code: 'TooManyRequests', message: 'Later.' } }, { 'Retry-After': '121' })
  }
  await assert.rejects(plugin.listFiles(config({ baseUrl: GRAPH }), undefined, rt), /121 seconds.*120 seconds/)
  assert.equal(rt.calls.length, 1)
  assert.deepEqual(rt.sleeps, [])
})

test('reports a wrong token as the exact HTTP 401 message and never exposes it', async () => {
  const rt = runtime()
  rt.token = 'do-not-leak-this-token'
  rt.fetchImpl = async (url, init) => {
    rt.calls.push({ url: String(url), init })
    return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token is empty or invalid.' } })
  }
  const error = await plugin.listFiles({ token: rt.token, baseUrl: GRAPH }, undefined, rt).catch(caught => caught)
  assert.equal(error.message, 'Microsoft Graph refused the access token (HTTP 401). Check the connector\'s token setting; it may be wrong or expired.')
  assert.equal(error.status, 401)
  assert.equal(error.message.includes(rt.token), false)
  assert.equal(rt.calls.length, 1)

  const forbidden = runtime()
  forbidden.fetchImpl = async () => json(403, { error: { code: 'accessDenied', message: `Token ${TOKEN} cannot read this folder.` } })
  await assert.rejects(plugin.listFiles(config({ baseUrl: GRAPH }), undefined, forbidden), error => {
    assert.match(error.message, /HTTP 403/)
    assert.match(error.message, /Files\.Read/)
    assert.equal(error.message.includes(TOKEN), false)
    assert.match(error.message, /\[redacted\]/)
    return true
  })
})

test('uploads a small file through a session, then one final PUT with no Authorization header', async () => {
  const bytes = Buffer.alloc(1024, 0x61)
  const rt = runtime()
  const uploadUrl = 'https://upload.example.test/session/abc'
  rt.fetchImpl = async (url, init = {}) => {
    rt.calls.push({ url: String(url), init, body: Buffer.isBuffer(init.body) ? Buffer.from(init.body) : init.body })
    if (rt.calls.length === 1) return json(200, { uploadUrl, expirationDateTime: '2026-12-20T12:00:00Z' })
    return json(201, driveItem('notes.txt', 1024, 'uploaded-1'))
  }
  const result = await plugin.uploadFile(config({ baseUrl: 'https://graph.example.test' }), { name: 'notes.txt', bytes }, rt)
  assert.equal(result.message, 'Uploaded notes.txt, 1024 bytes')
  assert.equal(result.name, 'notes.txt')
  assert.equal(result.size, 1024)
  assert.equal(result.id, 'uploaded-1')
  assert.equal(rt.calls.length, 2)
  const [create, put] = rt.calls
  assert.equal(create.url, 'https://graph.example.test/v1.0/me/drive/root:/Handovers/notes.txt:/createUploadSession')
  assert.equal(create.init.method, 'POST')
  assert.equal(create.init.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(create.init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(create.body), { item: { '@microsoft.graph.conflictBehavior': 'rename', name: 'notes.txt' } })
  assert.equal(put.url, uploadUrl)
  assert.equal(put.init.method, 'PUT')
  assert.deepEqual(put.init.headers, { 'Content-Range': 'bytes 0-1023/1024', 'Content-Length': '1024' })
  assert.equal(Object.keys(put.init.headers).some(name => name.toLowerCase() === 'authorization'), false)
  assert.deepEqual(put.body, bytes)
  assert.deepEqual(rt.sleeps, [])
})

test('uploads 995385 bytes in exactly four sequential fragments and returns the completed size', async () => {
  const bytes = await readFile(new URL('./handover.bin', import.meta.url))
  assert.equal(bytes.length, 995385)
  const expected = [
    ['bytes 0-327679/995385', 327680],
    ['bytes 327680-655359/995385', 327680],
    ['bytes 655360-983039/995385', 327680],
    ['bytes 983040-995384/995385', 12345],
  ]
  const rt = runtime()
  const uploadUrl = 'https://upload.example.test/session/large'
  const pieces = []
  rt.fetchImpl = async (url, init = {}) => {
    rt.calls.push({ url: String(url), init })
    if (rt.calls.length === 1) return json(200, { uploadUrl, expirationDateTime: '2026-12-20T12:00:00Z' })
    const index = rt.calls.length - 2
    pieces.push(Buffer.from(init.body))
    if (index < expected.length - 1) return json(202, { expirationDateTime: '2026-12-20T12:00:00Z', nextExpectedRanges: [`${(index + 1) * 327680}-`] })
    return json(200, driveItem('handover.bin', 995385, 'uploaded-large'))
  }
  const result = await plugin.uploadFile(config({ baseUrl: 'https://graph.example.test' }), { name: 'handover.bin', bytes }, rt)
  assert.equal(result.message, 'Uploaded handover.bin, 995385 bytes')
  assert.equal(result.size, 995385)
  const puts = rt.calls.slice(1)
  assert.equal(puts.length, 4)
  for (let index = 0; index < puts.length; index++) {
    const put = puts[index]
    const [range, length] = expected[index]
    assert.equal(put.url, uploadUrl)
    assert.deepEqual(put.init.headers, { 'Content-Range': range, 'Content-Length': String(length) })
    assert.equal(Object.keys(put.init.headers).includes('Authorization'), false)
    assert.equal(put.init.body.length, length)
    assert.equal(put.init.body.equals(bytes.subarray(index * 327680, index * 327680 + length)), true)
  }
  assert.equal(Buffer.concat(pieces).equals(bytes), true)
  assert.deepEqual(rt.sleeps, [])
})

test('uses the completed driveItem name when rename resolves a conflict, and falls back on an empty final reply', async () => {
  const rename = runtime()
  rename.fetchImpl = async (url, init) => {
    rename.calls.push({ url: String(url), init })
    if (rename.calls.length === 1) return json(200, { uploadUrl: 'https://upload.example.test/session/rename' })
    return json(201, driveItem('notes 1.txt', 1024, 'renamed'))
  }
  const renamed = await plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'notes.txt', bytes: Buffer.alloc(1024, 1) }, rename)
  assert.equal(renamed.message, 'Uploaded notes 1.txt, 1024 bytes')

  const empty = runtime()
  empty.fetchImpl = async (url, init) => {
    empty.calls.push({ url: String(url), init })
    if (empty.calls.length === 1) return json(200, { uploadUrl: 'https://upload.example.test/session/empty' })
    return new Response('', { status: 200 })
  }
  const fallback = await plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'notes.txt', bytes: Buffer.alloc(1024, 1) }, empty)
  assert.equal(fallback.message, 'Uploaded notes.txt, 1024 bytes')
})

test('retries the same fragment after a 429 without advancing the offset', async () => {
  const bytes = Buffer.alloc(327680 + 10, 7)
  const rt = runtime()
  rt.fetchImpl = async (url, init = {}) => {
    rt.calls.push({ url: String(url), init })
    if (rt.calls.length === 1) return json(200, { uploadUrl: 'https://upload.example.test/session/throttled' })
    if (rt.calls.length === 2) return json(429, { error: { code: 'TooManyRequests', message: 'Slow down.' } }, { 'Retry-After': '2' })
    if (rt.calls.length === 3) return json(202, { nextExpectedRanges: ['327680-'] })
    return json(201, driveItem('big.bin', bytes.length, 'done'))
  }
  const result = await plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'big.bin', bytes }, rt)
  assert.equal(result.message, `Uploaded big.bin, ${bytes.length} bytes`)
  assert.deepEqual(rt.calls.slice(1).map(call => call.init.headers['Content-Range']), [
    'bytes 0-327679/327690', 'bytes 0-327679/327690', 'bytes 327680-327689/327690',
  ])
  assert.deepEqual(rt.sleeps, [2000])
})

test('restarts the whole upload from a new session when a fragment answers 404', async () => {
  const bytes = Buffer.alloc(327680 + 10, 3)
  const rt = runtime()
  rt.fetchImpl = async (url, init = {}) => {
    rt.calls.push({ url: String(url), init })
    const at = rt.calls.length
    if (at === 1) return json(200, { uploadUrl: 'https://upload.example.test/session/first' })
    if (at === 2) return json(202, { nextExpectedRanges: ['327680-'] })
    if (at === 3) return json(404, { error: { code: 'itemNotFound', message: 'Session gone.' } })
    if (at === 4) return json(200, { uploadUrl: 'https://upload.example.test/session/second' })
    if (at === 5) return json(202, { nextExpectedRanges: ['327680-'] })
    return json(201, driveItem('restarted.bin', bytes.length, 'done'))
  }
  const result = await plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'restarted.bin', bytes }, rt)
  assert.equal(result.message, `Uploaded restarted.bin, ${bytes.length} bytes`)
  assert.equal(rt.calls[0].init.method, 'POST')
  assert.equal(rt.calls[3].init.method, 'POST')
  assert.equal(rt.calls[4].url, 'https://upload.example.test/session/second')
  assert.equal(rt.calls[4].init.headers['Content-Range'], 'bytes 0-327679/327690')
  assert.equal(rt.calls[5].init.headers['Content-Range'], 'bytes 327680-327689/327690')

  const gone = runtime()
  gone.fetchImpl = async (url, init = {}) => {
    gone.calls.push({ url: String(url), init })
    if (init.method === 'POST') return json(200, { uploadUrl: `https://upload.example.test/session/gone-${gone.calls.length}` })
    return json(404, { error: { code: 'itemNotFound', message: 'Session gone.' } })
  }
  await assert.rejects(plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'never.bin', bytes: Buffer.from('x') }, gone), /restarted the upload twice/)
  assert.equal(gone.calls.filter(call => call.init.method === 'POST').length, 3)
})

test('reports final 409 conflict and 507 storage errors readably without retrying', async () => {
  for (const [status, code, message, pattern] of [
    [409, 'nameAlreadyExists', 'The specified item name already exists.', /name conflict.*HTTP 409, nameAlreadyExists.*The specified item name already exists/],
    [507, 'insufficientStorage', 'The storage limit has been reached.', /insufficient storage.*HTTP 507, insufficientStorage.*The storage limit has been reached/],
  ]) {
    const rt = runtime()
    rt.fetchImpl = async (url, init = {}) => {
      rt.calls.push({ url: String(url), init })
      if (rt.calls.length === 1) return json(200, { uploadUrl: 'https://upload.example.test/session/conflict' })
      return json(status, { error: { code, message } })
    }
    await assert.rejects(plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'notes.txt', bytes: Buffer.from('abc') }, rt), pattern)
    assert.equal(rt.calls.length, 2)
    assert.deepEqual(rt.sleeps, [])
  }
})

test('validates upload names and byte types before touching the network', async () => {
  let called = false
  const rt = { fetchImpl: async () => { called = true }, sleep: async () => {} }
  for (const name of ['', '.', '..', 'folder/notes.txt', 'folder\\notes.txt', 'bad\nname']) {
    await assert.rejects(plugin.uploadFile(config({ baseUrl: GRAPH }), { name, bytes: Buffer.from('x') }, rt), /file name/)
  }
  await assert.rejects(plugin.uploadFile(config({ baseUrl: GRAPH }), { name: 'notes.txt', bytes: 'not bytes' }, rt), /file bytes/)
  await assert.rejects(plugin.uploadFile({ baseUrl: GRAPH }, { name: 'notes.txt', bytes: Buffer.from('x') }, rt), /token/)
  assert.equal(called, false)
})
