import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import * as plugin from '../index.js'

// ---------------------------------------------------------------- GitHub-shaped fixture

const AREAS = [
  'widget syncing', 'the settings panel', 'offline caching', 'label filters', 'keyboard navigation',
  'the export pipeline', 'dark theme contrast', 'webhook retries', 'the onboarding flow',
  'search ranking', 'file uploads', 'the CLI installer', 'notification digests', 'pagination',
  'the release checklist',
]
const OPEN_VERBS = ['Crash in', 'Add support for', 'Improve error messages in', 'Fix regression in', 'Document workaround for', 'Speed up']
const PR_VERBS = ['Refactor', 'Harden tests for', 'Simplify', 'Update dependencies for']
const BASE_TIME = Date.UTC(2026, 0, 1)

/** 120 raw items newest first: every eighth is a PR, leaving 105 open issues (#119 newest, #1 oldest). */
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
      url: `https://api.github.com/repos/acme/widgets/issues/${n}`,
      repository_url: 'https://api.github.com/repos/acme/widgets',
      number: n,
      title: `${verbs[n % verbs.length]} ${area} ${isPr ? `(PR #${n})` : `(case ${n})`}`,
      state: 'open',
      labels: names.map(name => ({ name, color: 'ededed', description: null })),
      created_at: new Date(BASE_TIME + n * 3_600_000).toISOString(),
      html_url: isPr ? `https://github.com/acme/widgets/pull/${n}` : `https://github.com/acme/widgets/issues/${n}`,
      user: { login: 'acme-robot' },
    }
    if (isPr) item.pull_request = { url: `https://api.github.com/repos/acme/widgets/pulls/${n}`, html_url: item.html_url, merged_at: null }
    items.push(item)
  }
  return items
}

// ---------------------------------------------------------------- settings and URLs

test('settings default to no token and the public GitHub API, and a trial can point them elsewhere', () => {
  const defaults = plugin.Config({})
  assert.equal(defaults.token, '')
  assert.equal(defaults.baseUrl, 'https://api.github.com')
  const chosen = plugin.Config({ token: 'test-token', baseUrl: 'http://127.0.0.1:4321/api/v3' })
  assert.equal(chosen.token, 'test-token')
  assert.equal(chosen.baseUrl, 'http://127.0.0.1:4321/api/v3')
})

test('the issues URL keeps a path prefix and a trailing slash does not double up', () => {
  assert.equal(
    plugin.issuesEndpoint({ baseUrl: 'http://127.0.0.1:4321/api/v3/' }).href,
    'http://127.0.0.1:4321/api/v3/repos/acme/widgets/issues?state=open&per_page=100&page=1&sort=created&direction=desc',
  )
  assert.equal(plugin.issuesEndpoint({}).href, 'https://api.github.com/repos/acme/widgets/issues?state=open&per_page=100&page=1&sort=created&direction=desc')
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'not a url' }), /baseUrl.*not a valid/)
  assert.throws(() => plugin.issuesEndpoint({ baseUrl: 'ftp://example.test' }), /http or https/)
})

test('a missing token is refused in words without calling GitHub', async () => {
  let calls = 0
  await assert.rejects(
    () => plugin.readOpenIssues({ token: '', baseUrl: 'http://127.0.0.1:9' }, { fetch: async () => { calls += 1 } }),
    /No GitHub token is set.*`token` setting under Plugins/,
  )
  assert.equal(calls, 0)
})

// ---------------------------------------------------------------- API shapes and narrowing

test('pull requests are recognised by a non-null pull_request key, even an empty object', () => {
  assert.equal(plugin.isPullRequest({ number: 8, pull_request: { url: 'x' } }), true)
  assert.equal(plugin.isPullRequest({ number: 8, pull_request: {} }), true)
  assert.equal(plugin.isPullRequest({ number: 8, pull_request: null }), false)
  assert.equal(plugin.isPullRequest({ number: 8 }), false)
})

test('an issue becomes one row with Number, Title, Labels and Link; pull requests become nothing', () => {
  const raw = fixture()
  assert.equal(raw.length, 120)
  const issues = raw.map(plugin.issueFrom).filter(Boolean)
  assert.equal(issues.length, 105)
  assert.equal(issues.some(issue => issue.number % 8 === 0), false)
  const row53 = plugin.toRow(issues.find(issue => issue.number === 53))
  assert.deepEqual(row53, {
    Number: 53,
    Title: raw.find(item => item.number === 53).title,
    Labels: 'bug, docs',
    Link: 'https://github.com/acme/widgets/issues/53',
  })
  assert.equal(plugin.toRow(issues.find(issue => issue.number === 2)).Labels, 'None')
  assert.throws(() => plugin.issueFrom({ number: 1, title: 'x', html_url: 'https://github.com/a/b/issues/1', created_at: 'nope', labels: [] }), /unexpected shape/)
  assert.throws(() => plugin.issueFrom({ number: 1, title: 'x', html_url: 'javascript:alert(1)', created_at: '2026-01-01T00:00:00Z', labels: [] }), /unexpected shape/)
})

