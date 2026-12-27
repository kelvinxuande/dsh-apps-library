/**
 * Drive Sweeper: every file in one Google Drive folder, with its size, last-changed date and a link
 * that opens it in Drive, narrowed by text in its name.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the agent
 * calls the same `run` through the `drive_sweeper` tool, so both see the same rows and count.
 *
 * Google Drive's files.list returns only an abbreviated subset of file fields unless `fields` names
 * them, and only one page unless `nextPageToken` is followed. We ask for the fields we show, follow
 * every page, leave out folders and trashed items here as well as in the query, and narrow by name
 * in this half so the count and rows always agree.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'drive-sweeper'
export const inject = ['tools']
export const ROUTE = '/drive-sweeper/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Search']

export const DEFAULT_BASE_URL = 'https://www.googleapis.com/drive/v3'
export const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder'
export const WORKSPACE_MIME_PREFIX = 'application/vnd.google-apps.'
export const DASH = '—'
export const PAGE_SIZE = 100
export const MAX_RETRIES = 3
export const MAX_WAIT_MS = 60_000
export const RETRY_BASE_MS = 500
const MAX_PAGES = 10_000

/** The fields the app relies on, named explicitly because files.list returns only a subset by default. */
export const FILE_FIELDS = 'nextPageToken,files(id,name,size,mimeType,modifiedTime,webViewLink,trashed),incompleteSearch'

/** Settings the Harness validates and passes to `apply`. The token is never written in the bundle. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('Google OAuth 2.0 access token with Drive read access (for example the drive.readonly scope). It is sent only to the configured baseUrl as a Bearer token.'),
  folderId: Schema.string().default('').description('The ID of the one Google Drive folder to list. Open the folder in Drive and copy the ID from its address.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Google Drive API. Keep https://www.googleapis.com/drive/v3 for Google Drive, or give the address of a compatible test server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The token from settings. A missing token is reported in words without calling Google Drive. */
export function tokenOf(config = {}) {
  const token = textOf(config.token)
  if (!token) {
    throw new Error('No Google Drive access token is set. Save a Google OAuth 2.0 access token with Drive read access in the `token` setting under Plugins (select Drive Sweeper), then try again.')
  }
  return token
}

/** The folder from settings. A missing folder is reported in words without calling Google Drive. */
export function folderIdOf(config = {}) {
  const folderId = textOf(config.folderId)
  if (!folderId) {
    throw new Error('No Google Drive folder is set. Add the ID of the folder to list to the `folderId` setting under Plugins (select Drive Sweeper), then try again.')
  }
  return folderId
}

/**
 * The files.list address(es) to try for this `baseUrl`, in order.
 * The real API base ends in /drive/v3, so its endpoint is /drive/v3/files. A test server may be
 * given as the API base (.../drive/v3 or a full .../files address), as a prefix, or as a bare origin.
 */
