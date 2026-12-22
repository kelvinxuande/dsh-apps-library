// Local GitHub-shaped stand-in for trialling Issue Triage without a GitHub credential.
// It lives beside the bundle, never inside it, and is addressed only through the trial's
// baseUrl setting. Requests are logged under $TMPDIR; the process id is kept there too.
import { createServer } from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TEMP = process.env.TMPDIR || tmpdir()
const LOG = process.env.ISSUE_TRIAGE_LOG || join(TEMP, 'issue-triage.stand-in.log')
const PORT_FILE = process.env.ISSUE_TRIAGE_PORT_FILE || join(TEMP, 'issue-triage.stand-in.port')
const TEST_TOKEN = 'triage-stand-in-token-7f3a'
const PREFIX = '/api/v3'
const PATH = `${PREFIX}/repos/acme/widgets/issues`

const AREAS = [
  'widget syncing', 'the settings panel', 'offline caching', 'label filters', 'keyboard navigation',
  'the export pipeline', 'dark theme contrast', 'webhook retries', 'the onboarding flow',
  'search ranking', 'file uploads', 'the CLI installer', 'notification digests', 'pagination',
  'the release checklist',
]
const OPEN_VERBS = ['Crash in', 'Add support for', 'Improve error messages in', 'Fix regression in', 'Document workaround for', 'Speed up']
const PR_VERBS = ['Refactor', 'Harden tests for', 'Simplify', 'Update dependencies for']
const BASE_TIME = Date.UTC(2026, 0, 1)

// 120 raw items, newest first. Every eighth is a pull request: 15 PRs and 105 open issues remain.
// bug: 41 open issues; enhancement: 35; good first issue: 9; docs: exactly one (#53).
// Newest open issue is #119; oldest is #1. Page 1 holds 100 raw items (87 open issues) and
// page 2 holds 20 raw items (18 open issues).
function fixture() {
  const items = []
  for (let n = 120; n >= 1; n--) {
    const isPr = n % 8 === 0
    const names = []
    if (isPr) {
      if (n % 24 === 0) names.push('bug')
      if (n % 40 === 0) names.push('docs')
      if (!names.length) names.push('dependencies')
    } else {
      if (n % 4 === 1 || n % 7 === 0) names.push('bug')
      if (n % 3 === 0) names.push('enhancement')
      if (n % 11 === 0) names.push('good first issue')
      if (n === 53) names.push('docs')
    }
    const area = AREAS[(n - 1) % AREAS.length]
    const verbs = isPr ? PR_VERBS : OPEN_VERBS
    const item = {
      url: `http://127.0.0.1${PREFIX}/repos/acme/widgets/issues/${n}`,
      repository_url: `http://127.0.0.1${PREFIX}/repos/acme/widgets`,
      number: n,
      title: `${verbs[n % verbs.length]} ${area} ${isPr ? `(PR #${n})` : `(case ${n})`}`,
      state: 'open',
      labels: names.map(name => ({ name, color: 'ededed', description: null })),
      created_at: new Date(BASE_TIME + n * 3_600_000).toISOString(),
      html_url: isPr ? `https://github.com/acme/widgets/pull/${n}` : `https://github.com/acme/widgets/issues/${n}`,
      user: { login: 'acme-robot' },
    }
    if (isPr) item.pull_request = { url: `http://127.0.0.1${PREFIX}/repos/acme/widgets/pulls/${n}`, html_url: item.html_url, merged_at: null }
    items.push(item)
  }
  return items
}

const ITEMS = fixture()
let throttledPageTwo = false

writeFileSync(LOG, '')

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify(body))
}

const server = createServer((req, res) => {
  let body = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    // Every request is written down before any check, so refused calls are visible too.
    appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), method: req.method, url: req.url, body })}\n`)

    if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      return send(res, 401, { message: 'Bad credentials' })
    }
    if (req.method !== 'GET') return send(res, 405, { message: 'Method Not Allowed' })
    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch { return send(res, 400, { message: 'Bad Request' }) }
    if (url.pathname !== PATH) return send(res, 404, { message: 'Not Found' })
    if (url.searchParams.get('state') !== 'open') return send(res, 422, { message: 'Validation Failed', errors: [{ resource: 'Issue', field: 'state', code: 'invalid' }] })

    const askedPerPage = Number.parseInt(url.searchParams.get('per_page') ?? '30', 10)
    const perPage = Number.isFinite(askedPerPage) ? Math.min(100, Math.max(1, askedPerPage)) : 30
    const askedPage = Number.parseInt(url.searchParams.get('page') ?? '1', 10)
    const page = Number.isFinite(askedPage) && askedPage > 0 ? askedPage : 1

    // The first page-two call is refused with a short, named wait. The retry succeeds.
    if (page === 2 && !throttledPageTwo) {
      throttledPageTwo = true
      return send(res, 429, { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }, { 'retry-after': '1' })
    }

    const start = (page - 1) * perPage
    const slice = ITEMS.slice(start, start + perPage)
    const headers = {
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4999',
      'x-ratelimit-used': '1',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
      'x-ratelimit-resource': 'core',
    }
    if (start + perPage < ITEMS.length) {
      headers.link = `<http://${req.headers.host}${url.pathname}?state=open&per_page=${perPage}&page=${page + 1}>; rel="next"`
    }
    send(res, 200, slice, headers)
  })
})

server.on('error', error => {
  console.error(`stand-in failed: ${error.message}`)
  process.exit(1)
})

server.listen(Number(process.env.ISSUE_TRIAGE_PORT || 0), '127.0.0.1', () => {
  writeFileSync(PORT_FILE, String(server.address().port))
  console.log(`Issue Triage stand-in listening on http://127.0.0.1:${server.address().port}${PREFIX}`)
})
