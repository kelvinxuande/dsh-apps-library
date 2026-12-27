/**
 * Roster: every person on one Google Sheet's Roster tab, with their team, hours, cost exactly as
 * the sheet formats it, and manager. Write total puts a live SUM formula over the Cost column into
 * Roster!I1 and asks Sheets to parse it as a formula.
 *
 * The host half owns the work. The screen (client.js) calls `run` through its route, and the agent
 * calls the same `run` through the `roster_run` tool, so both see the same rows and count.
 *
 * Two details of the Sheets API shape the read. values.get omits trailing empty cells from every
 * returned row, so a missing Manager is simply an index past the end of that row; it is never a
 * reason to drop the person. And FORMATTED_VALUE returns cost as displayed (for example "$800.00"),
 * not as a raw number, so the cell is shown as it came. The write uses USER_ENTERED for the same
 * reason: RAW would store "=SUM(E2:E)" as text instead of a formula the sheet keeps recalculating.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'roster'
export const inject = ['tools']
export const ROUTE = '/roster/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Write total']

export const DEFAULT_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets'
export const TAB = 'Roster'
export const READ_RANGE = 'Roster!A1:G'
export const WRITE_RANGE = 'Roster!I1'
export const TOTAL_FORMULA = '=SUM(E2:E)'
export const DASH = '—'
export const TEAM_COLUMNS = ['Name', 'Team', 'Hours', 'Cost', 'Manager']
export const MAX_RETRIES = 3
export const MAX_WAIT_MS = 60_000
export const RETRY_BASE_MS = 500

/** Where each shown column sits in the tab when the heading is recognised; otherwise by position in A:G. */
const DEFAULT_COLUMN_INDEX = { Name: 0, Team: 1, Hours: 2, Cost: 4, Manager: 6 }

/** Settings the Harness validates and passes to `apply`. The token is never written in the bundle. */
export const Config = Schema.object({
  token: Schema.string().role('secret').default('').description('Google OAuth 2.0 access token with access to the spreadsheet (for example the spreadsheets scope). It is sent only to the configured baseUrl as a Bearer token.'),
  spreadsheetId: Schema.string().default('').description('The ID of the one Google Sheet whose tab named Roster to show. Copy it from the sheet\'s address between /d/ and /edit.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Address of the Google Sheets API. Keep the default https://sheets.googleapis.com/v4/spreadsheets for Google Sheets, or give the address of a compatible test server.'),
})

const textOf = value => value === null || value === undefined ? '' : String(value).trim()

/** The token from settings. A missing token is reported in words without calling Google Sheets. */
export function tokenOf(config = {}) {
  const token = textOf(config.token)
  if (!token) {
    throw new Error('No Google Sheets access token is set. Save a Google OAuth 2.0 access token in the `token` setting under Plugins (select Roster), then try again.')
  }
  return token
}

/** The spreadsheet from settings. A missing ID is reported in words without calling Google Sheets. */
export function spreadsheetIdOf(config = {}) {
  const spreadsheetId = textOf(config.spreadsheetId)
  if (!spreadsheetId) {
    throw new Error('No Google Sheet is set. Add the spreadsheet ID to the `spreadsheetId` setting under Plugins (select Roster), then try again.')
  }
  return spreadsheetId
}

/**
 * The API bases to try for this `baseUrl`, in order, without a trailing slash.
 * The real base ends in /v4/spreadsheets. A test server may be given as that full base, as .../v4,
 * as a bare origin, or as some other prefix. A prefix tries the standard suffix first and then the
 * prefix itself, because a proxy may mount the API directly; only a 404 moves to the next one.
 */
export function apiBases(config = {}) {
  const raw = textOf(config.baseUrl) || DEFAULT_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('The `baseUrl` setting is not a valid web address. Use https://sheets.googleapis.com/v4/spreadsheets, or the address of your test server, then try again.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The `baseUrl` setting must be an http or https web address, such as https://sheets.googleapis.com/v4/spreadsheets.')
  }
  if (parsed.username || parsed.password) {
    throw new Error('The `baseUrl` setting must not contain a username or password. Remove them from the address and keep your access token in the `token` setting.')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('The `baseUrl` setting must be a plain API address without a query or fragment, such as https://sheets.googleapis.com/v4/spreadsheets.')
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  let paths
  if (/\/v4\/spreadsheets$/i.test(path)) paths = [path]
  else if (/\/v4$/i.test(path)) paths = [`${path}/spreadsheets`]
  else if (/\/spreadsheets$/i.test(path)) paths = [path]
  else if (!path) paths = ['/v4/spreadsheets']
  else paths = [`${path}/v4/spreadsheets`, path]
  return [...new Set(paths)].map(ending => `${parsed.origin}${ending}`)
}