export function filesEndpoints(config = {}) {
  const raw = textOf(config.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://www.googleapis.com/drive/v3, or the address of your test server, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://www.googleapis.com/drive/v3.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your access token in the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://www.googleapis.com/drive/v3.')
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  let paths
  if (/\/files$/i.test(path)) paths = [path]
  else if (/\/drive\/v3$/i.test(path)) paths = [`${path}/files`]
  else paths = [`${path}/files`, path ? `${path}/drive/v3/files` : '/drive/v3/files']
  return paths.map(ending => new URL(`${parsed.origin}${ending}`))
}

/** Escape a value for a single-quoted Drive query string: backslash and apostrophe are escaped. */
export function escapeQueryValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

/** The query that scopes the read to one folder and asks Drive to leave out folders and trashed items. */
export function queryFor(folderId) {
  const id = escapeQueryValue(folderId)
  return `'${id}' in parents and trashed = false and mimeType != '${FOLDER_MIME_TYPE}'`
}

/** One files.list page address: the same endpoint and folder for every page, with the opaque page token when there is one. */
export function pageUrl(endpoint, folderId, pageToken) {
  const url = new URL(endpoint.href)
  const params = url.searchParams
  params.set('q', queryFor(folderId))
  params.set('fields', FILE_FIELDS)
  params.set('pageSize', String(PAGE_SIZE))
  params.set('supportsAllDrives', 'true')
  params.set('includeItemsFromAllDrives', 'true')
  params.set('corpora', 'allDrives')
  if (pageToken) params.set('pageToken', pageToken)
  return url
}

const malformed = detail => new Error(`Google Drive sent a file in an unexpected shape (${detail}). Nothing was listed; try again.`)

/** True for Google Docs, Sheets, Slides and other native Workspace files, which carry no byte size. */
export function isWorkspaceFile(file) {
  return typeof file?.mimeType === 'string' && file.mimeType.startsWith(WORKSPACE_MIME_PREFIX)
}

/**
 * A file's size in whole kilobytes, rounded to the nearest KB (1 KB = 1024 bytes), such as "12 KB".
 * Native Workspace files and files without a byte size show an em dash instead of a made-up number.
 */
export function formatSize(file) {
  if (isWorkspaceFile(file)) return DASH
  const raw = file?.size
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return DASH
  let bytes
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) throw malformed('unreadable byte size')
    bytes = BigInt(raw)
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    bytes = BigInt(raw.trim())
  } else {
    throw malformed('unreadable byte size')
  }
  // Round half up in integer arithmetic: 12288 bytes is 12 KB, 1536 bytes is 2 KB.
  return `${(bytes + 512n) / 1024n} KB`
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })

/** A readable calendar date in UTC, such as "Dec 18, 2026", or null when the time cannot be read. */
export function formatLastChanged(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const when = Date.parse(value)
  if (!Number.isFinite(when)) return null
  return DATE_FORMAT.format(new Date(when))
}

/**
 * One API item as an internal file, or null for a folder or a trashed item.
 * Validates the fields the app relies on, so a malformed reply never becomes a misleading row.
 */
export function fileFrom(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw malformed('not an object')
  if (item.mimeType !== undefined && typeof item.mimeType !== 'string') throw malformed('unreadable file type')
  if (item.mimeType === FOLDER_MIME_TYPE || item.trashed === true) return null
  if (typeof item.name !== 'string') throw malformed('missing file name')
  const lastChanged = formatLastChanged(item.modifiedTime)
  if (lastChanged === null) throw malformed('missing or unreadable last-changed time')
  const size = formatSize(item)
  let link = null
  if (typeof item.webViewLink === 'string') {
    try {
      const parsed = new URL(item.webViewLink)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') link = item.webViewLink
    } catch { /* fall back to the file's Drive address below */ }
  }
  if (!link) {
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) throw malformed('missing Drive link')
    link = `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`
  }
  return { name: item.name, size, lastChanged, link }
}

/** Files whose name contains the typed text, ignoring case and surrounding spaces. Empty keeps them all. */
export function matching(files, nameContains) {
  const wanted = textOf(nameContains).toLowerCase()
  if (!wanted) return files.slice()
  return files.filter(file => file.name.toLowerCase().includes(wanted))
}

/** The summary wording shown above the rows and returned to the agent. */
export function summaryFor(count) {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

/** The four columns the screen shows, headed by the plan's own words. */
export function toRow(file) {
  return {
    Name: file.name,
    Size: file.size,
    'Last changed': file.lastChanged,
    Link: file.link,
  }
}

/** How long a Retry-After header asks us to wait, in milliseconds, or null when it gives no usable time. */
export function retryAfterMs(headers, now = Date.now()) {
  const raw = headers?.get?.('retry-after')
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const value = raw.trim()
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value)
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : null
  }
  const when = Date.parse(value)
  return Number.isFinite(when) ? Math.max(0, when - now) : null
}

