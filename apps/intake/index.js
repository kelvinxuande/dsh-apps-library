/**
 * Intake: list the files in Dropbox's /Intake folder and add a chosen file to it.
 *
 * One operation, `run`, is shared by the screen (through the route below) and the agent's tool.
 * The Dropbox connector owns the token and the HTTP calls; this app only asks its `dropbox`
 * service to list the folder and upload raw bytes.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

export const name = 'intake'
export const inject = ['tools']
export const ROUTE = '/intake/run'
export const SERVICE = 'dropbox'
export const FOLDER = '/Intake'
export const HEADING = `Files in ${FOLDER}`

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Add']

const MISSING_CONNECTOR = 'The Dropbox connector is not installed or enabled. Install it and save a Dropbox access token on its page under Plugins, then try again.'

/** A count written the way the plan says it: 0 files, 1 file, 12 files. */
export function countText(count) {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

/**
 * Turn a completed folder listing into what the screen draws: files only, each with its name and
 * its raw byte size. Folder entries are omitted and are never part of the count.
 */
export function rowsFrom(listing) {
  const entries = Array.isArray(listing?.entries) ? listing.entries : []
  return entries
    .filter(entry => entry?.type === 'file')
    .map(entry => ({ Name: entry.name, Size: `${entry.size} bytes` }))
}

/**
 * The app's work. With `fileToAdd` ({ name, bytes }) it uploads those raw bytes to /Intake, then
 * lists the folder again so the answer carries the refreshed rows beside the Added message.
 * Without one it lists the folder. `source` is the connector's dropbox service (tests pass a
 * stand-in; in the Harness it is the injected service).
 */
export async function run(input = {}) {
  const { action, source } = input
  if (action !== undefined && !ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)

  if (!input.fileToAdd) {
    if (action === ACTIONS[0]) throw new Error('Choose a file to add first.')
    if (!source || typeof source.listFolder !== 'function') throw new Error(MISSING_CONNECTOR)
    const rows = rowsFrom(await source.listFolder(FOLDER))
    return { heading: HEADING, summary: countText(rows.length), count: countText(rows.length), rows }
  }

  if (!source || typeof source.uploadFile !== 'function' || typeof source.listFolder !== 'function') throw new Error(MISSING_CONNECTOR)
  const file = input.fileToAdd
  const name = typeof file.name === 'string' ? file.name : ''
  if (!name.trim()) throw new Error('The file to add needs a name.')
  const uploaded = await source.uploadFile({ name, bytes: file.bytes, folder: FOLDER, autorename: true })
  if (!uploaded || typeof uploaded.name !== 'string' || !uploaded.name) throw new Error('The Dropbox connector did not report the name of the added file.')
  const rows = rowsFrom(await source.listFolder(FOLDER))
  return { heading: HEADING, summary: `Added ${uploaded.name}`, count: countText(rows.length), rows }
}

/** The screen's route: one JSON answer from `run`, or a readable reason with a refusal status. */
export function createHandler(getSource) {
  return async function handle(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      if (req.method !== 'POST') return reply(405, { error: 'use POST' })
      // dsh-apps request reader v2
      const parts = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (received > 2_000_000) return reply(413, { error: 'the request is too large' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      const sent = JSON.parse(body || '{}')
      if (!sent || typeof sent !== 'object' || Array.isArray(sent)) throw new Error('the request must be a JSON object')
      const bytesOf = file => ({ name: String(file?.name ?? 'file'), bytes: Buffer.from(String(file?.base64 ?? ''), 'base64') })
      const source = typeof getSource === 'function' ? getSource() : getSource
      reply(200, await run({ ...sent, fileToAdd: sent.fileToAdd ? bytesOf(sent.fileToAdd) : null, source }))
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export const handle = createHandler(() => undefined)

/** Text the model reads: the heading, what happened, the count, and every file with its size. */
export function render(value) {
  const lines = [value.heading ?? HEADING, value.summary ?? '']
  if (value.count && value.count !== value.summary) lines.push(value.count)
  for (const row of value.rows ?? []) lines.push(`- ${row.Name} — ${row.Size}`)
  return [{ type: 'text', text: lines.filter(Boolean).join('\n') }]
}

export function apply(ctx) {
  // The connector's service is optional to loading: without it this app still opens and its
  // route and tool answer in words that say what is missing.
  let source
  ctx.inject([SERVICE], scoped => {
    scoped.effect(() => {
      source = scoped.dropbox
      return () => { source = undefined }
    }, 'intake.source')
  })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'intake_run',
    description: 'List the files directly in Dropbox /Intake (subfolders omitted), each with its name and byte size, and give the count. Give fileToAdd as a workspace path to upload that file as raw bytes into /Intake first, then return Added <returned name> and the refreshed listing and count. The same operation the Intake screen uses.',
    parameters: {
      fileToAdd: { type: 'string', description: 'Optional path of a workspace file to add to /Intake. Omit it to list the folder.' },
      action: { type: 'string', description: 'Which button\'s work to do: Add. When adding, fileToAdd is required. Omit action and fileToAdd to list.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          heading: { type: 'string' },
          summary: { type: 'string' },
          count: { type: 'string' },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
      render: (_args, value) => render(value),
    },
    async execute(args = {}, exec) {
      const fileToAdd = args?.fileToAdd
      if (fileToAdd === undefined || fileToAdd === null) return run({ action: args?.action, source })
      if (typeof fileToAdd !== 'string' || !fileToAdd.trim()) throw new Error('Give the path of a workspace file to add.')
      const path = resolve(exec?.host?.cwd || '', fileToAdd)
      let info
      try {
        info = await stat(path)
      } catch (error) {
        if (error?.code === 'ENOENT') throw new Error(`The workspace file to add was not found: ${fileToAdd}`)
        throw error
      }
      if (!info.isFile()) throw new Error(`The workspace path to add is not a regular file: ${fileToAdd}`)
      return run({ action: args?.action, source, fileToAdd: { name: basename(path), bytes: await readFile(path) } })
    },
  })), 'intake.tool')

  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: createHandler(() => source) }), 'intake.route')
  })
}
