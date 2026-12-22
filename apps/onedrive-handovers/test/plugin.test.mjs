import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../index.js'

const REFUSED = 'Microsoft Graph refused the access token (HTTP 401). Check the connector\'s token setting; it may be wrong or expired.'
const UNREADABLE_REQUEST = 'The upload request could not be read. Choose the file again, then press Upload.'

// A stand-in for the connector's microsoftGraph service. It records exactly what the app hands it.
function fakeSource(reply = {}) {
  const calls = []
  return {
    calls,
    async uploadFile(input) {
      calls.push({ name: input.name, bytes: Buffer.from(input.bytes) })
      if (typeof reply === 'function') return reply(input)
      const completed = { name: input.name, size: input.bytes.length, ...reply }
      if (!Object.hasOwn(reply, 'message')) completed.message = `Uploaded ${completed.name}, ${completed.size} bytes`
      return completed
    },
  }
}

function loaded(source) {
  const tools = []
  const routes = []
  const injections = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    inject(names, use) {
      injections.push([...names])
      const scoped = {
        effect(start) { const stop = start(); return typeof stop === 'function' ? stop : () => {} },
        tools: ctx.tools,
      }
      if (names.includes(plugin.SERVICE)) scoped.microsoftGraph = source
      if (names.includes('webServer')) scoped.webServer = { register: route => { routes.push(route); return () => {} } }
      use(scoped)
    },
  }
  plugin.apply(ctx)
  return { tools, routes, injections }
}

/** A deterministic binary sample of any length, holding every byte value. */
function patterned(length, seed = 0x12345678) {
  const bytes = Buffer.allocUnsafe(length)
  let x = seed >>> 0
  for (let i = 0; i < length; i += 1) {
    x ^= (x << 13) >>> 0
    x = (x ^ (x >>> 17)) >>> 0
    x ^= (x << 5) >>> 0
    x >>= 0
    bytes[i] = x & 0xff
  }
  return bytes
}

// The browser sends the chosen file's bytes as the whole request body and its name in x-file-name.
const call = async (method, body, options = {}) => {
  const req = Object.assign(Readable.from(Array.isArray(body) ? body : [body ?? Buffer.alloc(0)]), {
    method,
    headers: options.headers ?? {},
  })
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(key, value) { this.headers[key] = value },
    end(text) { this.text = text; this.body = JSON.parse(text) },
  }
  await plugin.handle(req, res, { source: options.source })
  return res
}

const named = name => ({ 'x-file-name': encodeURIComponent(name) })
const notes = Buffer.alloc(1024, 'n')

test('the app registers its one tool and its one route, and asks for the connector service by name', () => {
  const source = fakeSource()
  const { tools, routes, injections } = loaded(source)
  assert.equal(plugin.name, 'onedrive-handovers')
  assert.deepEqual(plugin.inject, ['tools'])
  assert.deepEqual(injections, [['microsoftGraph'], ['webServer']])
  assert.deepEqual(tools.map(tool => tool.name), ['onedrive_handovers_run'])
  assert.deepEqual(tools[0].parameters.required, ['fileToUpload'])
  assert.deepEqual(routes.map(route => [route.kind, route.path, route.match]), [['exact', '/onedrive-handovers/run', 'exact']])
  assert.equal(typeof routes[0].handler, 'function')
  assert.equal(tools[0].output.render({}, { summary: 'Uploaded notes.txt, 1024 bytes', name: 'notes.txt', size: 1024 })[0].text, 'Uploaded notes.txt, 1024 bytes')
})

test('run hands the exact bytes and name to the connector, and returns its one completion line', async () => {
  const source = fakeSource()
  const answer = await plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, source })
  assert.deepEqual(answer, { summary: 'Uploaded notes.txt, 1024 bytes', name: 'notes.txt', size: 1024 })
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].name, 'notes.txt')
  assert.equal(Buffer.compare(source.calls[0].bytes, notes), 0)
  assert.deepEqual(await plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, action: 'Upload', source }), answer)
  // Any Uint8Array view is accepted, including one with a byte offset inside a larger buffer.
  const view = new Uint8Array(notes.buffer, notes.byteOffset, notes.byteLength)
  assert.deepEqual(await plugin.run({ fileToUpload: { name: 'notes.txt', bytes: view }, source }), answer)
  assert.equal(Buffer.compare(source.calls[2].bytes, notes), 0)
})

test('a renamed upload reports the name and size the connector completed with', async () => {
  const source = fakeSource({ name: 'notes (1).txt', size: 1024, message: 'Uploaded notes (1).txt, 1024 bytes' })
  assert.deepEqual(await plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, source }), { summary: 'Uploaded notes (1).txt, 1024 bytes', name: 'notes (1).txt', size: 1024 })
  const silent = fakeSource({ name: 'notes (1).txt', size: 1024, message: '' })
  assert.deepEqual(await plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, source: silent }), { summary: 'Uploaded notes (1).txt, 1024 bytes', name: 'notes (1).txt', size: 1024 })
})