test('narrowing is by exact label name, ignoring case and surrounding spaces', () => {
  const issues = fixture().map(plugin.issueFrom).filter(Boolean)
  assert.equal(plugin.matching(issues, '').length, 105)
  assert.equal(plugin.matching(issues, '   ').length, 105)
  assert.deepEqual(plugin.matching(issues, ' BUG ').sort(plugin.newestFirst).map(issue => issue.number)[0], 119)
  assert.equal(plugin.matching(issues, 'BUG').length, 41)
  assert.equal(plugin.matching(issues, 'good first issue').length, 9)
  assert.equal(plugin.matching(issues, 'enhancement').length, 35)
  assert.deepEqual(plugin.matching(issues, 'docs').map(issue => issue.number), [53])
  assert.equal(plugin.matching(issues, 'enhance').length, 0, 'a partial name is not the label')
  assert.equal(plugin.matching(issues, 'dependencies').length, 0, 'labels carried only by PRs do not count')
})

test('newest first by creation time, then by issue number, and the count is singular only for one', () => {
  const ordered = fixture().map(plugin.issueFrom).filter(Boolean).sort(plugin.newestFirst)
  assert.equal(ordered[0].number, 119)
  assert.equal(ordered.at(-1).number, 1)
  assert.deepEqual([1, 2, 3, 4, 5].map(plugin.summaryFor), ['1 open issue', '2 open issues', '3 open issues', '4 open issues', '5 open issues'])
  assert.deepEqual(
    [{ number: 7, createdAt: 100 }, { number: 9, createdAt: 100 }, { number: 2, createdAt: 50 }].sort(plugin.newestFirst).map(issue => issue.number),
    [9, 7, 2],
  )
})

// ---------------------------------------------------------------- pagination and rate-limit headers

test('the next link is read from GitHub-style Link headers', () => {
  assert.equal(
    plugin.nextLink('<https://api.github.com/repositories/1/issues?state=open&page=2>; rel="next", <https://api.github.com/repositories/1/issues?state=open&page=5>; rel="last"'),
    'https://api.github.com/repositories/1/issues?state=open&page=2',
  )
  assert.equal(plugin.nextLink('<https://api.github.com/repositories/1/issues?page=1>; rel="prev"'), null)
  assert.equal(plugin.nextLink('</api/v3/repos/acme/widgets/issues?page=2>; rel=next'), '/api/v3/repos/acme/widgets/issues?page=2')
  assert.equal(plugin.nextLink(null), null)
})

test('GitHub wait hints are read from Retry-After or x-ratelimit-reset', () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': '2' }), now), 2000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'retry-after': new Date(now + 45_000).toUTCString() }), now), 45_000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 20) }), now), 20_000)
  assert.equal(plugin.retryDelayMs(new Headers({ 'x-ratelimit-remaining': '4', 'x-ratelimit-reset': String(now / 1000 + 20) }), now), null)
  assert.equal(plugin.retryDelayMs(new Headers({}), now), null)
})

test('a named wait of a minute or less is waited out and the same call is sent again', async () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0)
  let calls = 0
  const waits = []
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 20) } })
    return new Response(JSON.stringify([{ number: 1, title: 'First', html_url: 'https://github.com/acme/widgets/issues/1', created_at: '2026-01-01T00:00:00Z', labels: [] }]), { status: 200 })
  }
  const issues = await plugin.readOpenIssues({ token: 't', baseUrl: 'http://127.0.0.1:9' }, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) }, now: () => now })
  assert.equal(issues.length, 1)
  assert.equal(calls, 2)
  assert.deepEqual(waits, [20_000])
})

test('after three retries the read stops with an error, never an empty or partial list', async () => {
  let calls = 0
  const waits = []
  const fetchImpl = async () => {
    calls += 1
    return new Response('{}', { status: 429, headers: { 'retry-after': '0' } })
  }
  await assert.rejects(
    () => plugin.readOpenIssues({ token: 't', baseUrl: 'http://127.0.0.1:9' }, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } }),
    /still limiting requests after 3 retries/i,
  )
  assert.equal(calls, 4)
  assert.deepEqual(waits, [0, 0, 0])
})

