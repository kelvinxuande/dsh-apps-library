// Local Google Drive stand-in for trialling Drive Sweeper without a real Google credential.
// This file lives beside the bundle, never inside it. Start it with:
//   STANDIN_KEY=<test credential> STANDIN_LOG="$TMPDIR/drive-sweeper.stand-in.log" PORT=<port> node drive-sweeper.stand-in.mjs
// It accepts only STANDIN_KEY as Authorization: Bearer <key>, logs every request to STANDIN_LOG,
// and serves a Drive-shaped files.list over GET /drive/v3/files with exactly two raw pages.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const host = '127.0.0.1'
const port = Number(process.env.PORT || 0)
const expectedKey = process.env.STANDIN_KEY || ''
const logFile = process.env.STANDIN_LOG || path.join(os.tmpdir(), 'drive-sweeper.stand-in.log')
if (!expectedKey) {
  console.error('STANDIN_KEY must name the one test credential this stand-in accepts.')
  process.exit(2)
}

const driveLink = id => `https://drive.google.com/file/d/${id}/view`
const docsLink = (kind, id) => `https://docs.google.com/${kind}/d/${id}/edit`

// Six raw entries on page 1 and eight on page 2. Two of the fourteen are not listable files: one
// subfolder and one trashed item, both deliberately returned despite the app's narrowing query so
// the app's own defensive exclusion is exercised. Twelve visible files remain; exactly three of
// their names contain "report" ignoring case.
const pageOne = [
  { kind: 'drive#file', id: 'drive-report-q4', name: 'Quarterly Report.pdf', mimeType: 'application/pdf', size: '12288', modifiedTime: '2026-12-18T10:30:00.000Z', webViewLink: driveLink('drive-report-q4'), trashed: false },
  { kind: 'drive#file', id: 'drive-roadmap-doc', name: 'Project Roadmap', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-12-16T14:00:00.000Z', webViewLink: docsLink('document', 'drive-roadmap-doc'), trashed: false },
  { kind: 'drive#file', id: 'drive-subfolder-reports', name: 'Reports Archive', mimeType: 'application/vnd.google-apps.folder', modifiedTime: '2026-12-01T08:00:00.000Z', webViewLink: 'https://drive.google.com/drive/folders/drive-subfolder-reports', trashed: false },
  { kind: 'drive#file', id: 'drive-notes-docx', name: 'Meeting Notes.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: '24576', modifiedTime: '2026-12-17T09:15:00.000Z', webViewLink: driveLink('drive-notes-docx'), trashed: false },
  { kind: 'drive#file', id: 'drive-budget-xlsx', name: '2026 Budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: '53248', modifiedTime: '2026-12-15T11:45:00.000Z', webViewLink: driveLink('drive-budget-xlsx'), trashed: false },
  { kind: 'drive#file', id: 'drive-contract-sheet', name: 'Client Contract', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedTime: '2026-12-14T16:20:00.000Z', webViewLink: docsLink('spreadsheets', 'drive-contract-sheet'), trashed: false },
]
const pageTwo = [
  { kind: 'drive#file', id: 'drive-report-appendix', name: 'Annual Report Appendix.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: '51200', modifiedTime: '2026-12-13T12:00:00.000Z', webViewLink: driveLink('drive-report-appendix'), trashed: false },
  { kind: 'drive#file', id: 'drive-photos-zip', name: 'Product Photos.zip', mimeType: 'application/zip', size: '1572864', modifiedTime: '2026-12-12T08:30:00.000Z', webViewLink: driveLink('drive-photos-zip'), trashed: false },
  { kind: 'drive#file', id: 'drive-trashed-draft', name: 'Trashed Report Draft.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: '4096', modifiedTime: '2026-12-11T17:05:00.000Z', webViewLink: driveLink('drive-trashed-draft'), trashed: true },
  { kind: 'drive#file', id: 'drive-mockup-png', name: 'Design Mockup.png', mimeType: 'image/png', size: '409600', modifiedTime: '2026-12-10T10:10:00.000Z', webViewLink: driveLink('drive-mockup-png'), trashed: false },
  { kind: 'drive#file', id: 'drive-offsite-pdf', name: 'Team Offsite Agenda.pdf', mimeType: 'application/pdf', size: '71680', modifiedTime: '2026-12-09T09:00:00.000Z', webViewLink: driveLink('drive-offsite-pdf'), trashed: false },
  { kind: 'drive#file', id: 'drive-metrics-slides', name: 'Sprint Metrics', mimeType: 'application/vnd.google-apps.presentation', modifiedTime: '2026-12-08T15:30:00.000Z', webViewLink: docsLink('presentation', 'drive-metrics-slides'), trashed: false },
  { kind: 'drive#file', id: 'drive-logo-svg', name: 'Logo.svg', mimeType: 'image/svg+xml', size: '4096', modifiedTime: '2026-12-07T13:40:00.000Z', webViewLink: driveLink('drive-logo-svg'), trashed: false },
  { kind: 'drive#file', id: 'drive-report-archive', name: 'report-archive.txt', mimeType: 'text/plain', size: '1536', modifiedTime: '2026-12-06T07:25:00.000Z', webViewLink: driveLink('drive-report-archive'), trashed: false },
]

function logRequest(req, address, authorized) {
  const line = JSON.stringify({ at: new Date().toISOString(), method: req.method, url: address, body: null, authorized })
  fs.appendFileSync(logFile, line + '\n')
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(body))
}

const server = http.createServer((req, res) => {
  const address = req.url || '/'
  const authorized = req.headers.authorization === `Bearer ${expectedKey}`
  // Drain any request body so it is logged too (a GET has none).
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    if (chunks.length) {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), method: req.method, url: address, body: parsed, authorized }) + '\n')
      } catch { /* all useful requests are bodyless GETs */ }
    } else {
      logRequest(req, address, authorized)
    }
    if (!authorized) {
      return sendJson(res, 401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError', domain: 'global', message: 'Invalid Credentials' }] } })
    }
    const url = new URL(address, `http://${host}:${port}`)
    if (url.pathname !== '/drive/v3/files') {
      return sendJson(res, 404, { error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound', domain: 'global', message: 'Not Found' }] } })
    }
    if (req.method !== 'GET') {
      return sendJson(res, 405, { error: { code: 405, message: 'Method Not Allowed' } })
    }
    if (!url.searchParams.get('q') || !url.searchParams.get('fields')) {
      return sendJson(res, 400, { error: { code: 400, message: 'Missing q or fields parameter', errors: [{ reason: 'invalid' }] } })
    }
    const token = url.searchParams.get('pageToken')
    if (!token) {
      return sendJson(res, 200, { kind: 'drive#fileList', incompleteSearch: false, nextPageToken: 'drive-sweeper-page-2', files: pageOne })
    }
    if (token === 'drive-sweeper-page-2') {
      return sendJson(res, 200, { kind: 'drive#fileList', incompleteSearch: false, files: pageTwo })
    }
    return sendJson(res, 400, { error: { code: 400, message: 'Invalid page token', errors: [{ reason: 'invalid' }] } })
  })
})

server.listen(port, host, () => {
  console.log(`Drive Sweeper stand-in listening at http://${host}:${server.address().port}/drive/v3 (log: ${logFile})`)
})