test('run refuses anything but Upload and never calls the connector for a bad request', async () => {
  const source = fakeSource()
  await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, action: 'Explode', source }), /"Explode" is not one of Upload/)
  await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, action: 'upload', source }), /is not one of Upload/)
  for (const file of [undefined, null, {}, { name: 'notes.txt', bytes: 'text' }, { name: '', bytes: notes }, { name: '   ', bytes: notes }]) {
    await assert.rejects(plugin.run({ fileToUpload: file, source }), /Choose a file first, then press Upload\./)
  }
  await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt' }, source }), /The file notes\.txt could not be read\. Choose it again\./)
  assert.equal(source.calls.length, 0)
})

test('run explains a missing connector and lets a connector failure through without claiming success', async () => {
  await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes } }), /needs the Microsoft Graph connector\. Install and enable it under Plugins/)
  const failing = { async uploadFile() { const problem = new Error(REFUSED); problem.status = 401; throw problem } }
  await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, source: failing }), error => error.status === 401 && error.message === REFUSED)
  for (const reply of [null, {}, { name: 'notes.txt', size: -1 }, { name: 'notes.txt', size: 1.5 }, { name: '', size: 1 }]) {
    const source = { async uploadFile() { return reply } }
    await assert.rejects(plugin.run({ fileToUpload: { name: 'notes.txt', bytes: notes }, source }), /Microsoft Graph did not report the uploaded file\. Try again\./)
  }
})

test('run imposes no size limit: a 2,500,000-byte file and an empty file both reach the connector intact', async () => {
  const source = fakeSource()
  const large = patterned(2_500_000)
  const answer = await plugin.run({ fileToUpload: { name: 'large-handover.bin', bytes: large }, source })
  assert.deepEqual(answer, { summary: 'Uploaded large-handover.bin, 2500000 bytes', name: 'large-handover.bin', size: 2_500_000 })
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].name, 'large-handover.bin')
  assert.equal(source.calls[0].bytes.length, 2_500_000)
  assert.equal(Buffer.compare(source.calls[0].bytes, large), 0)
  const empty = await plugin.run({ fileToUpload: { name: 'empty.txt', bytes: Buffer.alloc(0) }, source })
  assert.deepEqual(empty, { summary: 'Uploaded empty.txt, 0 bytes', name: 'empty.txt', size: 0 })
  assert.equal(source.calls[1].bytes.length, 0)
})

test('the route uploads the raw request body through run and answers with its result', async () => {
  const source = fakeSource()
  const res = await call('POST', notes, { source, headers: named('notes.txt') })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { summary: 'Uploaded notes.txt, 1024 bytes', name: 'notes.txt', size: 1024 })
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].name, 'notes.txt')
  assert.equal(Buffer.compare(source.calls[0].bytes, notes), 0)
})

test('the route reads a binary body split across chunks, keeps its bytes in order and decodes the header name', async () => {
  const source = fakeSource()
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
  const pieces = [bytes.subarray(0, 1), bytes.subarray(1, 7), bytes.subarray(7, 128), bytes.subarray(128)]
  const name = 'résumé 50% #1 — handover.bin'
  const res = await call('POST', pieces, { source, headers: named(name) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.name, name)
  assert.equal(res.body.summary, `Uploaded ${name}, 256 bytes`)
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].name, name)
  assert.equal(Buffer.compare(source.calls[0].bytes, bytes), 0)
})

test('the route passes a multi-megabyte binary body through unchanged, with no fixed envelope', async () => {
  const source = fakeSource()
  const large = patterned(2_500_000)
  const pieces = []
  for (let offset = 0; offset < large.length; offset += 100_003) pieces.push(large.subarray(offset, Math.min(offset + 100_003, large.length)))
  const res = await call('POST', pieces, { source, headers: named('large-handover.bin') })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { summary: 'Uploaded large-handover.bin, 2500000 bytes', name: 'large-handover.bin', size: 2_500_000 })
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].bytes.length, 2_500_000)
  assert.equal(Buffer.compare(source.calls[0].bytes, large), 0)
})

test('the route accepts a zero-byte file as an empty body', async () => {
  const source = fakeSource()
  for (const body of [Buffer.alloc(0), []]) {
    const res = await call('POST', body, { source, headers: named('empty.txt') })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body, { summary: 'Uploaded empty.txt, 0 bytes', name: 'empty.txt', size: 0 })
  }
  assert.equal(source.calls.length, 2)
  assert.equal(source.calls[0].bytes.length, 0)
})