test('a wait longer than a minute is reported rather than waited out', async () => {
  let calls = 0
  const waits = []
  const fetchImpl = async () => {
    calls += 1
    return new Response('{}', { status: 429, headers: { 'retry-after': '120' } })
  }
  await assert.rejects(
    () => plugin.readOpenIssues({ token: 't', baseUrl: 'http://127.0.0.1:9' }, { fetch: fetchImpl, sleep: async ms => { waits.push(ms) } }),
    /resets in about 120 seconds/,
  )
  assert.equal(calls, 1)
  assert.deepEqual(waits, [])
})

test('a 403 without a rate-limit wait is reported as refused access, not retried', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response(JSON.stringify({ message: 'Resource not accessible by personal access token' }), { status: 403 })
  }
  await assert.rejects(
    () => plugin.readOpenIssues({ token: 't', baseUrl: 'http://127.0.0.1:9' }, { fetch: fetchImpl, sleep: async () => assert.fail('should not wait') }),
    /refused access to acme\/widgets \(HTTP 403\).*Issues/,
  )
  assert.equal(calls, 1)
})

test('when a later page fails the earlier pages are not returned as the whole list', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify([{ number: 101, title: 'First page item', html_url: 'https://github.com/acme/widgets/issues/101', created_at: '2026-01-01T00:00:00Z', labels: [] }]), {
        status: 200,
        headers: { link: '<http://127.0.0.1:9/repos/acme/widgets/issues?page=2>; rel="next"' },
      })
    }
    return new Response('{}', { status: 502 })
  }
  let shown = null
  await assert.rejects(async () => { shown = await plugin.readOpenIssues({ token: 't', baseUrl: 'http://127.0.0.1:9' }, { fetch: fetchImpl }) }, /HTTP 502/)
  assert.equal(shown, null)
  assert.equal(calls, 2)
})

// ---------------------------------------------------------------- the real HTTP path, end to end

