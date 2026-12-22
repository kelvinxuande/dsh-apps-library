// Local Google Sheets stand-in for trialling Roster without a real Google credential.
// This file lives beside the bundle, never inside it. Start it with:
//   STANDIN_KEY=<test credential> STANDIN_LOG="$TMPDIR/roster.stand-in.log" PORT=<port> node roster.stand-in.mjs
// It accepts only STANDIN_KEY as Authorization: Bearer <key>, logs every request (method, address,
// query, whether the credential was accepted, and the parsed body) to STANDIN_LOG, and serves the
// two Sheets API v4 values calls Roster makes for the fixture spreadsheets below. It never logs
// the credential itself. PORT=0 asks the system for a free port; the startup line names it.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const host = '127.0.0.1'
const port = Number(process.env.PORT ?? 0)
const expectedKey = process.env.STANDIN_KEY || ''
const logFile = process.env.STANDIN_LOG || path.join(os.tmpdir(), 'roster.stand-in.log')
if (!expectedKey) {
  console.error('STANDIN_KEY must name the one test credential this stand-in accepts.')
  process.exit(2)
}

// Column A..G of the Roster tab: Name, Team, Hours, Rate, Cost, Notes, Manager.
const HEADINGS = ['Name', 'Team', 'Hours', 'Rate', 'Cost', 'Notes', 'Manager']

// These values imitate Sheets' FORMATTED_VALUE reply. Cost and Hours are the display strings,
// never raw numbers. A row whose last cells are blank is stored the way the API returns it:
// shorter than seven entries, with trailing empty cells left out. Interior blanks stay as "".
const fixtures = {
  // A complete roster of several people. The first person's cost is formatted $800.00 and has a
  // manager; every row has all five shown columns populated.
  'roster-full': [
    HEADINGS,
    ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz'],
    ['Jonas Weber', 'Engineering', '37.50', '$64.00', '$2,400.00', 'On-call rota', 'Luis Ortega'],
    ['Priya Nair', 'Operations', '32', '$28.00', '$896.00', 'Supplier review', 'Mei Wong'],
    ['Noor Hassan', 'Engineering', '40', '$55.00', '$2,200.00', 'Release crew', 'Ana Ruiz'],
  ],
  // Short rows: Jonas has no Notes and no Manager, so his row stops after Cost; Tomás has only a
  // Name filled; Priya has an empty Notes cell but a Manager present, so her row reaches column G.
  'roster-short': [
    HEADINGS,
    ['Jonas Weber', 'Engineering', '37.5', '$64.00', '$2,400.00'],
    ['Tomás Silva'],
    ['Priya Nair', 'Operations', '32', '$28.00', '$896.00', '', 'Mei Wong'],
  ],
  // A Roster tab with exactly one person under the headings.
  'roster-single': [
    HEADINGS,
    ['Maya Chen', 'Design', '40', '$20.00', '$800.00', 'Brand refresh', 'Ana Ruiz'],
  ],
  // Headings only: Sheets omits `values` entirely when there is no data beneath the range.
  'roster-empty': [HEADINGS],
}

// The one cell this stand-in lets the app write, kept as Sheets would hold it. USER_ENTERED parses
// the text as a formula and keeps it live; RAW stores the same characters as plain text.
const writes = []

function logRequest(req, address, url, authorized, body) {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    method: req.method,
    url: address,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    authorized,
    body: body ?? null,
  })
  fs.appendFileSync(logFile, line + '\n')
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

const googleError = (code, message, status, reason) => ({
  error: { code, message, status, errors: [{ message, domain: 'global', reason }] },
})

/** Split the encoded path into decoded segments, keeping the range readable (Roster!A1:G). */
function segmentsOf(pathname) {
  return pathname.split('/').filter(Boolean).map(part => {
    try { return decodeURIComponent(part) } catch { return part }
  })
}

