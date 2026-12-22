import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as plugin from '../index.js'

const SAMPLE = new URL('./notes.txt', import.meta.url)
const file = (name, size) => ({ type: 'file', name, size, path: `/Intake/${name}` })
const folder = name => ({ type: 'folder', name, path: `/Intake/${name}` })

// The twelve files and two folders of the plan's main example, in Dropbox's returned order.
const TWELVE = [
  file('welcome.txt', 128), folder('Processed'), file('intake-form.pdf', 24576), file('scan-001.png', 184320),
  file('scan-002.png', 192512), file('receipt-acme.pdf', 8192), folder('Originals'), file('budget.xlsx', 20480),
  file('contract-draft.docx', 15360), file('id-scan.jpg', 65536), file('insurance-letter.pdf', 12288),
  file('delivery-log.csv', 512), file('packing-list.csv', 768), file('photo-badge.png', 30720),
]
const TWELVE_ROWS = [
  ['welcome.txt', '128 bytes'], ['intake-form.pdf', '24576 bytes'], ['scan-001.png', '184320 bytes'],
  ['scan-002.png', '192512 bytes'], ['receipt-acme.pdf', '8192 bytes'], ['budget.xlsx', '20480 bytes'],
  ['contract-draft.docx', '15360 bytes'], ['id-scan.jpg', '65536 bytes'], ['insurance-letter.pdf', '12288 bytes'],
  ['delivery-log.csv', '512 bytes'], ['packing-list.csv', '768 bytes'], ['photo-badge.png', '30720 bytes'],
]

/** A stand-in for the connector's service: the same names, and it records every call. */
function serviceFor(entries, { renamed } = {}) {
  let current = [...entries]
  const calls = { lists: [], uploads: [] }
  return {
    calls,
    async listFolder(where) {
      assert.equal(where, '/Intake')
      calls.lists.push(where)
      return { folder: where, count: current.length, pages: 3, entries: [...current] }
    },
    async uploadFile(args) {
      calls.uploads.push(args)
      const name = renamed ?? args.name
      current = [...current, file(name, args.bytes.length)]
      return { name, size: args.bytes.length, folder: '/Intake', path: `/Intake/${name}` }
    },
  }
}

function applyTo(fakeDropbox, withWeb = true) {
  const tools = []
  const routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (names, use) => {
      if (names.includes(plugin.SERVICE) && fakeDropbox === undefined) return
      if (names.includes('webServer') && !withWeb) return
      const scoped = {
        effect: start => start(),
        dropbox: names.includes(plugin.SERVICE) ? fakeDropbox : undefined,
        webServer: names.includes('webServer') ? { register: r => { routes.push(r); return () => {} } } : undefined,
      }
      use(scoped)
    },
  }
  plugin.apply(ctx)
  return { tools, routes }
}

async function callRoute(handler, method, body) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
  await handler(req, res)
  return res
}

test('rowsFrom omits folders and gives each file its name and raw byte size', () => {
  const rows = plugin.rowsFrom({ entries: TWELVE })
  assert.deepEqual(rows.map(row => [row.Name, row.Size]), TWELVE_ROWS)
  assert.equal(rows.length, 12)
  assert.equal(rows.some(row => row.Name === 'Processed' || row.Name === 'Originals'), false)
  assert.deepEqual(plugin.rowsFrom({ entries: [file('zero.bin', 0), file('one.bin', 1)] }), [
    { Name: 'zero.bin', Size: '0 bytes' }, { Name: 'one.bin', Size: '1 bytes' },
  ])
})

test('listing the folder returns the heading, the count in words and the rows from every page', async () => {
  const source = serviceFor(TWELVE)
  const result = await plugin.run({ source })
  assert.deepEqual(source.calls.lists, ['/Intake'])
  assert.equal(result.heading, 'Files in /Intake')
  assert.equal(result.summary, '12 files')
  assert.equal(result.count, '12 files')
  assert.deepEqual(result.rows.map(row => [row.Name, row.Size]), TWELVE_ROWS)
  assert.equal(result.rows.at(-1).Name, 'photo-badge.png')
  assert.equal('Added' in result, false)
})