// A colon is legal in a URL path, and the documented examples show Roster!A1:G as written.
// Encoding the rest of the range keeps any unusual spreadsheet ID or range safe in the address.
const encodePathPart = value => encodeURIComponent(String(value)).replace(/%3A/gi, ':')

/** One values.get address: formatted values, so cost is the text the sheet displays. */
export function readUrl(base, spreadsheetId) {
  const url = new URL(`${base}/${encodeURIComponent(spreadsheetId)}/values/${encodePathPart(READ_RANGE)}`)
  url.searchParams.set('valueRenderOption', 'FORMATTED_VALUE')
  url.searchParams.set('majorDimension', 'ROWS')
  return url
}

/** One values.update address: USER_ENTERED, so the sheet parses the written text as a live formula. */
export function writeUrl(base, spreadsheetId) {
  const url = new URL(`${base}/${encodeURIComponent(spreadsheetId)}/values/${encodePathPart(WRITE_RANGE)}`)
  url.searchParams.set('valueInputOption', 'USER_ENTERED')
  return url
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

/** True when Sheets is refusing because of a rate or quota limit that is worth waiting out. */
export function isRateLimited(status, reasons = [], errorStatus = '') {
  if (status === 429) return true
  if (status !== 403) return false
  if (errorStatus === 'RESOURCE_EXHAUSTED') return true
  return reasons.some(reason => /^(?:userRateLimitExceeded|rateLimitExceeded|dailyLimitExceeded|quotaExceeded|RATE_LIMIT_EXCEEDED)$/i.test(reason))
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const detailOf = (info, token = '') => {
  if (!info.message) return ''
  let message = info.message.replace(/\s+/g, ' ').trim()
  if (token) message = message.split(token).join('[redacted]')
  message = message.slice(0, 240)
  return message ? `: ${message}` : ''
}

const notFoundError = writing => new Error(`Google Sheets could not find that spreadsheet or endpoint (HTTP 404). Check the \`spreadsheetId\`, \`baseUrl\` and \`token\` settings under Plugins. ${writing ? 'The total was not written.' : 'No rows were loaded.'} Then try again.`)

/** Pull the reason codes and human message out of a Sheets error reply without trusting its shape. */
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
 * One request, retrying a rate limit, a temporary server failure or a dropped connection with
 * Retry-After when Sheets gives one, otherwise bounded exponential backoff with jitter. Permanent
 * refusals (400, 401, a permission 403, 404) are returned at once for the caller to explain.
 */
async function askSheets(url, { method, token, body, writing, fetchImpl, sleep, now, random }) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' }
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const nothing = writing ? 'The total was not written.' : 'No rows were loaded.'
  let retries = 0
  for (;;) {
    let response
    try {
      response = await fetchImpl(url.href, init)
    } catch (cause) {
      if (retries >= MAX_RETRIES) {
        const detail = cause?.cause?.code ?? cause?.message ?? String(cause)
        throw new Error(`Could not reach Google Sheets at ${url.origin}. Check your network connection and the \`baseUrl\` setting (${detail}). ${nothing} Try again.`)
      }
      retries += 1
      const wait = Math.min(MAX_WAIT_MS, RETRY_BASE_MS * 2 ** (retries - 1) + Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * RETRY_BASE_MS))
      await sleep(wait)
      continue
    }
    let reply = ''
    try { reply = await response.text() } catch { /* the status is what matters */ }
    const status = response.status
    const info = errorInfoOf(reply)
    const limited = isRateLimited(status, info.reasons, info.status)
    const temporary = limited || (status >= 500 && status <= 599)
    if (temporary) {
      if (retries >= MAX_RETRIES) {
        throw new Error(limited
          ? `Google Sheets is still limiting requests (HTTP ${status}) after ${MAX_RETRIES} retries. ${nothing} Try again later.`
          : `Google Sheets is still unavailable (HTTP ${status}) after ${MAX_RETRIES} retries. ${nothing} Try again later.`)
      }
      const asked = retryAfterMs(response.headers, now())
      if (asked !== null && asked > MAX_WAIT_MS) {
        throw new Error(`Google Sheets asked us to wait ${Math.ceil(asked / 1000)} seconds (HTTP ${status}). ${nothing} Try again later.`)
      }
      const wait = asked !== null
        ? asked
        : Math.min(MAX_WAIT_MS, RETRY_BASE_MS * 2 ** retries + Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * RETRY_BASE_MS))
      retries += 1
      await sleep(wait)
      continue
    }
    return { status, ok: response.ok, text: reply, info }
  }
}