const server = http.createServer((req, res) => {
  const address = req.url || '/'
  const url = new URL(address, `http://${host}:${server.address().port}`)
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let body = null
    if (raw) {
      try { body = JSON.parse(raw) } catch { body = raw }
    }
    const authorized = req.headers.authorization === `Bearer ${expectedKey}`
    logRequest(req, address, url, authorized, body)

    if (!authorized) {
      return sendJson(res, 401, googleError(401, 'Request had invalid authentication credentials. Expected OAuth 2.0 access token.', 'UNAUTHENTICATED', 'authError'))
    }

    // /v4/spreadsheets/{spreadsheetId}/values/{range}
    const parts = segmentsOf(url.pathname)
    if (parts[0] !== 'v4' || parts[1] !== 'spreadsheets' || parts[3] !== 'values' || parts.length !== 5) {
      return sendJson(res, 404, googleError(404, 'Requested entity was not found.', 'NOT_FOUND', 'notFound'))
    }
    const spreadsheetId = parts[2]
    const range = parts[4]
    const values = fixtures[spreadsheetId]
    if (!values) {
      return sendJson(res, 404, googleError(404, 'Requested entity was not found.', 'NOT_FOUND', 'notFound'))
    }
    if (!range.startsWith('Roster!')) {
      return sendJson(res, 400, googleError(400, `Unable to parse range: ${range}`, 'INVALID_ARGUMENT', 'badRequest'))
    }

    if (req.method === 'GET') {
      if (range !== 'Roster!A1:G') {
        return sendJson(res, 400, googleError(400, `Unable to parse range: ${range}`, 'INVALID_ARGUMENT', 'badRequest'))
      }
      const render = url.searchParams.get('valueRenderOption') ?? 'FORMATTED_VALUE'
      if (render !== 'FORMATTED_VALUE') {
        return sendJson(res, 400, googleError(400, 'This stand-in only serves formatted display values.', 'INVALID_ARGUMENT', 'badRequest'))
      }
      const dimension = url.searchParams.get('majorDimension') ?? 'ROWS'
      if (dimension !== 'ROWS') {
        return sendJson(res, 400, googleError(400, 'This stand-in only serves rows.', 'INVALID_ARGUMENT', 'badRequest'))
      }
      // Heading-only and other non-empty tabs send `values`; an entirely empty range would omit it.
      return sendJson(res, 200, values.length ? { range: `'Roster'!A1:G`, majorDimension: 'ROWS', values } : { range: `'Roster'!A1:G`, majorDimension: 'ROWS' })
    }

    if (req.method === 'PUT') {
      if (range !== 'Roster!I1') {
        return sendJson(res, 400, googleError(400, `Unable to parse range: ${range}`, 'INVALID_ARGUMENT', 'badRequest'))
      }
      const input = url.searchParams.get('valueInputOption')
      if (input !== 'USER_ENTERED' && input !== 'RAW') {
        return sendJson(res, 400, googleError(400, `Invalid valueInputOption: ${input ?? '(missing)'}`, 'INVALID_ARGUMENT', 'badRequest'))
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.values)) {
        return sendJson(res, 400, googleError(400, 'The request body must be a ValueRange with a values array.', 'INVALID_ARGUMENT', 'badRequest'))
      }
      const cells = body.values.flat()
      writes.push({ spreadsheetId, range, valueInputOption: input, cells })
      // USER_ENTERED interprets a leading = as a formula the sheet keeps evaluating; RAW keeps the
      // characters as literal text. Either way Sheets acknowledges the update with HTTP 200.
      void cells
      return sendJson(res, 200, {
        spreadsheetId,
        updatedRange: `'Roster'!I1`,
        updatedRows: 1,
        updatedColumns: 1,
        updatedCells: cells.length,
        updatedData: { range: `'Roster'!I1`, majorDimension: 'ROWS', values: body.values },
      })
    }

    res.setHeader('allow', 'GET, PUT')
    return sendJson(res, 405, googleError(405, 'Method Not Allowed', 'FAILED_PRECONDITION', 'methodNotAllowed'))
  })
})

server.listen(port, host, () => {
  const address = `http://${host}:${server.address().port}`
  console.log(`Roster stand-in listening at ${address}/v4/spreadsheets (log: ${logFile})`)
})