/** True when Drive's refusal is a rate or quota limit that is worth waiting out. */
export function isRateLimited(status, reasons = [], errorStatus = '') {
  if (status === 429) return true
  if (status !== 403) return false
  if (errorStatus === 'RESOURCE_EXHAUSTED') return true
  return reasons.some(reason => /^(?:userRateLimitExceeded|rateLimitExceeded|dailyLimitExceeded|sharingRateLimitExceeded)$/i.test(reason))
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const networkFailure = (url, cause) => {
  const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
  return new Error(`Could not reach Google Drive at ${url.origin}. Check your network connection and the \`baseUrl\` setting (${detail}). Nothing was listed; try again.`)
}

const detailOf = info => info.message ? `: ${info.message.replace(/\s+/g, ' ').trim().slice(0, 240)}` : ''

const notFoundError = () => new Error('Google Drive could not find that folder or endpoint (HTTP 404). Check the `folderId`, `baseUrl` and `token` settings under Plugins, then try again. Nothing was listed.')

/** Pull the reason codes and human message out of a Drive error reply without trusting its shape. */
function errorInfoOf(text) {
  const empty = { reasons: [], message: '', status: '' }
  if (!text) return empty
  let body
  try { body = JSON.parse(text) } catch { return empty }
  const error = body?.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return empty
  const reasons = Array.isArray(error.errors)
    ? error.errors.map(item => typeof item?.reason === 'string' ? item.reason : '').filter(Boolean)
    : []
  return {
    reasons,
    message: typeof error.message === 'string' ? error.message : '',
    status: typeof error.status === 'string' ? error.status : '',
  }
}

/**
 * One page, retrying rate limits and temporary server failures with Retry-After when Drive gives
 * one, otherwise with bounded exponential backoff and jitter. A 404 is returned as a sentinel so
 * the caller can try another address for a custom baseUrl.
 */
async function fetchPage(url, token, fetchImpl, sleep, now, random) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  }
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(url.href, { method: 'GET', headers })
    } catch (cause) {
      throw networkFailure(url, cause)
    }
    let text = ''
    try { text = await response.text() } catch { /* the status is what matters */ }
    const status = response.status
    const info = errorInfoOf(text)
    const limited = isRateLimited(status, info.reasons, info.status)
    const temporary = limited || (status >= 500 && status <= 599)
    if (temporary) {
      if (retries >= MAX_RETRIES) {
        throw new Error(limited
          ? `Google Drive is still limiting requests (HTTP ${status}) after ${MAX_RETRIES} retries. Nothing was listed; try again later.`
          : `Google Drive is still unavailable (HTTP ${status}) after ${MAX_RETRIES} retries. Nothing was listed; try again later.`)
      }
      const asked = retryAfterMs(response.headers, now())
      if (asked !== null && asked > MAX_WAIT_MS) {
        throw new Error(`Google Drive asked us to wait ${Math.ceil(asked / 1000)} seconds (HTTP ${status}). Nothing was listed; try again later.`)
      }
      // Retry-After is honored as given. Otherwise wait 500 ms, 1 s, then 2 s, each with jitter below its own step.
      const wait = asked !== null
        ? asked
        : Math.min(MAX_WAIT_MS, RETRY_BASE_MS * 2 ** retries + Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * RETRY_BASE_MS))
      retries += 1
      await sleep(wait)
      continue
    }
    if (status === 401) {
      throw new Error('Google Drive refused the access token (HTTP 401). The token may be invalid or expired. Save a valid Google OAuth 2.0 access token with Drive read access in the `token` setting under Plugins (select Drive Sweeper), then try again. Nothing was listed.')
    }
    if (status === 403) {
      throw new Error(`Google Drive refused access to this folder (HTTP 403${detailOf(info)}). Check that the access token in the \`token\` setting under Plugins has Drive read access and that the Drive API is enabled for it, then try again. Nothing was listed.`)
    }
    if (status === 404) return { notFound: true }
    if (status === 400) {
      throw new Error(`Google Drive rejected the request (HTTP 400${detailOf(info)}). Check the \`folderId\` and \`baseUrl\` settings under Plugins, then try again. Nothing was listed.`)
    }
    if (!response.ok) {
      throw new Error(`Google Drive answered with HTTP ${status} while reading this folder${detailOf(info)}. Nothing was listed; try again.`)
    }
    let body
    try {
      body = JSON.parse(text)
    } catch {
      throw new Error('Google Drive sent a reply that could not be read as JSON. Nothing was listed; try again.')
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Google Drive sent an unexpected reply while listing files. Nothing was listed; try again.')
    }
    if (body.incompleteSearch === true) {
      throw new Error('Google Drive could not finish searching the whole folder, so the list would be incomplete. Nothing was listed; try again in a little while.')
    }
    const files = body.files === undefined ? [] : body.files
    if (!Array.isArray(files)) {
      throw new Error('Google Drive sent an unexpected reply while listing files (expected a list of files). Nothing was listed; try again.')
    }
    const nextPageToken = body.nextPageToken
    if (nextPageToken !== undefined && nextPageToken !== null && typeof nextPageToken !== 'string') {
      throw new Error('Google Drive sent an unexpected next-page token. Nothing was listed; try again.')
    }
    return { files, nextPageToken: nextPageToken || null }
  }
}