test('counts read 0 files, 1 file and 12 files and never count a subfolder', async () => {
  assert.deepEqual(await plugin.run({ source: serviceFor([]) }), { heading: 'Files in /Intake', summary: '0 files', count: '0 files', rows: [] })
  assert.deepEqual(await plugin.run({ source: serviceFor([folder('Processed')]) }), { heading: 'Files in /Intake', summary: '0 files', count: '0 files', rows: [] })
  const one = await plugin.run({ source: serviceFor([file('welcome.txt', 128), folder('Processed')]) })
  assert.equal(one.summary, '1 file')
  assert.deepEqual(one.rows, [{ Name: 'welcome.txt', Size: '128 bytes' }])
  assert.equal(plugin.countText(0), '0 files')
  assert.equal(plugin.countText(1), '1 file')
  assert.equal(plugin.countText(12), '12 files')
})

test('Add uploads the chosen raw bytes to /Intake with autorename, then refreshes the listing', async () => {
  const source = serviceFor([file('welcome.txt', 128), folder('Processed')])
  const bytes = await readFile(SAMPLE)
  assert.equal(bytes.length, 1024)
  const result = await plugin.run({ action: 'Add', fileToAdd: { name: 'notes.txt', bytes }, source })
  assert.equal(source.calls.uploads.length, 1)
  assert.equal(source.calls.uploads[0].name, 'notes.txt')
  assert.equal(source.calls.uploads[0].folder, '/Intake')
  assert.equal(source.calls.uploads[0].autorename, true)
  assert.deepEqual(source.calls.uploads[0].bytes, bytes)
  assert.equal(source.calls.uploads[0].bytes.length, 1024)
  assert.equal(source.calls.lists.length, 1, 'the listing is fetched again after the upload')
  assert.equal(result.heading, 'Files in /Intake')
  assert.equal(result.summary, 'Added notes.txt')
  assert.equal(result.count, '2 files')
  assert.deepEqual(result.rows, [{ Name: 'welcome.txt', Size: '128 bytes' }, { Name: 'notes.txt', Size: '1024 bytes' }])
})

test('Added names the file Dropbox actually chose when a taken name is auto-renamed', async () => {
  const source = serviceFor([file('notes.txt', 1024)], { renamed: 'notes (2).txt' })
  const result = await plugin.run({ action: 'Add', fileToAdd: { name: 'notes.txt', bytes: Buffer.alloc(1024, 7) }, source })
  assert.equal(source.calls.uploads[0].autorename, true)
  assert.equal(result.summary, 'Added notes (2).txt')
  assert.equal(result.count, '2 files')
  assert.equal(result.rows.some(row => row.Name === 'notes (2).txt' && row.Size === '1024 bytes'), true)
})

test('an unknown action and Add without a file are refused in words', async () => {
  const source = serviceFor([])
  await assert.rejects(plugin.run({ action: 'Explode', source }), /"Explode" is not one of Add/)
  await assert.rejects(plugin.run({ action: 'Add', source }), /Choose a file to add first/)
  await assert.rejects(plugin.run({ fileToAdd: { name: '   ', bytes: Buffer.from('x') }, source }), /needs a name/)
  assert.equal(source.calls.uploads.length, 0)
  assert.equal(source.calls.lists.length, 0)
})

test('a missing connector is named; Dropbox refusals propagate and never become an empty listing or stale success', async () => {
  await assert.rejects(plugin.run({}), /Dropbox connector is not installed or enabled/)
  const refused = new Error('Dropbox returned HTTP 401 (invalid_access_token) while listing the folder "/Intake".')
  await assert.rejects(plugin.run({ source: { async listFolder() { throw refused } } }), error => error === refused)
  let listed = 0
  const uploadRefused = new Error('Dropbox returned HTTP 403 (insufficient_scope) while uploading notes.txt to /Intake.')
  const source = { async uploadFile() { throw uploadRefused }, async listFolder() { listed += 1; return { entries: [] } } }
  await assert.rejects(plugin.run({ fileToAdd: { name: 'notes.txt', bytes: Buffer.from('x') }, source }), error => error === uploadRefused)
  assert.equal(listed, 0, 'a refused upload does not refresh or claim success')
})

