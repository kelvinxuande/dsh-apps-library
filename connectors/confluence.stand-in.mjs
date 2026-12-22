#!/usr/bin/env node
// Local Confluence-compatible stand-in for trials of the confluence connector and release-notes app.
// It is NOT part of either bundle. Configure it only through environment variables when starting:
//   STANDIN_PORT, STANDIN_EMAIL, STANDIN_TOKEN, STANDIN_LOG.
// For a plugin-manager evaluator run only (never used by the bundles):
//   STANDIN_EVALUATOR=1 and optionally STANDIN_EVALUATOR_SCHEDULE=<twelve|one|refuse,...>.
// It answers the documented REST API v2 paths under /wiki/api/v2 with HTTP Basic authentication,
// relative cursor pagination, storage-format body reads and create-page writes, and appends every
// request it receives to the request log. It never prints or logs the credential.
import http from 'node:http'
import { appendFileSync } from 'node:fs'

const PORT = Number(process.env.STANDIN_PORT || 43127)
const HOST = '127.0.0.1'
const EMAIL = process.env.STANDIN_EMAIL || 'release.bot@example.com'
const TOKEN = process.env.STANDIN_TOKEN || 'test-confluence-token-1234'
const LOG = process.env.STANDIN_LOG || ''
const EXPECTED_AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`, 'utf8').toString('base64')
const DRAFT_BODY = '<p>Drafted by Release Notes</p>'
const CHUNK = 5
const origin = `http://${HOST}:${PORT}`
const site = `${origin}/wiki`

let nextId = 60001
const spaces = new Map([
  ['4242', { key: 'ENG', name: 'Engineering', pages: [] }],
  ['4343', { key: 'SOLO', name: 'Solo', pages: [] }],
])

function addSeed(spaceId, number, title, body = `<p>${title} is a visible page in this space.</p>`) {
  spaces.get(spaceId).pages.push({ id: String(number), title, status: 'current', spaceId, body })
}

const seedTitles = [
  'Release notes handbook',
  'Release checklist',
  'How we ship on Fridays',
  'Customer fixes this month',
  'Platform deprecations',
  'Mobile release train',
  'Design system changelog',
  'Security patch notes',
  'Billing service updates',
  'Search relevance improvements',
  'Accessibility roundup',
  'Archive of older releases',
]
const SOLO_BODY = '<p>Only page in this space. Marker solo-page-4821.</p>'

function resetSeeds() {
  nextId = 60001
  spaces.get('4242').pages = []
  spaces.get('4343').pages = []
  seedTitles.forEach((title, index) => {
    const id = 10101 + index
    addSeed('4242', id, title, index === 0
      ? '<h1>Release notes handbook</h1><p>Marker alpha-omega-7391. Follow the <strong>release checklist</strong> before shipping &amp; announce the page.</p>'
      : `<p><strong>${title}</strong> — notes for the release team, with &amp; without markup.</p>`)
  })
  addSeed('4343', 20001, 'Launch checklist', SOLO_BODY)
}
resetSeeds()

// The evaluator opens every journey under one shared settings object, while the plan's journeys
// expect different spaces and credentials: twelve visible pages, one visible page, and a refusal
// for a wrong credential. In this trial-only mode the stand-in assigns a fixture to each fresh app
// opening (the first list request without a cursor), keeps it for that opening's cursor pages and
// the list refresh after a publish, and resets the seed data for each opening. The app and the
// connector never see this mode or its schedule; ordinary stand-in use is not scheduled at all.
const EVALUATOR = process.env.STANDIN_EVALUATOR === '1'
const EVALUATOR_FIXTURES = ['twelve', 'one', 'refuse']
// Default order of the evaluator's fresh openings: E3 (one page), E1 (twelve pages), E2 (twelve,
// then publish), E5 (401 refusal), the held-out E1+E2 journey (twelve, then publish), and fresh
// twelve-page spaces for any later opening or host probe. The real service is never scheduled.
const EVALUATOR_SCHEDULE = String(process.env.STANDIN_EVALUATOR_SCHEDULE || 'one,twelve,twelve,refuse,twelve,twelve,twelve,twelve,twelve,twelve,twelve').split(',').map(value => value.trim()).filter(Boolean)
if (EVALUATOR && (!EVALUATOR_SCHEDULE.length || EVALUATOR_SCHEDULE.some(name => !EVALUATOR_FIXTURES.includes(name)))) {
  console.error('STANDIN_EVALUATOR_SCHEDULE must list twelve, one or refuse, separated by commas.')
  process.exit(2)
}
let evaluatorOpening = 0
let evaluatorFixture = 'normal'
let evaluatorListing = false
let evaluatorRefreshPending = false