/** Turn a non-success reply into a readable reason that names the setting to check. Never a partial result. */
function failureFor({ status, info }, token, writing) {
  const detail = detailOf(info, token)
  const nothing = writing ? 'The total was not written.' : 'No rows were loaded.'
  if (status === 401) {
    return new Error(`Google Sheets refused the access token (HTTP 401). The token may be invalid or expired. Save a valid Google OAuth 2.0 access token with the spreadsheets scope in the \`token\` setting under Plugins (select Roster), then try again. ${nothing}`)
  }
  if (status === 403) {
    return new Error(`Google Sheets refused access (HTTP 403${detail}). Check that the access token in the \`token\` setting under Plugins has access to this spreadsheet (for example the spreadsheets scope), that the Google Sheets API is enabled, and that the ID in the \`spreadsheetId\` setting is correct. ${nothing}`)
  }
  if (status === 400) {
    return new Error(`Google Sheets rejected the request (HTTP 400${detail}). Check that the ID in the \`spreadsheetId\` setting is correct, that the spreadsheet has a tab named Roster, and that \`baseUrl\` is right. ${nothing}`)
  }
  return new Error(`Google Sheets answered with HTTP ${status} while ${writing ? 'writing the total' : 'reading the Roster tab'}${detail}. ${nothing} Try again.`)
}

/** Headings are matched without regard to case or surrounding spaces. */
const headingOf = value => textOf(value).toLowerCase().replace(/\s+/g, ' ')

/**
 * Turn a values.get reply into the people to show. Row 1 is the heading row when any of the five
 * headings is recognised; the others are data, in sheet order. Every non-blank data row is a
 * person, however short the API left it. Only a row with no non-whitespace cell at all is skipped.
 * A missing Manager (absent cell, null, empty or whitespace) shows an em dash; the other missing
 * cells show as empty text. Non-blank values are kept exactly as returned, never rounded or parsed.
 */
export function parseRoster(values) {
  const malformed = detail => new Error(`Google Sheets sent an unexpected reply while reading the Roster tab (${detail}). No rows were loaded. Try again.`)
  if (!Array.isArray(values)) throw malformed('expected a list of rows')
  const rawRows = values.map((row, at) => {
    if (!Array.isArray(row)) throw malformed(`row ${at + 1} is not a list`)
    return row.map(value => {
      if (value === null || value === undefined) return ''
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      throw malformed(`row ${at + 1} holds a cell of an unexpected type`)
    })
  })
  if (rawRows.length === 0) return []

  const found = {}
  rawRows[0].forEach((cell, index) => {
    const heading = headingOf(cell)
    const column = TEAM_COLUMNS.find(label => label.toLowerCase() === heading)
    if (column && found[column] === undefined) found[column] = index
  })
  const hasHeadings = Object.keys(found).length > 0
  const indexOf = Object.fromEntries(TEAM_COLUMNS.map(column => [column, found[column] ?? DEFAULT_COLUMN_INDEX[column]]))

  const rows = []
  for (const raw of hasHeadings ? rawRows.slice(1) : rawRows) {
    if (!raw.some(cell => cell.trim() !== '')) continue
    const at = column => raw[indexOf[column]] ?? ''
    const manager = at('Manager')
    rows.push({
      Name: at('Name'),
      Team: at('Team'),
      Hours: at('Hours'),
      Cost: at('Cost'),
      Manager: manager.trim() === '' ? DASH : manager,
    })
  }
  return rows
}

/** Above the rows: "1 person", otherwise "<count> people", including "0 people". */
export function countLabel(count) {
  return count === 1 ? '1 person' : `${count} people`
}

export function summaryFor(rows) {
  return countLabel(Array.isArray(rows) ? rows.length : 0)
}

const retryDeps = deps => ({
  fetchImpl: deps?.fetch ?? globalThis.fetch,
  sleep: deps?.sleep ?? defaultSleep,
  now: deps?.now ?? (() => Date.now()),
  random: deps?.random ?? Math.random,
})