test('the plugin registers intake_run and its route, and the tool lists and adds through the connector service', async () => {
  const source = serviceFor([file('welcome.txt', 128), folder('Processed')])
  const { tools, routes } = applyTo(source)
  assert.deepEqual(tools.map(t => t.name), ['intake_run'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  const tool = tools[0]

  const listed = await tool.execute({})
  assert.equal(listed.summary, '1 file')
  assert.deepEqual(listed.rows, [{ Name: 'welcome.txt', Size: '128 bytes' }])
  assert.equal(plugin.render(listed)[0].text, 'Files in /Intake\n1 file\n- welcome.txt — 128 bytes')

  const workspace = await mkdtemp(join(tmpdir(), 'intake-tool-test-'))
  try {
    const added = await tool.execute({ fileToAdd: 'notes.txt' }, { host: { cwd: workspace } }).catch(() => null)
    assert.equal(added, null, 'a workspace file absent from the session cwd is not uploaded')
    assert.equal(source.calls.uploads.length, 0)
    // The trial places the sample in its workspace; here the tool reads a real file at the given path.
    const absolute = fileURLToPath(SAMPLE)
    const result = await tool.execute({ fileToAdd: absolute }, { host: { cwd: workspace } })
    assert.equal(source.calls.uploads.length, 1)
    assert.equal(source.calls.uploads[0].name, 'notes.txt')
    assert.equal(source.calls.uploads[0].bytes.length, 1024)
    assert.deepEqual(source.calls.uploads[0].bytes, await readFile(SAMPLE))
    assert.equal(result.summary, 'Added notes.txt')
    assert.equal(result.count, '2 files')
    assert.equal(plugin.render(result)[0].text, 'Files in /Intake\nAdded notes.txt\n2 files\n- welcome.txt — 128 bytes\n- notes.txt — 1024 bytes')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
  await assert.rejects(tool.execute({ fileToAdd: 'absent.txt' }, { host: { cwd: workspace } }), /was not found: absent\.txt/)
  await assert.rejects(tool.execute({ fileToAdd: '  ' }), /Give the path of a workspace file/)
  await assert.rejects(tool.execute({ fileToAdd: '.' }), /not a regular file/)
})

test('the route gives the screen the same listing and upload as the operation, and readable failures', async () => {
  const source = serviceFor([file('welcome.txt', 128), folder('Processed')])
  const handler = plugin.createHandler(() => source)
  const listed = await callRoute(handler, 'POST', '{}')
  assert.equal(listed.statusCode, 200)
  assert.equal(listed.headers['content-type'], 'application/json')
  assert.deepEqual(listed.body, await plugin.run({ source }))

  const bytes = await readFile(SAMPLE)
  const uploaded = await callRoute(handler, 'POST', JSON.stringify({ action: 'Add', fileToAdd: { name: 'notes.txt', base64: bytes.toString('base64') } }))
  assert.equal(uploaded.statusCode, 200)
  assert.equal(uploaded.body.summary, 'Added notes.txt')
  assert.equal(uploaded.body.count, '2 files')
  assert.deepEqual(source.calls.uploads[0].bytes, bytes)
  assert.equal(source.calls.uploads[0].autorename, true)
  assert.deepEqual(uploaded.body.rows, [{ Name: 'welcome.txt', Size: '128 bytes' }, { Name: 'notes.txt', Size: '1024 bytes' }])

  const empty = await callRoute(handler, 'POST', JSON.stringify({ action: 'Add' }))
  assert.equal(empty.statusCode, 400)
  assert.match(empty.body.error, /Choose a file to add first/)
  const bad = await callRoute(handler, 'POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  const wrongAction = await callRoute(handler, 'POST', JSON.stringify({ action: 'Explode' }))
  assert.equal(wrongAction.statusCode, 400)
  assert.match(wrongAction.body.error, /is not one of Add/)
  const wrongMethod = await callRoute(handler, 'GET')
  assert.equal(wrongMethod.statusCode, 405)

  const failing = plugin.createHandler(() => ({ async listFolder() { throw new Error('Dropbox could not find the folder "/Intake" (HTTP 409, path/not_found/..).') } }))
  const refused = await callRoute(failing, 'POST', '{}')
  assert.equal(refused.statusCode, 400)
  assert.match(refused.body.error, /could not find the folder "\/Intake".*HTTP 409/)
  assert.equal('rows' in refused.body, false)
  assert.equal('summary' in refused.body, false)
  const missing = await callRoute(plugin.createHandler(() => undefined), 'POST', '{}')
  assert.equal(missing.statusCode, 400)
  assert.match(missing.body.error, /Dropbox connector is not installed or enabled/)
})

test('the app loads without the connector and registers its route when the web server is available', async () => {
  const { tools, routes } = applyTo(undefined, false)
  assert.deepEqual(tools.map(t => t.name), ['intake_run'])
  assert.deepEqual(routes, [])
  await assert.rejects(tools[0].execute({}), /Dropbox connector is not installed or enabled/)
})
