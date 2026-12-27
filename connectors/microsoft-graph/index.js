/**
 * Microsoft Graph for OneDrive: list files in a folder and upload a file to
 * Handovers with a sequential upload session.
 *
 * The native tools and the `microsoftGraph` service call these same functions.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'microsoft-graph'
export const inject = ['tools']
export const SERVICE = 'microsoftGraph'

export const DEFAULT_BASE_URL = 'https://graph.microsoft.com/v1.0'
export const DEFAULT_FOLDER = 'Handovers'
/** Every non-final fragment is exactly this many bytes: 320 KiB. */
export const FRAGMENT_SIZE = 327680
const MAX_RETRIES = 5
const MAX_RETRY_WAIT_MS = 120000
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])

export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('Delegated Microsoft Entra access token for Microsoft Graph. It needs Files.Read to list files and Files.ReadWrite to upload.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Microsoft Graph root. A bare host gets /v1.0; the default is https://graph.microsoft.com/v1.0.'),
})

export class GraphError extends Error {
  constructor(message, { status, code } = {}) {
    super(message)
    this.name = 'GraphError'
    this.status = status
    this.code = code
  }
}

class UploadSessionGoneError extends Error {}

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function runtimeFor(runtime) {
  return {
    fetchImpl: runtime?.fetchImpl ?? globalThis.fetch,
    sleep: runtime?.sleep ?? defaultSleep,
  }
}

function redact(text, token) {
  let safe = String(text ?? '')
  if (token) safe = safe.split(token).join('[redacted]')
  return safe
}

function accessToken(config) {
  const raw = typeof config?.token === 'string' ? config.token : ''
  const token = raw.trim()
  if (!token) {
    throw new Error('Microsoft Graph needs an access token. Set the token setting on the microsoft-graph connector to a delegated Microsoft Graph access token, then try again.')
  }
  if (/[\r\n]/.test(token)) {
    throw new Error('The token setting on the microsoft-graph connector is not a valid access token.')
  }
  return token
}