test('run reads every page with the token, retries page two, drops PRs, narrows and counts; the tool and route share it', async () => {
  const raw = fixture()
  let requests = []
  let throttled = false
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const page = url.searchParams.get('page') ?? ''
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), page, authorization: req.headers.authorization, accept: req.headers.accept })
    if (req.headers.authorization !== 'Bearer test-token') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'Bad credentials' }))
      return
    }
    if (url.pathname !== '/api/v3/repos/acme/widgets/issues') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'Not Found' }))
      return
    }
    if (page === '2' && !throttled) {
      throttled = true
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' })
      res.end(JSON.stringify({ message: 'You have exceeded a secondary rate limit' }))
      return
    }
    const start = (Number(page || '1') - 1) * 100
    const items = raw.slice(start, start + 100)
    const headers = { 'content-type': 'application/json' }
    if (page === '1') {
      const next = `http://127.0.0.1:${server.address().port}/api/v3/repos/acme/widgets/issues?state=open&per_page=100&page=2`
      headers.link = `<${next}>; rel="next", <${next}>; rel="last"`
    }
    res.writeHead(200, headers)
    res.end(JSON.stringify(items))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v3`
    const config = plugin.Config({ token: 'test-token', baseUrl })

    // The screen's operation: read all pages, including the retried page two.
    const all = await plugin.run({ action: 'Apply', label: '' }, config)
    assert.equal(all.summary, '105 open issues')
    assert.equal(all.rows.length, 105)
    assert.deepEqual(Object.keys(all.rows[0]), ['Number', 'Title', 'Labels', 'Link'])
    assert.deepEqual(all.rows.map(row => row.Number)[0], 119)
    assert.deepEqual(all.rows.map(row => row.Number).at(-1), 1)
    assert.equal(all.rows.some(row => row.Number % 8 === 0), false)
    assert.equal(all.rows.filter(row => row.Number <= 20).length, 18, 'the last page contributes its 18 open issues')
    for (let i = 1; i < all.rows.length; i += 1) assert.ok(all.rows[i - 1].Number > all.rows[i].Number, 'rows stay newest first')
    for (const row of all.rows) {
      const item = raw.find(entry => entry.number === row.Number)
      assert.equal(row.Title, item.title)
      assert.equal(row.Link, `https://github.com/acme/widgets/issues/${row.Number}`)
      assert.equal(row.Labels, item.labels.length ? item.labels.map(label => label.name).join(', ') : 'None')
    }
    assert.equal(all.rows.find(row => row.Number === 53).Labels, 'bug, docs')
    assert.equal(all.rows.find(row => row.Number === 119).Labels, 'bug')

    assert.deepEqual(requests.slice(0, 3).map(request => request.page), ['1', '2', '2'], 'page two is asked again with the same parameters after a short wait')
    for (const request of requests) {
      assert.equal(request.method, 'GET')
      assert.equal(request.path, '/api/v3/repos/acme/widgets/issues')
      assert.equal(request.authorization, 'Bearer test-token')
      assert.match(request.accept, /application\/vnd\.github\+json/)
      assert.equal(request.query.state, 'open')
      assert.equal(request.query.per_page, '100')
    }

    // Narrowing happens on the same full read.
    const docs = await plugin.run({ action: 'Apply', label: 'docs' }, config)
    assert.equal(docs.summary, '1 open issue')
    assert.deepEqual(docs.rows.map(row => row.Number), [53])
    const bugs = await plugin.run({ action: 'Apply', label: '  BUG ' }, config)
    assert.equal(bugs.summary, '41 open issues')
    assert.equal(bugs.rows.length, 41)
    assert.equal(bugs.rows[0].Number, 119)
    assert.equal(bugs.rows.at(-1).Number, 1)
    assert.ok(bugs.rows.every(row => row.Labels.split(', ').includes('bug')))
    assert.equal(bugs.rows.some(row => String(row.Number) === '24'), false, 'a PR labelled bug is not among them')
    const none = await plugin.run({ action: 'Apply', label: 'dependencies' }, config)
    assert.equal(none.summary, '0 open issues')
    assert.deepEqual(none.rows, [])
    await assert.rejects(() => plugin.run({ action: 'Explode' }, config), /is not one of Apply/)

    // The tool registers as issue_triage, runs the same read, and renders every row with its link.
    const tools = []
    const routes = []
    plugin.apply({
      tools: { register: tool => { tools.push(tool); return () => {} } },
      effect: start => start(),
      inject: (_names, use) => use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } }),
    }, config)
    assert.deepEqual(tools.map(tool => tool.name), ['issue_triage'])
    assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
    assert.equal(tools[0].parameters.properties.label.type, 'string')
    const toolAll = await tools[0].execute({})
    assert.equal(toolAll.summary, '105 open issues')
    assert.equal(toolAll.rows.length, 105)
    assert.equal(toolAll.rows.at(-1).Number, 1)
    const text = tools[0].output.render({}, toolAll)[0].text
    assert.match(text, /^105 open issues\n/)
    assert.ok(text.includes(`#1 — ${raw.find(item => item.number === 1).title} — Labels: bug — https://github.com/acme/widgets/issues/1`))
    assert.equal(text.includes('/pull/'), false, 'no pull request is listed to the agent')
    const toolBug = await tools[0].execute({ label: 'bug' })
    assert.equal(toolBug.summary, '41 open issues')
    assert.equal(toolBug.rows.length, 41)
    assert.equal(toolBug.rows[0].Number, 119)
    assert.equal(toolBug.rows.at(-1).Number, 1)
    assert.match(tools[0].output.render({}, toolBug)[0].text, /^41 open issues\n#119 — /)

    // The screen's route answers with the same operation and reports failures in words.
    const call = async (method, body, routeConfig = config) => {
      const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
      const res = { headers: {}, setHeader(key, value) { this.headers[key] = value }, end(value) { this.body = JSON.parse(value) } }
      await plugin.handle(req, res, routeConfig)
      return res
    }
    const routeDocs = await call('POST', JSON.stringify({ action: 'Apply', label: 'docs' }))
    assert.equal(routeDocs.statusCode, 200)
    assert.deepEqual(routeDocs.body, docs)
    assert.equal((await call('GET')).statusCode, 405)
    const badJson = await call('POST', 'not json')
    assert.equal(badJson.statusCode, 400)
    assert.ok(badJson.body.error)
    const noToken = await call('POST', JSON.stringify({ action: 'Apply', label: '' }), plugin.Config({ baseUrl }))
    assert.equal(noToken.statusCode, 400)
    assert.match(noToken.body.error, /No GitHub token is set/)

    // A broken credential is refused with words the user can act on.
    const before = requests.length
    await assert.rejects(() => plugin.run({}, plugin.Config({ token: 'wrong-token', baseUrl })), /GitHub refused the token \(HTTP 401\).*`token` setting under Plugins/)
    assert.equal(requests.length, before + 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
