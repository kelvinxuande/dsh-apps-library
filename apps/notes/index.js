/**
 * Notes: a sidebar panel that adds notes and saves them in this Harness, and a `list_notes` tool
 * that reads the same saved notes when the user asks about them in chat.
 *
 * One operation, `run`, is shared by the panel's route and the agent's tool. The notes live in a
 * schema-validated storage domain: a write resolves only once it is durable, and reads come from
 * the handle the domain keeps. The tool only lists; the user adds notes through the panel.
 */
import { randomUUID } from 'node:crypto'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

export const name = 'notes'
export const inject = ['tools']
export const ROUTE = '/notes/run'

/** The one button the plan gives the screen. */
export const ACTIONS = ['Add note']

/** The read operation, used by the agent's tool and by the panel when it opens. */
export const LIST_ACTION = 'List notes'

export const EMPTY_MESSAGE = 'No notes yet. Type a note above, then press Add note.'
export const EMPTY_INPUT_MESSAGE = 'Type a note first, then press Add note.'
export const UNAVAILABLE_MESSAGE = 'Your notes are not available right now. Check that Notes is installed and its storage is working, then try again.'

/** The notes the app owns. Version rises when the stored shape changes. */
export const notesDomain = defineDomain({
  name: 'notes',
  version: 1,
  tables: {
    notes: domainTable(z.object({
      notes: z.array(z.object({
        id: z.string(),
        text: z.string(),
        addedAt: z.string(),
      })),
    })),
  },
})

/** There is one saved row: the list, in the order the user added the notes. */
const STATE_KEY = 'saved'
const MAX_BODY_LENGTH = 2_000_000

/** A refusal of what was submitted, shown to the user as written. */
export class NoteInputError extends Error {}

let domain
let opening = Promise.resolve(undefined)
let writes = Promise.resolve()

/** `0 notes`, `1 note`, `2 notes`, ... with the digits written for an English reader. */
export function formatCount(count) {
  const number = new Intl.NumberFormat('en').format(count)
  return number + (count === 1 ? ' note' : ' notes')
}

/** The handle once storage is open, or a reason the user can act on. */
async function ready() {
  try {
    await opening
  } catch (error) {
    throw new Error(UNAVAILABLE_MESSAGE, { cause: error })
  }
  if (!domain) throw new Error(UNAVAILABLE_MESSAGE)
  return domain
}

/** Saved notes, synchronous from the opened domain. Never mutated; new lists are made instead. */
function savedNotes(handle) {
  return handle.table('notes').get(STATE_KEY)?.notes ?? []
}

/** What the screen draws and what the tool answers with, from one saved list. */
function present(notes) {
  return {
    summary: formatCount(notes.length),
    count: notes.length,
    notes: notes.map(note => ({ text: note.text, addedAt: note.addedAt })),
  }
}

/** Writes run one at a time, so two notes added together are stored and answered in that order. */
function enqueue(task) {
  const next = writes.then(task, task)
  writes = next.then(() => undefined, () => undefined)
  return next
}

/** Append one already-trimmed note. Resolves after it is durable, never before. */
function addNote(text, handle) {
  return enqueue(async () => {
    try {
      const note = { id: randomUUID(), text, addedAt: new Date().toISOString() }
      const next = [...savedNotes(handle), note]
      await handle.table('notes').put(STATE_KEY, { notes: next })
      return present(next)
    } catch (error) {
      throw new Error(UNAVAILABLE_MESSAGE, { cause: error })
    }
  })
}

/**
 * The app's work. `{ action: 'Add note', newNote }` trims the text, refuses an empty note, appends
 * it and answers with the whole list. `{ action: 'List notes' }` only reads. Both callers await
 * the same function and see the same saved notes.
 */
export async function run(input = {}) {
  const action = input?.action ?? ACTIONS[0]
  if (action === LIST_ACTION) {
    const handle = await ready()
    return present(savedNotes(handle))
  }
  if (!ACTIONS.includes(action)) {
    throw new NoteInputError(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  }
  const text = typeof input?.newNote === 'string' ? input.newNote.trim() : ''
  if (!text) throw new NoteInputError(EMPTY_INPUT_MESSAGE)
  const handle = await ready()
  return addNote(text, handle)
}

/** The route's handler: Node's request and response. GET lists; POST adds. Errors carry a reason in words. */
export async function handle(req, res) {
  const reply = (status, body) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  try {
    if (req.method === 'GET') return reply(200, await run({ action: LIST_ACTION }))
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST')
      return reply(405, { error: 'Use GET to list your notes or POST to add one.' })
    }
    // dsh-apps request reader v2
    const parts = []
    let received = 0
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk)
      received += bytes.length
      if (received > MAX_BODY_LENGTH) return reply(413, { error: 'That note is too large to save.' })
      parts.push(bytes)
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
    let sent
    try {
      sent = JSON.parse(body || '{}')
    } catch {
      return reply(400, { error: 'Send the note as JSON.' })
    }
    if (!sent || typeof sent !== 'object' || Array.isArray(sent)) {
      return reply(400, { error: 'Send the note as a JSON object.' })
    }
    reply(200, await run(sent))
  } catch (error) {
    reply(error instanceof NoteInputError ? 400 : 503, { error: String(error?.message ?? error) })
  }
}

/** The agent's view of the saved list: the count first, then each note in the order added. */
export function renderNotes(result) {
  const lines = [result.summary]
  if (result.notes.length === 0) lines.push(EMPTY_MESSAGE)
  else result.notes.forEach((note, index) => lines.push(`${index + 1}. ${note.text}`))
  return lines.join('\n')
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'list_notes',
    description: 'List the notes the user saved in the Notes sidebar panel, oldest first, with their count. Read-only: use it when the user asks what their notes are. It reads the same saved notes the panel shows and never adds or changes them.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string', description: 'The count in words, such as "2 notes".' },
          count: { type: 'number', description: 'How many notes are saved.' },
          notes: {
            type: 'array',
            description: 'Saved notes, oldest first.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                text: { type: 'string', description: 'The note as the user wrote it.' },
                addedAt: { type: 'string', description: 'When the note was added, as an ISO 8601 time.' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderNotes(value) }],
    },
    async execute() {
      return run({ action: LIST_ACTION })
    },
  })), 'notes.tool')

  // Without the storage rows the app still loads, and says in words that notes are unavailable.
  ctx.inject(['storageDomain'], scoped => {
    scoped.effect(() => {
      let active = true
      const pending = scoped.storageDomain.open(notesDomain)
      opening = pending.then(handle => {
        if (!active) {
          handle.close()
          throw new Error(UNAVAILABLE_MESSAGE)
        }
        domain = handle
        return handle
      }, error => {
        throw new Error(UNAVAILABLE_MESSAGE, { cause: error })
      })
      // A failure is reported when a caller awaits `opening`; it is not an unhandled rejection.
      opening.catch(() => {})
      return () => {
        active = false
        const handle = domain
        domain = undefined
        if (handle) handle.close()
      }
    }, 'notes.storage')
  })

  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: handle }), 'notes.route')
  })
}