test('the route refuses other methods, a missing or malformed file name, and an unreadable body with a reason', async () => {
  const source = fakeSource()
  const method = await call('GET', '', { source })
  assert.equal(method.statusCode, 405)
  assert.match(method.body.error, /Use POST/)
  for (const headers of [{}, { 'x-file-name': '' }, named('   ')]) {
    const res = await call('POST', notes, { source, headers })
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.error, 'Choose a file first, then press Upload.')
    assert.equal('summary' in res.body, false)
  }
  for (const header of ['%E0%A4%A', '%ZZ', '%']) {
    const res = await call('POST', notes, { source, headers: { 'x-file-name': header } })
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.error, UNREADABLE_REQUEST)
  }
  const broken = new Readable({ read() { this.destroy(new Error('connection lost')) } })
  broken.method = 'POST'
  broken.headers = named('notes.txt')
  const res = { setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await plugin.handle(broken, res, { source })
  assert.deepEqual(res.body, { error: UNREADABLE_REQUEST })
  assert.equal(source.calls.length, 0)
})

test('the route names a missing connector, carries a connector error word for word, and never adds a success line', async () => {
  const noConnector = await call('POST', notes, { headers: named('notes.txt') })
  assert.equal(noConnector.statusCode, 400)
  assert.match(noConnector.body.error, /needs the Microsoft Graph connector/)
  const source = { async uploadFile() { throw Object.assign(new Error(REFUSED), { status: 401 }) } }
  const res = await call('POST', notes, { source, headers: named('notes.txt') })
  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { error: REFUSED })
  assert.equal('summary' in res.body, false)
  const renamed = fakeSource({ name: 'notes (1).txt', size: 1024 })
  const conflict = await call('POST', notes, { source: renamed, headers: named('notes.txt') })
  assert.equal(conflict.statusCode, 200)
  assert.equal(conflict.body.summary, 'Uploaded notes (1).txt, 1024 bytes')
})

test('the registered tool reads a workspace file and uploads those exact bytes through the same operation', async () => {
  const source = fakeSource()
  const { tools } = loaded(source)
  const answer = await tools[0].execute({ fileToUpload: 'notes.txt' })
  assert.deepEqual(answer, { summary: 'Uploaded notes.txt, 1024 bytes', name: 'notes.txt', size: 1024 })
  assert.equal(source.calls.length, 1)
  assert.equal(source.calls[0].name, 'notes.txt')
  const sample = await readFile(new URL('../notes.txt', import.meta.url))
  assert.equal(sample.length, 1024)
  assert.equal(Buffer.compare(source.calls[0].bytes, sample), 0)
})

test('the registered tool has no size cap, and still names its own missing or unreadable paths without calling the connector', async () => {
  const source = fakeSource()
  const { tools } = loaded(source)
  for (const args of [{}, { fileToUpload: 5 }]) {
    await assert.rejects(tools[0].execute(args), /missing required property|invalid arguments/)
  }
  for (const args of [{ fileToUpload: '   ' }, { fileToUpload: '' }]) {
    await assert.rejects(tools[0].execute(args), /Give the path of a workspace file to upload\./)
  }
  await assert.rejects(tools[0].execute({ fileToUpload: 'test/no-such-handover.txt' }), /The file to upload was not found: test\/no-such-handover\.txt/)
  await assert.rejects(tools[0].execute({ fileToUpload: 'test' }), /The path to upload is not a file: test/)
  assert.equal(source.calls.length, 0)
  const folder = await mkdtemp(join(tmpdir(), 'onedrive-handovers-test-'))
  const big = join(folder, 'large-handover.bin')
  const large = patterned(2_500_000)
  await writeFile(big, large)
  try {
    const answer = await tools[0].execute({ fileToUpload: big })
    assert.deepEqual(answer, { summary: 'Uploaded large-handover.bin, 2500000 bytes', name: 'large-handover.bin', size: 2_500_000 })
    assert.equal(source.calls.length, 1)
    assert.equal(source.calls[0].name, 'large-handover.bin')
    assert.equal(source.calls[0].bytes.length, 2_500_000)
    assert.equal(Buffer.compare(source.calls[0].bytes, large), 0)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('the registered route reaches the connector while it is present, and says it is missing after it goes away', async () => {
  const source = fakeSource()
  const stops = []
  const tools = [], routes = []
  const ctx = {
    tools: { register: tool => { tools.push(tool); return () => {} } },
    inject(names, use) {
      const scoped = {
        effect(start) { const stop = start(); stops.push(stop); return stop },
        tools: ctx.tools,
      }
      if (names.includes(plugin.SERVICE)) scoped.microsoftGraph = source
      if (names.includes('webServer')) scoped.webServer = { register: route => { routes.push(route); return () => {} } }
      use(scoped)
    },
  }
  plugin.apply(ctx)
  const req = () => Object.assign(Readable.from([notes]), { method: 'POST', headers: named('notes.txt') })
  const res = { setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await routes[0].handler(req(), res)
  assert.equal(res.body.summary, 'Uploaded notes.txt, 1024 bytes')
  for (const stop of stops) if (typeof stop === 'function') stop()
  const missing = { setHeader() {}, end(text) { this.body = JSON.parse(text) } }
  await routes[0].handler(req(), missing)
  assert.match(missing.body.error, /needs the Microsoft Graph connector/)
  assert.equal(source.calls.length, 1)
})
