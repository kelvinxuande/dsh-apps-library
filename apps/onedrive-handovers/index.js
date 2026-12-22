/**
 * OneDrive Handovers: choose a file and upload it to the Handovers folder in
 * OneDrive through Microsoft Graph, from the sidebar panel, the app's tile, or
 * chat.
 *
 * The host half owns the one operation, `run`. The browser reaches it through
 * ROUTE; the agent reaches it through the app's tool. Both pass the file and
 * the connector's `microsoftGraph` service to the same function. This bundle
 * holds no credential and makes no HTTP request of its own.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

export const name = 'onedrive-handovers'
export const inject = ['tools']
export const ROUTE = '/onedrive-handovers/run'
export const SERVICE = 'microsoftGraph'
export const ACTIONS = ['Upload']

function missingConnector() {
  return new Error('OneDrive Handovers needs the Microsoft Graph connector. Install and enable it under Plugins, then try again.')
}

function fileBytes(file) {
  if (!file || typeof file !== 'object' || typeof file.name !== 'string' || !file.name.trim()) {
    throw new Error('Choose a file first, then press Upload.')
  }
  const raw = file.bytes
  if (raw instanceof Uint8Array) {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    return { name: file.name, bytes }
  }
  if (file.name && raw === undefined) throw new Error(`The file ${file.name} could not be read. Choose it again.`)
  throw new Error('Choose a file first, then press Upload.')
}

/**
 * The app's one operation. `input.fileToUpload` is `{ name, bytes }`; the
 * connector service is passed in as `input.source`, so tests can supply a
 * stand-in and the app itself never holds the credential or calls Graph.
 * Resolves to `{ summary, name, size }`, where summary is the connector's
 * shared completion line, for example `Uploaded notes.txt, 1024 bytes`.
 */
export async function run(input = {}) {
  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const file = fileBytes(input.fileToUpload)
  const source = input.source
  if (!source || typeof source.uploadFile !== 'function') throw missingConnector()
  const completed = await source.uploadFile({ name: file.name, bytes: file.bytes })
  if (!completed || typeof completed.name !== 'string' || !completed.name || !Number.isInteger(completed.size) || completed.size < 0) {
    throw new Error('Microsoft Graph did not report the uploaded file. Try again.')
  }
  const summary = typeof completed.message === 'string' && completed.message
    ? completed.message
    : `Uploaded ${completed.name}, ${completed.size} bytes`
  return { summary, name: completed.name, size: completed.size }
}

function reply(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

const UNREADABLE_REQUEST = 'The upload request could not be read. Choose the file again, then press Upload.'

/**
 * The route's handler: Node's request and response. The request body is the
 * file's raw bytes, whatever its size; the chosen file name travels
 * percent-encoded in `x-file-name`, so binary content never passes through
 * JSON or base64. A successful upload is answered with the same object `run`
 * returns. A failure is answered with its reason, which the screen shows in
 * words; it never claims an upload happened. `options.source` is the connector
 * service (the registered route supplies it).
 */
export async function handle(req, res, options = {}) {
  try {
    if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST to upload a file.' })
    const header = req.headers?.['x-file-name']
    if (typeof header !== 'string' || header.length === 0) {
      return reply(res, 400, { error: 'Choose a file first, then press Upload.' })
    }
    let fileName
    try {
      fileName = decodeURIComponent(header)
    } catch {
      return reply(res, 400, { error: UNREADABLE_REQUEST })
    }
    if (!fileName.trim()) return reply(res, 400, { error: 'Choose a file first, then press Upload.' })
    const chunks = []
    try {
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
    } catch {
      return reply(res, 400, { error: UNREADABLE_REQUEST })
    }
    // Every byte is kept, including none at all: an empty file is a valid file.
    const bytes = Buffer.concat(chunks)
    const result = await run({ fileToUpload: { name: fileName, bytes }, source: options.source ?? null })
    return reply(res, 200, result)
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 400
    return reply(res, status, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx) {
  let source
  // Ask for the connector's service through ctx.inject, so the app still loads
  // (and can say the connector is missing) when it is not mounted. The tool
  // exists only while the connector is present.
  ctx.inject([SERVICE], scoped => {
    const graph = scoped.microsoftGraph
    source = graph
    scoped.effect(() => () => {
      if (source === graph) source = undefined
    }, 'onedrive-handovers.connector')
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'onedrive_handovers_run',
      description: 'Upload a workspace file to the Handovers folder in OneDrive through the Microsoft Graph connector. This is the same operation as the OneDrive Handovers app\'s Upload button. Returns the completed file\'s name and byte size and the line "Uploaded <name>, <size> bytes".',
      parameters: {
        fileToUpload: { type: 'string', required: true, description: 'Path of the workspace file to upload, for example handover-checklist.txt.' },
        action: { type: 'string', description: 'Which button\'s work to do: Upload. It may be omitted.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { summary: { type: 'string' }, name: { type: 'string' }, size: { type: 'integer' } },
        },
        render: (_args, value) => [{ type: 'text', text: value.summary }],
      },
      async execute(args) {
        const given = typeof args?.fileToUpload === 'string' ? args.fileToUpload.trim() : ''
        if (!given) throw new Error('Give the path of a workspace file to upload.')
        const absolute = resolve(given)
        let bytes
        try {
          const info = await stat(absolute)
          if (!info.isFile()) throw new Error('not a regular file')
          bytes = await readFile(absolute)
        } catch (error) {
          if (error?.code === 'ENOENT') throw new Error(`The file to upload was not found: ${given}`)
          if (error?.message === 'not a regular file') throw new Error(`The path to upload is not a file: ${given}`)
          throw new Error(`The file to upload could not be read: ${given}`)
        }
        return run({ ...args, fileToUpload: { name: basename(absolute), bytes }, source: graph })
      },
    })), 'onedrive-handovers.tool')
  })
  // dsh's web server serves the page and this route from one origin. Headless
  // dsh has no web server, so the route is optional; the tool still works.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({
      kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, { source }),
    }), 'onedrive-handovers.route')
  })
}
