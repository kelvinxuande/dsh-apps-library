/**
 * Dropbox: list every entry in a folder and upload one file, for one account.
 *
 * The host half holds the two Dropbox operations over the same functions the tools and the
 * `dropbox` service use. The user's access token lives in dsh's credential store, saved from
 * the form on this plugin's page under Plugins (client.js); the secret `token` setting is only
 * a trial override. No token is ever written here, returned to the page, or put in an error.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'dropbox'
export const inject = ['tools']

/** The credential store entry and the path of the form that saves it. */
export const CREDENTIAL = 'DROPBOX_ACCESS_TOKEN'
export const ROUTE = '/dropbox/credential'

/** Dropbox addresses: JSON RPC on the api host, raw uploads on the content host. */
export const DEFAULT_API_BASE_URL = 'https://api.dropboxapi.com'
export const DEFAULT_CONTENT_BASE_URL = 'https://content.dropboxapi.com'

/** Dropbox single-request upload ceiling: 150 MiB, exactly. */
export const MAX_UPLOAD_BYTES = 150 * 1024 * 1024
/** Bounded rate-limit handling for a listing or upload. */
export const MAX_RETRIES = 5
export const MAX_RETRY_DELAY_MS = 120_000
export const RETRY_SLACK_MS = 50

export const NO_TOKEN = 'No Dropbox access token is saved. Open Plugins, choose Dropbox, enter your access token in the form on its page, and press Save token.'

export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('For a trial only: an access token given here is used in place of the saved one. Leave it empty in use; save your access token in the form on the Plugins page.'),
  apiBaseUrl: Schema.string().default(DEFAULT_API_BASE_URL).description('Address of the Dropbox JSON API. Leave it as it is unless you must point at a test server.'),
  contentBaseUrl: Schema.string().default(DEFAULT_CONTENT_BASE_URL).description('Address of the Dropbox content API used for uploads. Leave it as it is unless you must point at a test server.'),
})

/** The access token for one call: the trial's setting when given, else what the user saved. */
export async function keyOf(ctx, config) {
  const given = String(config?.token ?? '').trim()
  if (given) return given
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  return String(hit?.value ?? '').trim() || undefined
}

/** An error Dropbox refused a request with, kept readable for a screen or an agent. */
export class DropboxError extends Error {
  constructor(message, { status, tag, pathTag, summary, retryAfterSeconds } = {}) {
    super(message)
    this.name = 'DropboxError'
    this.status = status
    this.tag = tag
    this.pathTag = pathTag
    this.summary = summary
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds
  }
}

/** Hide a credential even if some unexpected text happened to contain it. */
function redact(text, token) {
  let out = String(text ?? '')
  if (token) out = out.split(token).join('[redacted]')
  return out
}

function excerpt(text, token, limit = 240) {
  const clean = redact(text, token).replace(/\s+/g, ' ').trim()
  return clean.length > limit ? clean.slice(0, limit) + '…' : clean
}

/** Check an access token without making a network request when it is unusable. */
export function requireToken(token) {
  const value = typeof token === 'string' ? token.trim() : ''
  if (!value) throw new Error(NO_TOKEN)
  if (/[\r\n]/.test(value)) throw new Error('The Dropbox access token contains a line break. Save the token again on the Dropbox page under Plugins, with no surrounding text.')
  return value
}

/**
 * Normalize an endpoint base: HTTP(S) only, no credentials, query or fragment, and no trailing
 * slash. A path prefix is allowed so a trial server can sit under one.
 */
export function normalizeBaseUrl(value, fallback, label = 'base URL') {
  const raw = String(value ?? '').trim() || fallback
  let url
  try { url = new URL(raw) } catch { throw new Error(`The ${label} "${raw}" is not a valid HTTP or HTTPS address.`) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`The ${label} must be an HTTP or HTTPS address, not "${url.protocol}".`)
  if (url.username || url.password) throw new Error(`The ${label} must not contain a username or password.`)
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) throw new Error(`The ${label} must not contain a query string or fragment.`)
  const path = url.pathname.replace(/\/+$/, '')
  return url.origin + path
}

/**
 * A Dropbox folder path. The root is the empty string; every other folder starts with one
 * slash and has no trailing slash or surrounding whitespace.
 */
