import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

/**
 * A host with the services the plugin asks for. The storage stand-in keeps the saved rows in a
 * Map and hands them to the next opened handle, so closing and applying again models a restart of
 * the plugin over the same durable store.
 */
function harness(backing = new Map()) {
  const tools = []
  const routes = []
  const cleanups = []
  const opened = []
  const ctx = {
    effect(start) { const stop = start(); cleanups.push(stop); return stop },
    tools: { register(tool) { tools.push(tool); return () => {} } },
    inject(names, use) {
      if (names.includes('storageDomain')) {
        use({
          effect(start) { const stop = start(); cleanups.push(stop); return stop },
          storageDomain: {
            async open(spec) {
              opened.push(spec)
              const rows = new Map()
              let closed = false
              const handle = {
                closed: () => closed,
                table(name) {
                  if (name !== 'notes') throw new Error(`unexpected table ${name}`)
                  return {
                    get(key) { if (closed) throw new Error('closed'); const value = backing.get(key); return value === undefined ? undefined : structuredClone(value) },
                    async put(key, value) { if (closed) throw new Error('closed'); await Promise.resolve(); backing.set(key, structuredClone(value)) },
                  }
                },
                close() { closed = true },
              }
              return handle
            },
          },
        })
      }
      if (names.includes('webServer')) {
        use({
          effect(start) { const stop = start(); cleanups.push(stop); return stop },
          webServer: { register(route) { routes.push(route); return () => {} } },
        })
      }
    },
  }
  plugin.apply(ctx)
  return {
    tools,
    routes,
    opened,
    backing,
    dispose() { while (cleanups.length) cleanups.pop()() },
  }
}

async function call(route, method, body) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
  const res = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value },
    end(text) { this.body = JSON.parse(text); this.ended = true },
  }
  await route.handler(req, res)
  return res
}

const postNote = (route, newNote) => call(route, 'POST', JSON.stringify({ action: 'Add note', newNote }))

test('counts are written for an English reader, with the right singular and plural', () => {
  assert.equal(plugin.formatCount(0), '0 notes')
  assert.equal(plugin.formatCount(1), '1 note')
  assert.equal(plugin.formatCount(2), '2 notes')
  assert.equal(plugin.formatCount(1001), '1,001 notes')
})

test('the agent view puts the count first and each note in order; an empty list says how to start', () => {
  assert.equal(plugin.renderNotes({ summary: '0 notes', notes: [] }), `0 notes\n${plugin.EMPTY_MESSAGE}`)
  assert.equal(
    plugin.renderNotes({ summary: '2 notes', notes: [{ text: 'Buy milk', addedAt: '2026-12-20T00:00:00.000Z' }, { text: 'Call the dentist', addedAt: '2026-12-20T00:00:01.000Z' }] }),
    '2 notes\n1. Buy milk\n2. Call the dentist',
  )
})

test('an empty or whitespace-only note is refused with the agreed words, before anything is saved', async () => {
  for (const newNote of ['', '   ', '\t\n', undefined, null, 42]) {
    await assert.rejects(plugin.run({ action: 'Add note', newNote }), error => {
      assert.ok(error instanceof plugin.NoteInputError)
      assert.equal(error.message, 'Type a note first, then press Add note.')
      return true
    })
  }
})

test('an action the plan has no button for is refused', async () => {
  await assert.rejects(plugin.run({ action: 'Delete notes' }), /is not one of Add note/)
  await assert.rejects(plugin.run({ action: 'Explode' }), /is not one of Add note/)
})