/** Read the whole Roster tab. A working custom base path is remembered for this call only when a 404 falls through to it. */
async function readValues(config, deps) {
  const token = tokenOf(config)
  const spreadsheetId = spreadsheetIdOf(config)
  const bases = apiBases(config)
  const { fetchImpl, sleep, now, random } = retryDeps(deps)
  if (typeof fetchImpl !== 'function') {
    throw new Error('This runtime cannot make web requests, so Google Sheets cannot be read. No rows were loaded.')
  }
  for (const base of bases) {
    const answer = await askSheets(readUrl(base, spreadsheetId), { method: 'GET', token, writing: false, fetchImpl, sleep, now, random })
    if (answer.status === 404) continue
    if (!answer.ok) throw failureFor(answer, token, false)
    let body
    try {
      body = JSON.parse(answer.text)
    } catch {
      throw new Error('Google Sheets sent a reply that could not be read as JSON. No rows were loaded. Try again.')
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Google Sheets sent an unexpected reply while reading the Roster tab (expected a value range). No rows were loaded. Try again.')
    }
    const values = body.values === undefined || body.values === null ? [] : body.values
    if (!Array.isArray(values)) {
      throw new Error('Google Sheets sent an unexpected reply while reading the Roster tab (expected a list of rows). No rows were loaded. Try again.')
    }
    return { base, values }
  }
  throw notFoundError(false)
}

export async function readRoster(config = {}, deps = {}) {
  return parseRoster((await readValues(config, deps)).values)
}

/** Put the live total formula into Roster!I1. Resolves only after Sheets confirms the update with a successful reply. */
export async function writeTotal(config = {}, deps = {}) {
  const token = tokenOf(config)
  const spreadsheetId = spreadsheetIdOf(config)
  const { fetchImpl, sleep, now, random } = retryDeps(deps)
  if (typeof fetchImpl !== 'function') {
    throw new Error('This runtime cannot make web requests, so the total cannot be written. The total was not written.')
  }
  const unreadable = () => new Error('Google Sheets sent a reply that could not be read as JSON after the update request. The total may or may not have reached cell I1; check the spreadsheet before trying again.')
  const { base, values } = await readValues(config, deps)
  const headers = Array.isArray(values[0]) ? values[0].map(headingOf) : []
  if (headers.indexOf('cost') !== 4 || headers.lastIndexOf('cost') !== 4) {
    throw new Error('Write total needs a single Cost heading in column E. The total was not written.')
  }
  const answer = await askSheets(writeUrl(base, spreadsheetId), { method: 'PUT', token, body: { values: [[TOTAL_FORMULA]] }, writing: true, fetchImpl, sleep, now, random })
  if (answer.status === 404) throw notFoundError(true)
  if (!answer.ok) throw failureFor(answer, token, true)
  let body
  try {
    body = JSON.parse(answer.text)
  } catch {
    throw unreadable()
  }
  if (!body || typeof body.updatedRange !== 'string' ||
      !/^(?:Roster|'Roster')!I1(?::I1)?$/i.test(body.updatedRange) || body.updatedCells !== 1 ||
      (body.spreadsheetId !== undefined && body.spreadsheetId !== spreadsheetId)) {
    throw new Error('Google Sheets did not confirm one updated cell at Roster!I1. Check the spreadsheet before trying again.')
  }
  return { updatedRange: body.updatedRange }
}

/**
 * The app's one operation: what the screen's route and the agent's tool both call.
 * With no action it reads the roster. With action "Write total" it writes the formula and returns
 * the confirmation notice only on success. Any other action is refused before calling Sheets.
 */
export async function run(input = {}, config = Config({}), deps = {}) {
  const action = input?.action ?? null
  if (action !== null && action !== '' && !ACTIONS.includes(action)) {
    throw new Error(`"${action}" is not one of the actions this app offers: ${ACTIONS.join(', ')} (or leave the action out to read the roster)`)
  }
  if (action === 'Write total') {
    await writeTotal(config, deps)
    return { summary: 'Total written', notice: 'Total written' }
  }
  const rows = await readRoster(config, deps)
  return { summary: summaryFor(rows), rows }
}

/** The answer the agent reads: the count first, then one line per person with every shown column. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`${row.Name} — Team: ${row.Team} — Hours: ${row.Hours} — Cost: ${row.Cost} — Manager: ${row.Manager}`)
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
    if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Send a JSON object with an optional action.' })
    reply(200, await run(sent.action === undefined ? {} : { action: sent.action }, config, deps))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx, config = Config({})) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'roster_run',
    description: "Show the people on the configured Google Sheet's Roster tab, with each person's name, team, hours, cost exactly as the sheet formats it (for example $800.00) and manager (— when none is set). Omit action to read the roster. Use action \"Write total\" to write the live formula =SUM(E2:E) into cell Roster!I1 so the sheet recalculates the Cost column total; that returns the confirmation Total written only when the update succeeded.",
    parameters: {
      action: { type: 'string', enum: ['Write total'], description: 'Optional. Leave out to list the people on the Roster tab. Give "Write total" to put the live SUM formula over the Cost column into Roster!I1.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. `rows` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          notice: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: agentText(value) }],
    },
    async execute(args) {
      return run({ ...(args ?? {}) }, config)
    },
  })), 'roster.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, config) }), 'roster.route')
  })
}