export function normalizeFolder(folder) {
  if (folder === undefined || folder === null) return ''
  if (typeof folder !== 'string') throw new Error('A Dropbox folder path must be text. Leave it empty for the root.')
  const trimmed = folder.trim()
  if (!trimmed || /^\/+$/.test(trimmed)) return ''
  const inner = trimmed.replace(/^\/+|\/+$/g, '')
  return inner ? '/' + inner : ''
}

/** A file name for one upload: one path segment, with no slash, control character or dot segment. */
export function uploadFileName(name) {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('The file to upload needs a name.')
  if (value === '.' || value === '..') throw new Error('The file to upload needs a real file name, not "." or "..".')
  if (/[\/\\\u0000-\u001f\u007f]/.test(value)) throw new Error('The file name for a Dropbox upload cannot contain slashes or control characters.')
  return value
}

/** The remote path of the file to upload. */
export function remotePath(folder, name) {
  const cleanFolder = normalizeFolder(folder)
  return (cleanFolder === '' ? '' : cleanFolder) + '/' + uploadFileName(name)
}

/** UploadArg as a header-safe JSON value: every non-ASCII and 0x7F code unit is a \\uXXXX escape. */
export function encodeApiArg(arg) {
  return JSON.stringify(arg).replace(/[\u007f-\uffff]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
}

function uploadLimitError(size) {
  return new Error(`The file is ${size} bytes; a Dropbox single-request upload is limited to 150 MiB (${MAX_UPLOAD_BYTES} bytes). Split larger files into an upload session or choose a smaller file.`)
}

function toBytes(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes)
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  throw new Error('The upload content must be a Buffer, Uint8Array or other byte array.')
}

const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms))

/** The wait a Dropbox 429 asks for: Retry-After first (seconds or an HTTP date), then error.retry_after. */
export function retryAfterMs(response, parsed, now = Date.now()) {
  const header = response?.headers?.get?.('retry-after')
  if (typeof header === 'string' && header.trim()) {
    const text = header.trim()
    if (/^\d+(?:\.\d+)?$/.test(text)) return Math.ceil(Number(text) * 1000)
    // An HTTP-date in Retry-After is an IMF-fixdate, such as "Wed, 21 Oct 2015 07:28:00 GMT".
    if (/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text)) {
      const when = Date.parse(text)
      if (Number.isFinite(when)) return Math.max(0, when - now)
    }
  }
  const fallback = parsed?.error?.retry_after ?? parsed?.retry_after
  if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 0) return Math.ceil(fallback * 1000)
  return null
}

function parseJson(raw) {
  try { return { ok: true, value: JSON.parse(raw) } } catch { return { ok: false, value: undefined } }
}

function tagOf(value) {
  if (!value || typeof value !== 'object') return undefined
  return typeof value['.tag'] === 'string' ? value['.tag'] : typeof value.tag === 'string' ? value.tag : undefined
}

function errorDetails(parsed, token) {
  const summary = typeof parsed?.error_summary === 'string' ? redact(parsed.error_summary, token) : undefined
  const error = parsed?.error
  const tag = tagOf(error)
  const pathTag = tagOf(error?.path)
  return { summary, tag, pathTag }
}

function refused(action, status, parsed, raw, token) {
  const { summary, tag, pathTag } = errorDetails(parsed, token)
  if (status === 401) {
    return new DropboxError(`Dropbox refused the access token (HTTP 401) while ${action}. Check the access token for the Dropbox connector under Plugins; it may be wrong or expired.`, { status, tag, summary })
  }
  if (status === 403) {
    const detail = summary ? `, ${summary}` : ''
    return new DropboxError(`Dropbox refused the request (HTTP 403${detail}) while ${action}. The access token may be missing a required permission: files.metadata.read is needed for listing and files.content.write for uploading.`, { status, tag, summary })
  }
  if (summary) {
    return new DropboxError(`Dropbox returned HTTP ${status} (${summary}) while ${action}.`, { status, tag, pathTag, summary })
  }
  const detail = raw ? `: ${excerpt(raw, token)}` : '.'
  return new DropboxError(`Dropbox returned HTTP ${status} while ${action}${detail}`, { status, tag, pathTag, summary })
}