function applyFixture(slot) {
  resetSeeds()
  if (slot === 'one') {
    // The same configured space now has exactly one visible page.
    spaces.get('4242').pages = []
    addSeed('4242', 20001, 'Launch checklist', SOLO_BODY)
    spaces.get('4343').pages = []
  }
}

function log(entry) {
  if (!LOG) return
  try { appendFileSync(LOG, JSON.stringify(entry) + '\n') } catch { /* logging must not break the stand-in */ }
}

function send(res, status, payload, extraHeaders = {}) {
  const raw = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(raw), ...extraHeaders })
  res.end(raw)
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html) })
  res.end(html)
}

function slug(title) {
  return title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'Page'
}

function pageLink(page) {
  const spaceKey = spaces.get(page.spaceId)?.key || 'ENG'
  return `/spaces/${spaceKey}/pages/${page.id}/${encodeURIComponent(slug(page.title))}`
}

function pageJson(page, { withBody = false } = {}) {
  const out = {
    id: page.id, status: page.status, title: page.title, spaceId: page.spaceId,
    _links: { base: site, webui: pageLink(page), editui: `/pages/editpage.action?pageId=${page.id}`, tinyui: `/x/${page.id}` },
  }
  if (withBody) out.body = { storage: { representation: 'storage', value: page.body } }
  return out
}

function authorized(req) {
  return req.headers.authorization === EXPECTED_AUTH
}

async function readBody(req) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 2_000_000) throw new Error('too large')
  }
  return raw
}