test('a panel add is saved, counted, listed in order and read back by list_notes, even after the plugin is reopened', async t => {
  const backing = new Map()
  let host = harness(backing)
  let tool = host.tools.find(entry => entry.name === 'list_notes')
  let route = host.routes.find(entry => entry.path === plugin.ROUTE)

  await t.test('it registers one read-only listing tool and the panel route', () => {
    assert.deepEqual(host.tools.map(entry => entry.name), ['list_notes'])
    assert.equal(host.opened.length, 1)
    assert.equal(host.opened[0].name, 'notes')
    assert.equal(host.opened[0].version, 1)
    assert.deepEqual(route, { kind: 'exact', path: '/notes/run', match: 'exact', handler: plugin.handle })
    assert.equal(typeof tool.execute, 'function')
    assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), [], 'listing takes no arguments')
  })

  await t.test('a fresh list is 0 notes and says how to add one through the tool text', async () => {
    assert.deepEqual(await tool.execute({}), { summary: '0 notes', count: 0, notes: [] })
    const shown = tool.output.render({}, await tool.execute({}))
    assert.equal(shown[0].text, `0 notes\n${plugin.EMPTY_MESSAGE}`)
  })

  await t.test('adding trims the note and answers with the list and a singular count', async () => {
    const response = await postNote(route, '  Buy milk  ')
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.summary, '1 note')
    assert.equal(response.body.count, 1)
    assert.deepEqual(response.body.notes.map(note => note.text), ['Buy milk'])
    assert.ok(!Number.isNaN(Date.parse(response.body.notes[0].addedAt)))
    assert.deepEqual(await tool.execute({}), response.body, 'the tool reads the note the screen just saved')
    assert.deepEqual((await call(route, 'GET')).body, response.body, 'opening the panel again shows the same list')
  })

  await t.test('an empty submit is refused, changes nothing, and still shows the saved note', async () => {
    const response = await postNote(route, ' \u00a0\t ')
    assert.equal(response.statusCode, 400)
    assert.equal(response.body.error, 'Type a note first, then press Add note.')
    const listed = await tool.execute({})
    assert.equal(listed.summary, '1 note')
    assert.deepEqual(listed.notes.map(note => note.text), ['Buy milk'])
  })

  await t.test('a second note goes under the first and both callers see 2 notes in order', async () => {
    const response = await postNote(route, 'Call the dentist')
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.summary, '2 notes')
    assert.equal(response.body.count, 2)
    assert.deepEqual(response.body.notes.map(note => note.text), ['Buy milk', 'Call the dentist'])
    const listed = await tool.execute({})
    assert.deepEqual(listed, response.body)
    assert.equal(tool.output.render({}, listed)[0].text, '2 notes\n1. Buy milk\n2. Call the dentist')
  })

  await t.test('the same text twice is two notes, and the answer to a failed request is JSON in words', async () => {
    const duplicate = await postNote(route, 'Buy milk')
    assert.equal(duplicate.body.summary, '3 notes')
    assert.deepEqual(duplicate.body.notes.map(note => note.text), ['Buy milk', 'Call the dentist', 'Buy milk'])
    const malformed = await call(route, 'POST', 'not json')
    assert.equal(malformed.statusCode, 400)
    assert.ok(malformed.body.error)
    const wrongMethod = await call(route, 'DELETE')
    assert.equal(wrongMethod.statusCode, 405)
    assert.equal(wrongMethod.headers.allow, 'GET, POST')
    assert.equal((await tool.execute({})).summary, '3 notes')
  })

  await t.test('the saved notes survive closing the plugin and opening it again', async () => {
    host.dispose()
    host = harness(backing)
    tool = host.tools.find(entry => entry.name === 'list_notes')
    route = host.routes.find(entry => entry.path === plugin.ROUTE)
    const listed = await tool.execute({})
    assert.equal(listed.summary, '3 notes')
    assert.deepEqual(listed.notes.map(note => note.text), ['Buy milk', 'Call the dentist', 'Buy milk'])
    assert.deepEqual((await call(route, 'GET')).body, listed)
  })

  await t.test('notes submitted together are stored in order, each answer showing the list after it', async () => {
    const [first, second] = await Promise.all([
      plugin.run({ action: 'Add note', newNote: 'Water the plants' }),
      plugin.run({ action: 'Add note', newNote: 'Return the library book' }),
    ])
    assert.equal(first.summary, '4 notes')
    assert.equal(second.summary, '5 notes')
    assert.deepEqual(second.notes.map(note => note.text), ['Buy milk', 'Call the dentist', 'Buy milk', 'Water the plants', 'Return the library book'])
    assert.deepEqual((await tool.execute({})).notes.map(note => note.text), second.notes.map(note => note.text))
  })

  await t.test('after the plugin is turned off, reads say notes are unavailable and write nothing', async () => {
    const saved = backing.get('saved')
    host.dispose()
    await assert.rejects(tool.execute({}), new RegExp(plugin.UNAVAILABLE_MESSAGE))
    assert.deepEqual(backing.get('saved'), saved)
  })
})