/**
 * POST once, retrying only HTTP 429 as Dropbox asks. Redirects and network failures are never
 * silently retried; a 429 is a refusal before the request is accepted.
 */
async function postForDropbox({ url, headers, body, action, where, token, doFetch, sleep, now, maxRetries, maxDelayMs, signal }) {
  let attempts = 0
  for (;;) {
    let response
    let raw
    try {
      response = await doFetch(url, { method: 'POST', headers, body, redirect: 'error', signal })
      raw = await response.text()
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error(`The Dropbox request was aborted while ${action}.`)
      const reason = excerpt(error?.cause?.message ?? error?.message ?? error, token)
      throw new Error(`Could not reach Dropbox while ${action}: ${reason}. Check the network connection and ${where}. A redirect is not followed, so the access token is never forwarded.`)
    }
    const parsedResult = parseJson(raw)
    const parsed = parsedResult.ok ? parsedResult.value : undefined
    if (response.status === 429) {
      const hint = retryAfterMs(response, parsed, now())
      const delay = (hint === null ? 1000 : hint) + RETRY_SLACK_MS
      const seconds = Math.max(1, Math.ceil((hint === null ? 1000 : hint) / 1000))
      const { summary } = errorDetails(parsed, token)
      const detail = summary ? `, ${summary}` : ''
      if (attempts >= maxRetries || delay > maxDelayMs) {
        throw new DropboxError(`Dropbox is rate limiting requests (HTTP 429${detail}) while ${action}. Wait ${seconds} ${seconds === 1 ? 'second' : 'seconds'} before trying again.`, { status: 429, summary, retryAfterSeconds: seconds })
      }
      attempts += 1
      await sleep(delay)
      continue
    }
    return { response, raw, parsed, parsedOk: parsedResult.ok }
  }
}

function normalizeEntry(entry, folder, token) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Dropbox returned a malformed folder entry.')
  const tag = tagOf(entry)
  if (tag === undefined) throw new Error('Dropbox returned a folder entry without a type.')
  if (tag !== 'file' && tag !== 'folder') return undefined
  const entryName = entry.name
  if (typeof entryName !== 'string' || !entryName) throw new Error(`Dropbox returned a ${tag} entry without a name.`)
  const result = { type: tag, name: redact(entryName, token) }
  const path = typeof entry.path_display === 'string' ? entry.path_display : typeof entry.path_lower === 'string' ? entry.path_lower : undefined
  if (path) result.path = redact(path, token)
  if (typeof entry.id === 'string' && entry.id) result.id = entry.id
  if (tag === 'file') {
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`Dropbox returned the file "${entryName}" without a valid byte size.`)
    result.size = entry.size
  }
  return result
}

function describeFolder(folder) {
  return folder === '' ? 'the root folder' : `the folder "${folder}"`
}

/**
 * List every entry in one Dropbox folder, following has_more through list_folder/continue.
 * Returns `{ folder, count, pages, entries }`; folders have type "folder" and files also carry
 * their byte size. A repeated or missing cursor is malformed and stops the whole listing.
 */