/**
 * Every non-folder, non-trashed file in the configured folder, read across all pages.
 * `deps` (fetch, sleep, now, random) exists so tests can supply stand-ins; the app uses the defaults.
 */
export async function readFolderFiles(config = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('This runtime cannot make web requests, so Google Drive cannot be read.')
  const sleep = deps.sleep ?? defaultSleep
  const now = deps.now ?? (() => Date.now())
  const random = deps.random ?? Math.random
  const token = tokenOf(config)
  const folderId = folderIdOf(config)
  const candidates = filesEndpoints(config)

  let endpoint = null
  let page = null
  for (const candidate of candidates) {
    const answer = await fetchPage(pageUrl(candidate, folderId), token, fetchImpl, sleep, now, random)
    if (answer.notFound) continue
    endpoint = candidate
    page = answer
    break
  }
  if (!endpoint) throw notFoundError()

  const files = []
  const seenTokens = new Set()
  let pages = 0
  for (;;) {
    if (++pages > MAX_PAGES) throw new Error('Google Drive kept reporting more pages than expected. Nothing was listed; try again later.')
    for (const item of page.files) {
      const file = fileFrom(item)
      if (file) files.push(file)
    }
    const nextToken = page.nextPageToken
    if (!nextToken) break
    if (seenTokens.has(nextToken)) throw new Error('Google Drive repeated a page token while reading this folder. Nothing was listed; try again later.')
    seenTokens.add(nextToken)
    page = await fetchPage(pageUrl(endpoint, folderId, nextToken), token, fetchImpl, sleep, now, random)
    if (page.notFound) throw notFoundError()
  }
  return files
}

/** The app's one operation: what the screen's route and the agent's tool both call. */
export async function run(input = {}, config = Config({}), deps = {}) {
  const action = input?.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const files = await readFolderFiles(config, deps)
  const rows = matching(files, input?.nameContains).map(toRow)
  return { summary: summaryFor(rows.length), rows }
}

/** The answer the agent reads: the count first, then one line per file with its link. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`${row.Name} — Size: ${row.Size} — Last changed: ${row['Last changed']} — ${row.Link}`)
  }
  return lines.join('\n')
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, config = Config({}), deps = {}) {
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
    if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Send a JSON object with the text to search for.' })
    reply(200, await run({ action: sent.action, nameContains: sent.nameContains }, config, deps))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'drive_sweeper',
    description: 'List the files in the configured Google Drive folder, with each file\'s name, size in whole KB (— for Google Docs and other Workspace files that have no byte size), last-changed date and a link that opens it in Drive. Folders and trashed files are left out, and every page is read. Use it to count, list or find files in that folder, optionally narrowed to names containing the given text (ignoring case).',
    parameters: {
      nameContains: { type: 'string', description: 'Optional text that a file\'s name must contain, ignoring case and surrounding spaces. Leave out or leave empty to list every file in the folder.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      return run({ ...(args ?? {}) }, config)
    },
  })), 'drive-sweeper.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'drive-sweeper.route')
  })
}