/** Normalize the configured Graph root; a bare host gets the v1.0 API path. */
export function resolveBaseUrl(value = DEFAULT_BASE_URL) {
  const raw = typeof value === 'string' ? value.trim() : ''
  let url
  try {
    url = new URL(raw || DEFAULT_BASE_URL)
  } catch {
    throw new Error(`The baseUrl setting on the microsoft-graph connector is not a valid URL: ${raw}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The baseUrl setting on the microsoft-graph connector must be an http or https address.')
  }
  if (url.username || url.password) {
    throw new Error('The baseUrl setting on the microsoft-graph connector must not contain credentials.')
  }
  if (url.search || url.hash) {
    throw new Error('The baseUrl setting on the microsoft-graph connector must not contain a query or fragment.')
  }
  let path = url.pathname.replace(/\/+$/, '')
  if (!path) path = '/v1.0'
  return `${url.origin}${path}`
}

/** RFC 3986 segment encoding that also escapes ! ' ( ) *. */
function encodeSegment(segment) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function normalizeFolder(folder) {
  const raw = typeof folder === 'string' ? folder : String(folder ?? '')
  const parts = raw.trim().split('/').map(part => part.trim()).filter(Boolean)
  if (parts.length === 0 || (parts.length === 1 && parts[0].toLowerCase() === 'root')) return ''
  return parts.join('/')
}

function folderUrl(base, folder) {
  if (!folder) return `${base}/me/drive/root/children`
  return `${base}/me/drive/root:/${folder.split('/').map(encodeSegment).join('/')}:/children`
}

function fileNameFor(name) {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('The upload needs a file name.')
  }
  if (name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) {
    throw new Error('The upload needs a file name, not a path or a reserved name. Pass the file name separately from its bytes.')
  }
  return name
}

function bytesFor(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes)
  throw new TypeError('The upload needs the file bytes as a Buffer, Uint8Array or ArrayBuffer.')
}

function retryAfterMs(response) {
  const header = response.headers.get('retry-after')
  if (header === null || header.trim() === '') return undefined
  const text = header.trim()
  const seconds = Number(text)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const at = Date.parse(text)
  if (Number.isFinite(at)) return Math.max(0, at - Date.now())
  return undefined
}

async function discard(response) {
  try {
    if (response.body) await response.body.cancel()
  } catch {
    // The reply is being thrown away; a body that cannot be cancelled does not change the outcome.
  }
}

async function errorDetail(response, token) {
  let text = ''
  try {
    text = await response.text()
  } catch {
    return { code: '', message: '' }
  }
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return { code: '', message: '' }
  }
  const error = payload && typeof payload === 'object' ? payload.error : undefined
  if (!error || typeof error !== 'object') return { code: '', message: '' }
  const code = typeof error.code === 'string' ? redact(error.code, token).slice(0, 200) : ''
  const message = typeof error.message === 'string' ? redact(error.message, token).slice(0, 800) : ''
  return { code, message }
}

async function failureFor(response, action, token) {
  const { code, message } = await errorDetail(response, token)
  const status = response.status
  const codePart = code ? `, ${code}` : ''
  const detail = message ? `: ${message}` : ''
  if (status === 401) {
    return new GraphError('Microsoft Graph refused the access token (HTTP 401). Check the connector\'s token setting; it may be wrong or expired.', { status, code })
  }
  if (status === 403) {
    return new GraphError(`Microsoft Graph refused permission while ${action} (HTTP 403${codePart})${detail}. The access token needs Files.Read to list files and Files.ReadWrite to upload.`, { status, code })
  }
  if (status === 409) {
    return new GraphError(`Microsoft Graph reported a name conflict while ${action} (HTTP 409${codePart})${detail}.`, { status, code })
  }
  if (status === 507) {
    return new GraphError(`Microsoft Graph reported insufficient storage while ${action} (HTTP 507${codePart})${detail}.`, { status, code })
  }
  if (status === 429) {
    return new GraphError(`Microsoft Graph is still throttling requests while ${action} (HTTP 429${codePart}) after ${MAX_RETRIES} retries${detail}. Try again later.`, { status, code })
  }
  if (RETRYABLE_STATUSES.has(status)) {
    return new GraphError(`Microsoft Graph is still unavailable while ${action} (HTTP ${status}${codePart}) after ${MAX_RETRIES} retries${detail}. Try again later.`, { status, code })
  }
  if (status === 404) {
    return new GraphError(`Microsoft Graph could not find the requested item while ${action} (HTTP 404${codePart})${detail}. Check that the folder exists and that the token can access it.`, { status, code })
  }
  return new GraphError(`Microsoft Graph request failed while ${action} (HTTP ${status}${codePart})${detail}.`, { status, code })
}

/**
 * Send one request, waiting and repeating it on throttling and temporary
 * failures. The request body is rebuilt by fetchImpl each time it is called.
 */
function unconfirmedUpload(action, status) {
  return new GraphError(`Microsoft Graph upload unconfirmed while ${action}: the final fragment may have been stored. The upload is unconfirmed; check the Handovers folder in OneDrive before uploading again.`, { status })
}

async function sendWithRetry(url, init, { fetchImpl, sleep }, action, token, finalFragment = false) {
  for (let retries = 0; ; retries += 1) {
    let response
    try {
      response = await fetchImpl(url, init)
    } catch (error) {
      if (finalFragment) throw unconfirmedUpload(action)
      if (retries < MAX_RETRIES) {
        await sleep(500 * 2 ** retries)
        continue
      }
      const reason = typeof error?.cause?.code === 'string' ? ` (${error.cause.code})` : ''
      throw new GraphError(`Could not reach Microsoft Graph while ${action}${reason}. Check the network connection and the baseUrl setting, then try again.`)
    }
    if (finalFragment && response.status >= 500 && response.status !== 507) {
      await discard(response)
      throw unconfirmedUpload(action, response.status)
    }
    if (!RETRYABLE_STATUSES.has(response.status)) return response
    if (retries >= MAX_RETRIES) return response
    const hinted = retryAfterMs(response)
    const wait = hinted ?? 500 * 2 ** retries
    await discard(response)
    if (wait > MAX_RETRY_WAIT_MS) {
      const asked = hinted !== undefined ? ` asked for a wait of ${Math.ceil(wait / 1000)} seconds` : ' needs a wait longer than 120 seconds'
      throw new GraphError(`Microsoft Graph${asked} before retrying while ${action} (HTTP ${response.status}). The connector will not wait more than 120 seconds; try again later.`, { status: response.status })
    }
    await sleep(wait)
  }
}

async function jsonReply(response, action, token) {
  let text
  try {
    text = await response.text()
  } catch {
    throw new GraphError(`Microsoft Graph returned a reply that could not be read while ${action}.`)
  }
  if (!text.trim()) {
    throw new GraphError(`Microsoft Graph returned an empty reply while ${action} (HTTP ${response.status}).`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new GraphError(`Microsoft Graph returned a reply that was not JSON while ${action} (HTTP ${response.status}).`)
  }
}

function normalizeDriveItem(item, action) {
  if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name || !Number.isInteger(item.size) || item.size < 0) {
    throw new GraphError(`Microsoft Graph returned a malformed file item while ${action}: expected a name and a non-negative integer size.`)
  }
  const file = { name: item.name, size: item.size }
  if (typeof item.id === 'string') file.id = item.id
  if (typeof item.lastModifiedDateTime === 'string') file.lastModifiedDateTime = item.lastModifiedDateTime
  if (typeof item.webUrl === 'string') file.webUrl = item.webUrl
  return file
}

/**
 * List every file in a OneDrive folder (default Handovers), following every
 * @odata.nextLink. Folders and OneNote packages are skipped.
 */
export async function listFiles(config, folder = DEFAULT_FOLDER, runtime = {}) {
  const token = accessToken(config)
  const base = resolveBaseUrl(config?.baseUrl)
  const normalized = normalizeFolder(folder)
  const origin = new URL(base).origin
  const { fetchImpl, sleep } = runtimeFor(runtime)
  let url = folderUrl(base, normalized)
  const seen = new Set([url])
  const files = []
  const action = normalized ? `listing files in ${normalized}` : 'listing files at the OneDrive root'
  for (;;) {
    const response = await sendWithRetry(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error',
    }, { fetchImpl, sleep }, action, token)
    if (!response.ok) throw await failureFor(response, action, token)
    const page = await jsonReply(response, action, token)
    if (!page || typeof page !== 'object' || !Array.isArray(page.value)) {
      throw new GraphError(`Microsoft Graph returned an unexpected reply while ${action}: expected an object with a value array.`)
    }
    for (const item of page.value) {
      if (item && typeof item === 'object' && (item.folder || item.package)) continue
      files.push(normalizeDriveItem(item, action))
    }
    const next = page['@odata.nextLink']
    if (next === undefined || next === null || next === '') break
    if (typeof next !== 'string') {
      throw new GraphError(`Microsoft Graph returned a malformed @odata.nextLink while ${action}.`)
    }
    let resolved
    try {
      resolved = new URL(next, url)
    } catch {
      throw new GraphError(`Microsoft Graph returned a malformed @odata.nextLink while ${action}.`)
    }
    if (resolved.origin !== origin) {
      throw new GraphError(`Microsoft Graph returned a next page on another origin while ${action}; the connector will not send the access token there.`)
    }
    const nextUrl = resolved.toString()
    if (seen.has(nextUrl)) {
      throw new GraphError(`Microsoft Graph repeated a page link while ${action}; the listing was stopped instead of returning a partial or duplicated result.`)
    }
    seen.add(nextUrl)
    url = nextUrl
  }
  return { folder: normalized || 'root', count: files.length, files }
}

async function createUploadSession(base, token, fileName, runtime, action) {
  const url = `${base}/me/drive/root:/${encodeSegment(DEFAULT_FOLDER)}/${encodeSegment(fileName)}:/createUploadSession`
  const body = JSON.stringify({
    item: {
      '@microsoft.graph.conflictBehavior': 'rename',
      name: fileName,
    },
  })
  const response = await sendWithRetry(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body,
    redirect: 'error',
  }, runtime, action, token)
  if (!response.ok) throw await failureFor(response, action, token)
  const session = await jsonReply(response, action, token)
  if (!session || typeof session !== 'object' || typeof session.uploadUrl !== 'string' || !session.uploadUrl) {
    throw new GraphError(`Microsoft Graph did not return an uploadUrl while ${action}.`, { status: response.status })
  }
  let uploadUrl
  try {
    uploadUrl = new URL(session.uploadUrl, url)
  } catch {
    throw new GraphError(`Microsoft Graph returned an invalid uploadUrl while ${action}.`, { status: response.status })
  }
  if (uploadUrl.protocol !== 'http:' && uploadUrl.protocol !== 'https:') {
    throw new GraphError(`Microsoft Graph returned an unsupported uploadUrl while ${action}.`, { status: response.status })
  }
  return uploadUrl.toString()
}

async function sendFragments(uploadUrl, bytes, fileName, token, runtime, actionBase) {
  const { fetchImpl, sleep } = runtime
  const total = bytes.length
  let offset = 0
  for (;;) {
    const isFinal = offset + FRAGMENT_SIZE >= total
    const length = total === 0 ? 0 : Math.min(FRAGMENT_SIZE, total - offset)
    const last = total === 0 ? 0 : offset + length - 1
    const action = `${actionBase}, bytes ${offset}-${last} of ${total}`
    const fragment = bytes.subarray(offset, offset + length)
    // The upload URL is pre-authenticated. Never put Authorization on these PUTs.
    const headers = {
      'Content-Range': `bytes ${offset}-${last}/${total}`,
      'Content-Length': String(length),
    }
    const response = await sendWithRetry(uploadUrl, { method: 'PUT', headers, body: fragment, redirect: 'error' }, { fetchImpl, sleep }, action, token, isFinal)
    if (response.status === 404) {
      await discard(response)
      throw new UploadSessionGoneError('The upload session expired or disappeared.')
    }
    if (response.status === 202 && !isFinal) {
      await discard(response)
      offset += length
      continue
    }
    if ((response.status === 200 || response.status === 201) && isFinal) {
      // The final reply must be the completed driveItem. The bytes may already
      // be stored even when this reply is unreadable, so never guess the stored
      // name or size from what was sent: report the upload as unconfirmed and
      // tell the caller to check the Handovers folder before uploading again.
      let completed
      try {
        completed = JSON.parse(await response.text())
      } catch {
        throw new GraphError(`Microsoft Graph upload unconfirmed while ${action}: the final reply could not be read as the completed file. The upload is unconfirmed; check the Handovers folder in OneDrive before uploading again.`, { status: response.status })
      }
      const item = completed && typeof completed === 'object' && !Array.isArray(completed) ? completed : {}
      if (typeof item.name !== 'string' || item.name.trim().length === 0) {
        throw new GraphError(`Microsoft Graph upload unconfirmed while ${action}: the final reply did not include a valid file name. The upload is unconfirmed; check the Handovers folder in OneDrive before uploading again.`, { status: response.status })
      }
      const reportedName = item.name
      if (!Number.isInteger(item.size) || item.size < 0) {
        throw new GraphError(`Microsoft Graph upload unconfirmed while ${action}: the final reply for ${reportedName} did not include a valid file size. The upload is unconfirmed; check the Handovers folder in OneDrive before uploading again.`, { status: response.status })
      }
      const reportedSize = item.size
      if (reportedSize !== total) {
        throw new GraphError(`Microsoft Graph upload unconfirmed while ${action}: it reported ${reportedName} as ${reportedSize} bytes, but ${total} bytes were sent. The upload is unconfirmed; check the Handovers folder in OneDrive before uploading again.`, { status: response.status })
      }
      const result = { name: reportedName, size: reportedSize, message: `Uploaded ${reportedName}, ${reportedSize} bytes` }
      if (typeof item.id === 'string') result.id = item.id
      return result
    }
    if (response.status >= 200 && response.status < 300) {
      await discard(response)
      if (isFinal) {
        throw new GraphError(`Microsoft Graph returned an unexpected HTTP ${response.status} reply instead of the completed file while ${action}.`)
      }
      throw new GraphError(`Microsoft Graph reported the upload complete after only ${offset} of ${total} bytes while ${action}.`)
    }
    throw await failureFor(response, action, token)
  }
}

/**
 * Upload raw file bytes to Handovers. Always creates an upload session, sends
 * one sequential fragment at a time, and returns the completed file's name,
 * size and the shared message `Uploaded <name>, <size> bytes`.
 */
export async function uploadFile(config, input, runtime = {}) {
  const token = accessToken(config)
  const base = resolveBaseUrl(config?.baseUrl)
  const fileName = fileNameFor(input?.name)
  const bytes = bytesFor(input?.bytes)
  const { fetchImpl, sleep } = runtimeFor(runtime)
  let restarts = 0
  for (;;) {
    const creating = `starting the upload of ${fileName} to ${DEFAULT_FOLDER}`
    const uploadUrl = await createUploadSession(base, token, fileName, { fetchImpl, sleep }, creating)
    try {
      return await sendFragments(uploadUrl, bytes, fileName, token, { fetchImpl, sleep }, `uploading ${fileName} to ${DEFAULT_FOLDER}`)
    } catch (error) {
      if (!(error instanceof UploadSessionGoneError)) throw error
      if (restarts >= 2) {
        throw new GraphError(`Microsoft Graph discarded the upload session for ${fileName} again (HTTP 404). The connector restarted the upload twice without success; try again later.`, { status: 404 })
      }
      restarts += 1
    }
  }
}

function serviceFor(config) {
  return {
    listFiles: (folder = DEFAULT_FOLDER) => listFiles(config, folder),
    uploadFile: input => uploadFile(config, input),
  }
}

const listOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      folder: { type: 'string' },
      count: { type: 'integer' },
      files: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            size: { type: 'integer' },
            id: { type: 'string' },
            lastModifiedDateTime: { type: 'string' },
            webUrl: { type: 'string' },
          },
        },
      },
    },
  },
  render: (_args, value) => {
    const where = value.folder === 'root' ? 'the OneDrive root' : `${value.folder}`
    const heading = `Found ${value.count} ${value.count === 1 ? 'file' : 'files'} in ${where}.`
    const lines = value.files.map(file => `- ${file.name} (${file.size} bytes)`)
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
      message: { type: 'string' },
      id: { type: 'string' },
    },
  },
  render: (_args, value) => [{ type: 'text', text: value.message }],
}

export function apply(ctx, config) {
  ctx.provide(SERVICE, serviceFor(config))
  ctx.tools.register(defineTool({
    name: 'microsoft_graph_list_files',
    description: 'List every file in a Microsoft OneDrive folder through Microsoft Graph, defaulting to Handovers. Follows all pages and returns each file\'s name, size and available metadata. Subfolders are omitted.',
    parameters: {
      folder: { type: 'string', description: 'Folder path in the OneDrive drive, such as Handovers or Handovers/Archive. Omit for Handovers; use / or root for the drive root.' },
    },
    output: listOutput,
    async execute(args) {
      return listFiles(config, args?.folder ?? DEFAULT_FOLDER)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'microsoft_graph_upload_file',
    description: 'Upload a workspace file to the Handovers folder in Microsoft OneDrive through Microsoft Graph. Always uses an upload session, sends large files in sequential fragments and returns the completed file\'s name and byte size.',
    parameters: {
      path: { type: 'string', required: true, description: 'Path of the file to upload in the workspace, for example handover.bin.' },
    },
    output: uploadOutput,
    async execute(args) {
      const path = typeof args?.path === 'string' ? args.path.trim() : ''
      if (!path) throw new Error('Give the path of a workspace file to upload.')
      const fs = await import('node:fs/promises')
      const pathModule = await import('node:path')
      const absolute = pathModule.resolve(path)
      let bytes
      try {
        const stat = await fs.stat(absolute)
        if (!stat.isFile()) throw new Error('not a regular file')
        bytes = await fs.readFile(absolute)
      } catch (error) {
        if (error?.code === 'ENOENT') throw new Error(`The file to upload was not found: ${path}`)
        if (error?.message === 'not a regular file') throw new Error(`The path to upload is not a file: ${path}`)
        throw new Error(`The file to upload could not be read: ${path}`)
      }
      return uploadFile(config, { name: pathModule.basename(absolute), bytes })
    },
  }))
}