export async function listFolder(options = {}) {
  const {
    folder: wanted = '',
    token,
    apiBaseUrl = DEFAULT_API_BASE_URL,
    doFetch = globalThis.fetch,
    sleep = sleepFor,
    now = Date.now,
    maxRetries = MAX_RETRIES,
    maxDelayMs = MAX_RETRY_DELAY_MS,
    signal,
  } = options
  const secret = requireToken(token)
  const folder = normalizeFolder(wanted)
  const apiBase = normalizeBaseUrl(apiBaseUrl, DEFAULT_API_BASE_URL, 'apiBaseUrl setting')
  const action = 'listing ' + describeFolder(folder)
  const headers = { authorization: 'Bearer ' + secret, 'content-type': 'application/json', accept: 'application/json' }
  let url = `${apiBase}/2/files/list_folder`
  let body = JSON.stringify({ path: folder, recursive: false })
  const entries = []
  const usedCursors = new Set()
  let pages = 0
  for (;;) {
    const { response, raw, parsed, parsedOk } = await postForDropbox({
      url, headers, body: body, action, where: 'the apiBaseUrl setting', token: secret, doFetch, sleep, now, maxRetries, maxDelayMs, signal,
    })
    if (!response.ok) {
      const details = errorDetails(parsed, secret)
      const missing = response.status === 409 && ((details.tag === 'path' && details.pathTag === 'not_found') || /^path\/not_found(?:\/|$)/.test(details.summary ?? ''))
      if (missing) {
        const target = folder === '' ? 'the root folder' : `the folder "${folder}"`
        throw new DropboxError(`Dropbox could not find ${target} (HTTP 409${details.summary ? `, ${details.summary}` : ''}). Check that the folder exists and that the access token can reach it.`, { status: 409, ...details })
      }
      throw refused(action, response.status, parsed, raw, secret)
    }
    if (!parsedOk || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Dropbox returned an unreadable response while ${action} (HTTP ${response.status}).`)
    if (!Array.isArray(parsed.entries)) throw new Error(`Dropbox returned a response without an entries list while ${action}.`)
    pages += 1
    for (const entry of parsed.entries) {
      const normalized = normalizeEntry(entry, folder, secret)
      if (normalized) entries.push(normalized)
    }
    if (typeof parsed.has_more !== 'boolean') throw new Error(`Dropbox returned a response without has_more while ${action}.`)
    if (typeof parsed.cursor !== 'string' || !parsed.cursor) throw new Error(`Dropbox returned a response without a cursor while ${action}.`)
    if (!parsed.has_more) break
    if (usedCursors.has(parsed.cursor)) throw new Error(`Dropbox repeated a cursor while ${action}; stopped to avoid listing the same page forever.`)
    if (pages > 100_000) throw new Error(`Dropbox returned more than 100000 pages while ${action}; stopped.`)
    usedCursors.add(parsed.cursor)
    // A continuation carries exactly the cursor Dropbox returned, nothing else.
    url = `${apiBase}/2/files/list_folder/continue`
    body = JSON.stringify({ cursor: parsed.cursor })
  }
  return { folder, count: entries.length, pages, entries }
}

function normalizeUploaded(parsed, { folder, requestedName, fallbackPath, token }) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Dropbox returned an unreadable file record after the upload.')
  if (typeof parsed.name !== 'string' || !parsed.name) throw new Error('Dropbox returned an uploaded file record without a name.')
  if (typeof parsed.size !== 'number' || !Number.isSafeInteger(parsed.size) || parsed.size < 0) throw new Error(`Dropbox returned the uploaded file "${parsed.name}" without a valid byte size.`)
  const shownName = redact(parsed.name, token)
  const path = typeof parsed.path_display === 'string' ? parsed.path_display : typeof parsed.path_lower === 'string' ? parsed.path_lower : fallbackPath
  const result = { name: shownName, size: parsed.size, folder, path: redact(path, token) }
  if (typeof parsed.id === 'string' && parsed.id) result.id = parsed.id
  if (typeof parsed.rev === 'string' && parsed.rev) result.rev = parsed.rev
  return result
}

/**
 * Upload one file's raw bytes to a Dropbox folder with /2/files/upload. The argument travels as
 * ASCII-safe JSON in Dropbox-API-Arg; the body is the bytes, unchanged. A conflict is reported
 * unless autorename is true, in which case Dropbox's returned name says what it chose.
 */
export async function uploadFile(options = {}) {
  const {
    name,
    bytes,
    folder: wanted = '',
    autorename = false,
    token,
    contentBaseUrl = DEFAULT_CONTENT_BASE_URL,
    doFetch = globalThis.fetch,
    sleep = sleepFor,
    now = Date.now,
    maxRetries = MAX_RETRIES,
    maxDelayMs = MAX_RETRY_DELAY_MS,
    signal,
  } = options
  const secret = requireToken(token)
  const folder = normalizeFolder(wanted)
  const fileName = uploadFileName(name)
  const content = toBytes(bytes)
  if (content.length > MAX_UPLOAD_BYTES) throw uploadLimitError(content.length)
  const contentBase = normalizeBaseUrl(contentBaseUrl, DEFAULT_CONTENT_BASE_URL, 'contentBaseUrl setting')
  const destination = remotePath(folder, fileName)
  const action = `uploading "${fileName}" to "${destination}"`
  const arg = { path: destination, mode: 'add', autorename: Boolean(autorename) }
  const headers = {
    authorization: 'Bearer ' + secret,
    'content-type': 'application/octet-stream',
    'dropbox-api-arg': encodeApiArg(arg),
  }
  // Copy once so a later change to the caller's buffer cannot alter what is sent or reported.
  const rawBody = Buffer.from(content)
  const { response, raw, parsed, parsedOk } = await postForDropbox({
    url: `${contentBase}/2/files/upload`, headers, body: rawBody, action, where: 'the contentBaseUrl setting', token: secret, doFetch, sleep, now, maxRetries, maxDelayMs, signal,
  })
  if (!response.ok) {
    const details = errorDetails(parsed, secret)
    const missingParent = response.status === 409 && ((details.tag === 'path' && details.pathTag === 'not_found') || /^path\/not_found(?:\/|$)/.test(details.summary ?? ''))
    if (missingParent) {
      const target = folder === '' ? 'the root folder' : `the destination folder "${folder}"`
      throw new DropboxError(`Dropbox could not find ${target} while ${action} (HTTP 409${details.summary ? `, ${details.summary}` : ''}). Check that the folder exists and that the access token can write to it.`, { status: 409, ...details })
    }
    throw refused(action, response.status, parsed, raw, secret)
  }
  if (!parsedOk) throw new Error(`Dropbox returned an unreadable response after ${action} (HTTP ${response.status}).`)
  return normalizeUploaded(parsed, { folder, requestedName: fileName, fallbackPath: destination, token: secret })
}

const listOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      folder: { type: 'string' },
      count: { type: 'integer' },
      pages: { type: 'integer' },
      refused: { type: 'boolean' },
      status: { type: 'integer' },
      message: { type: 'string' },
      entries: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            type: { type: 'string' },
            name: { type: 'string' },
            path: { type: 'string' },
            id: { type: 'string' },
            size: { type: 'integer' },
          },
        },
      },
    },
  },
  render: (_args, value) => {
    if (value.refused) return [{ type: 'text', text: value.message }]
    const where = value.folder === '' ? 'the Dropbox root' : value.folder
    const heading = `Listed ${value.count} ${value.count === 1 ? 'entry' : 'entries'} in ${where} across ${value.pages} ${value.pages === 1 ? 'page' : 'pages'}.`
    const lines = value.entries.map(entry => entry.type === 'file' ? `- ${entry.name} — file, ${entry.size} bytes` : `- ${entry.name} — folder`)
    return [{ type: 'text', text: [heading, ...lines].join('\n') }]
  },
}

const uploadOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string' },
      size: { type: 'integer' },
      folder: { type: 'string' },
      path: { type: 'string' },
      id: { type: 'string' },
      rev: { type: 'string' },
    },
  },
  render: (_args, value) => [{ type: 'text', text: `Uploaded ${value.name} (${value.size} bytes) to ${value.path}.` }],
}

/** The operations an app of this build calls, on the token saved or supplied at each call. */
export function serviceFor(ctx, config = {}) {
  return {
    listFolder: async (folder = '') => listFolder({
      folder,
      token: await keyOf(ctx, config),
      apiBaseUrl: config.apiBaseUrl ?? DEFAULT_API_BASE_URL,
    }),
    uploadFile: async ({ name, bytes, folder = '', autorename = true } = {}) => uploadFile({
      name,
      bytes,
      folder,
      autorename,
      token: await keyOf(ctx, config),
      contentBaseUrl: config.contentBaseUrl ?? DEFAULT_CONTENT_BASE_URL,
    }),
  }
}

/** The name an app of this build asks for: `ctx.inject(['dropbox'], …)`. */
export const SERVICE = 'dropbox'

export function apply(ctx, config) {
  const settings = config ?? {}
  const service = serviceFor(ctx, settings)
  ctx.provide(SERVICE, service)

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'dropbox_list_folder',
    description: 'List every entry in a Dropbox folder, following all cursor pages. Returns each file and folder with its name and type; files also carry their size in bytes. Omit folder for the Dropbox root. A missing folder is returned as a readable refusal with refused true, HTTP status 409 and the reason, never as an empty folder or an entries list.',
    parameters: {
      folder: { type: 'string', description: 'Dropbox folder path, such as /Intake. Omit, or give / or an empty string, for the root.' },
    },
    output: listOutput,
    async execute(args) {
      try {
        return await service.listFolder(args?.folder ?? '')
      } catch (error) {
        // A missing folder is a definite answer, not a transport failure: hand the agent the
        // readable refusal as a tool result so it can tell the user, with no entries or count.
        if (error instanceof DropboxError && error.status === 409 && ((error.tag === 'path' && error.pathTag === 'not_found') || /^path\/not_found(?:\/|$)/.test(error.summary ?? ''))) {
          return { refused: true, status: 409, folder: normalizeFolder(args?.folder ?? ''), message: error.message }
        }
        throw error
      }
    },
  })), 'dropbox.list-tool')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'dropbox_upload_file',
    description: 'Upload a workspace file to a Dropbox folder as raw bytes, ending at its original file name. Defaults to the Dropbox root; give folder to choose another folder. Files are limited to 150 MiB. Returns the uploaded name and byte size Dropbox recorded. By default a name already in the folder is autorenamed by Dropbox, such as notes (2).txt, instead of failing; set autorename to false to get a conflict refusal instead.',
    parameters: {
      path: { type: 'string', required: true, description: 'Path of a workspace file to upload, for example notes.txt. The original file name becomes the Dropbox file name.' },
      folder: { type: 'string', description: 'Destination Dropbox folder, such as /Intake. Omit, or give / or an empty string, for the root.' },
      autorename: { type: 'boolean', description: 'When true (the default), let Dropbox rename the upload instead of reporting a conflict when the name is taken. Set to false to refuse a taken name.' },
    },
    output: uploadOutput,
    async execute(args, exec) {
      const input = typeof args?.path === 'string' ? args.path.trim() : ''
      if (!input) throw new Error('Give the path of a workspace file to upload.')
      const fs = await import('node:fs/promises')
      const pathModule = await import('node:path')
      const absolute = pathModule.resolve(exec?.host?.cwd || '', input)
      let stat
      try { stat = await fs.stat(absolute) } catch (error) {
        if (error?.code === 'ENOENT') throw new Error(`The workspace file to upload was not found: ${input}`)
        throw new Error(`The workspace file could not be read: ${input} (${error?.code ?? 'filesystem error'}).`)
      }
      if (!stat.isFile()) throw new Error(`The path to upload is not a regular file: ${input}`)
      if (stat.size > MAX_UPLOAD_BYTES) throw uploadLimitError(stat.size)
      let bytes
      try { bytes = await fs.readFile(absolute, exec?.signal ? { signal: exec.signal } : undefined) } catch (error) {
        if (error?.name === 'AbortError') throw new Error(`Reading the workspace file was aborted: ${input}`)
        throw new Error(`The workspace file could not be read: ${input}.`)
      }
      return service.uploadFile({ name: pathModule.basename(absolute), bytes, folder: args?.folder ?? '', autorename: args?.autorename === undefined ? true : Boolean(args?.autorename) })
    },
  })), 'dropbox.upload-tool')

  // The page and this route share dsh's web origin. Headless dsh has no page; the tools still work.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'dropbox.credential-route')
  })
}

/**
 * The route the form calls. GET says whether a token is saved (never the token); POST saves
 * one; DELETE removes it. Only JSON is accepted, so another origin's page needs a preflight.
 */
export function credentialRoute(ctx) {
  return async function handle(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      const store = ctx.get?.('credentials')
      if (!store) return reply(503, { error: 'This Harness has no credential store.' })
      if (req.method === 'GET') {
        const info = await store.describe(CREDENTIAL)
        return reply(200, { saved: Boolean(info?.configured) })
      }
      if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return reply(415, { error: 'send JSON' })
      if (req.method === 'DELETE') {
        await store.unset(CREDENTIAL)
        return reply(200, { saved: false })
      }
      if (req.method !== 'POST') return reply(405, { error: 'use GET, POST or DELETE' })
      // dsh-apps request reader v2
      const parts = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (received > 20_000) return reply(413, { error: 'the token is too long' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      const value = String(JSON.parse(body || '{}').value ?? '').trim()
      if (!value) return reply(400, { error: 'Enter the access token first.' })
      if (/[\r\n]/.test(value)) return reply(400, { error: 'The access token must be on one line.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}