function cursorFor(offset) {
  return Buffer.from(`offset:${offset}`, 'utf8').toString('base64url')
}
function offsetFor(cursor, total) {
  try {
    const text = Buffer.from(String(cursor), 'base64url').toString('utf8')
    const match = /^offset:(\d+)$/.exec(text)
    if (!match) return undefined
    const offset = Number(match[1])
    return Number.isSafeInteger(offset) && offset >= 0 && offset <= total ? offset : undefined
  } catch { return undefined }
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET'
  const url = new URL(req.url || '/', origin)
  let raw = ''
  let parsed
  if (method !== 'GET' && method !== 'HEAD') {
    try { raw = await readBody(req) } catch { res.destroy(); return }
    try { parsed = raw ? JSON.parse(raw) : undefined } catch { parsed = undefined }
  }
  const ok = authorized(req)
  const apiPath = url.pathname.startsWith('/wiki/api/v2/') ? url.pathname.slice('/wiki/api/v2'.length) : ''
  if (EVALUATOR && method === 'GET' && /^\/spaces\/[^/]+\/pages$/.test(apiPath) && !url.searchParams.has('cursor')) {
    if (!evaluatorListing && !evaluatorRefreshPending) {
      const slot = EVALUATOR_SCHEDULE[Math.min(evaluatorOpening, EVALUATOR_SCHEDULE.length - 1)]
      evaluatorOpening += 1
      evaluatorFixture = slot
      applyFixture(slot)
    }
    evaluatorRefreshPending = false
    if (evaluatorFixture !== 'refuse') evaluatorListing = true
  }
  log({ method, url: req.url, ...(parsed !== undefined ? { body: parsed } : raw ? { body: raw.slice(0, 500) } : {}), authorized: ok, ...(EVALUATOR ? { fixture: evaluatorFixture, opening: evaluatorOpening } : {}) })

  // The human-facing page a row link opens. It exists so the links can be followed in a trial.
  const web = /^\/wiki\/spaces\/([^/]+)\/pages\/(\d+)(?:\/[^/]*)?$/.exec(url.pathname)
  if (method === 'GET' && web) {
    for (const space of spaces.values()) {
      const page = space.pages.find(p => p.id === web[2])
      if (page) {
        const s = spaces.get(page.spaceId)
        return sendHtml(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(page.title)} – ${escapeHtml(s.name)} – Confluence</title></head><body><main><p>${escapeHtml(s.name)} / ${escapeHtml(s.key)}</p><h1>${escapeHtml(page.title)}</h1><article>${page.body}</article></main></body></html>`)
      }
    }
    return sendHtml(res, 404, '<!doctype html><title>Page not found</title><h1>Page not found</h1>')
  }

  if (!url.pathname.startsWith('/wiki/api/v2/')) return send(res, 404, { statusCode: 404, message: 'Not found' })
  if (!ok) return send(res, 401, { statusCode: 401, message: 'Unauthorized; check the account email and API token' }, { 'www-authenticate': 'Basic realm="Confluence"' })
  if (EVALUATOR && evaluatorFixture === 'refuse') return send(res, 401, { statusCode: 401, message: 'Unauthorized; check the account email and API token' }, { 'www-authenticate': 'Basic realm="Confluence"' })

  const api = url.pathname.slice('/wiki/api/v2'.length)

  // GET /wiki/api/v2/spaces/{id}/pages
  let match = /^\/spaces\/([^/]+)\/pages$/.exec(api)
  if (method === 'GET' && match) {
    const id = decodeURIComponent(match[1])
    const space = spaces.get(id)
    if (!space) return send(res, 404, { statusCode: 404, message: `Space ${id} was not found` })
    const all = space.pages
    let offset = 0
    const cursor = url.searchParams.get('cursor')
    if (cursor !== null) {
      offset = offsetFor(cursor, all.length)
      if (offset === undefined) return send(res, 400, { statusCode: 400, message: 'Invalid cursor' })
    }
    const requested = Number(url.searchParams.get('limit') || 25)
    const size = Math.min(CHUNK, Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : CHUNK)
    const end = Math.min(offset + size, all.length)
    const nextOffset = end < all.length ? cursorFor(end) : undefined
    if (EVALUATOR && evaluatorFixture !== 'refuse' && nextOffset === undefined) evaluatorListing = false
    return send(res, 200, {
      results: all.slice(offset, end).map(page => pageJson(page)),
      _links: { base: site, ...(nextOffset ? { next: `/wiki/api/v2/spaces/${encodeURIComponent(id)}/pages?cursor=${nextOffset}` } : {}) },
    })
  }

  // POST /wiki/api/v2/pages
  if (method === 'POST' && api === '/pages') {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return send(res, 400, { statusCode: 400, message: 'Request body must be JSON' })
    if (typeof parsed.spaceId !== 'string' || !/^\d+$/.test(parsed.spaceId) || !spaces.has(parsed.spaceId)) return send(res, 400, { statusCode: 400, message: 'spaceId must be the numeric id of an existing space' })
    if (typeof parsed.title !== 'string' || !parsed.title.trim()) return send(res, 400, { statusCode: 400, message: 'title is required for a published page' })
    if (parsed.status !== undefined && parsed.status !== 'current' && parsed.status !== 'draft') return send(res, 400, { statusCode: 400, message: 'status must be current or draft' })
    if (parsed.status === 'draft' && parsed.title === undefined) return send(res, 400, { statusCode: 400, message: 'title is required' })
    const body = parsed.body
    if (!body || typeof body !== 'object' || body.representation !== 'storage' || typeof body.value !== 'string' || !body.value.trim()) {
      return send(res, 400, { statusCode: 400, message: 'body must name representation storage and carry an XHTML value' })
    }
    if (body.value !== DRAFT_BODY) return send(res, 400, { statusCode: 400, message: `body.value must be ${DRAFT_BODY}` })
    const page = { id: String(nextId++), title: parsed.title.trim(), status: parsed.status === 'draft' ? 'draft' : 'current', spaceId: parsed.spaceId, body: body.value }
    spaces.get(parsed.spaceId).pages.push(page)
    if (EVALUATOR) evaluatorRefreshPending = true
    return send(res, 200, pageJson(page, { withBody: true }))
  }

  // GET /wiki/api/v2/pages/{id}?body-format=storage
  match = /^\/pages\/([^/]+)$/.exec(api)
  if (method === 'GET' && match) {
    const id = decodeURIComponent(match[1])
    let page
    for (const space of spaces.values()) page = page || space.pages.find(p => p.id === id)
    if (!page) return send(res, 404, { statusCode: 404, message: `Page ${id} was not found` })
    const format = url.searchParams.get('body-format')
    if (format === null) return send(res, 200, pageJson(page, { withBody: false }))
    if (format === 'storage') return send(res, 200, pageJson(page, { withBody: true }))
    // Only storage is answered; a named unsupported format is a validation error.
    return send(res, 400, { statusCode: 400, message: `body-format ${format} is not supported by this test server` })
  }

  return send(res, 404, { statusCode: 404, message: 'Not found' })
})

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

server.on('error', error => { console.error(`stand-in failed: ${error.message}`); process.exit(1) })
server.listen(PORT, HOST, () => { console.log(`confluence stand-in listening at ${origin}/wiki`) })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
