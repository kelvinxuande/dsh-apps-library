import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const BASE = 'http://127.0.0.1:43127/wiki'
const page = (n, title = `Page ${n}`) => ({ id: String(10000 + n), title, link: `${BASE}/spaces/ENG/pages/${10000 + n}/Page-${n}` })

/** The confluence connector's service as the app sees it. The app never sends HTTP or a token itself. */
function fakeConfluence(initialPages = []) {
  const pages = initialPages.map(p => ({ ...p }))
  const calls = { list: 0, create: [] }
  let next = 60001
  let failListAfterPublish = false
  const source = {
    calls,
    pages,
    breakRefresh() { failListAfterPublish = true },
    async listPages() {
      calls.list++
      if (failListAfterPublish) { failListAfterPublish = false; throw new Error('Confluence answered HTTP 503 while listing pages.') }
      return { count: pages.length, pages: pages.map(p => ({ ...p })) }
    },
    async createPage(title) {
      calls.create.push(title)
      const made = { id: String(next++), title, link: `${BASE}/spaces/ENG/pages/${next - 1}/${encodeURIComponent(title.replace(/\s+/g, '-'))}` }
      pages.push(made)
      return { ...made, status: 'current', message: `Published ${title}` }
    },
  }
  return source
}

test('countLabel is plural for 0 and 12 and singular for exactly 1', () => {
  assert.equal(plugin.countLabel(0), '0 pages')
  assert.equal(plugin.countLabel(1), '1 page')
  assert.equal(plugin.countLabel(12), '12 pages')
})

test('list returns the count label above rows with every page title and working link', async () => {
  const pages = Array.from({ length: 12 }, (_, i) => page(i + 1, i === 11 ? 'Archive of older releases' : `Release note ${i + 1}`))
  const source = fakeConfluence(pages)
  const listed = await plugin.run({ action: 'list' }, source)
  assert.equal(listed.summary, '12 pages')
  assert.equal(listed.countLabel, '12 pages')
  assert.equal(listed.count, 12)
  assert.equal(listed.warning, '')
  assert.equal(listed.rows.length, 12)
  assert.deepEqual(listed.rows[0], { id: '10001', title: 'Release note 1', link: `${BASE}/spaces/ENG/pages/10001/Page-1` })
  assert.equal(listed.rows[11].title, 'Archive of older releases')
  assert.equal(listed.rows[11].link, `${BASE}/spaces/ENG/pages/10012/Page-12`)
  assert.deepEqual(source.calls.create, [])
  assert.equal(source.calls.list, 1)
})

test('one visible page gives the singular 1 page and its single row; no pages gives 0 pages', async () => {
  const one = await plugin.run({ action: 'list' }, fakeConfluence([page(1, 'Launch checklist')]))
  assert.equal(one.summary, '1 page')
  assert.equal(one.countLabel, '1 page')
  assert.equal(one.count, 1)
  assert.equal(one.rows.length, 1)
  assert.equal(one.rows[0].title, 'Launch checklist')
  assert.match(one.rows[0].link, /^http:\/\/127\.0\.0\.1:43127\/wiki\/spaces\/ENG\/pages\/10001\//)
  const none = await plugin.run({}, fakeConfluence())
  assert.equal(none.countLabel, '0 pages')
  assert.deepEqual(none.rows, [])
})

test('with no action, an empty input lists and a title publishes; action names are accepted in their usual case', async () => {
  const source = fakeConfluence([page(1)])
  assert.equal((await plugin.run({}, source)).countLabel, '1 page')
  assert.deepEqual(source.calls.create, [])
  const published = await plugin.run({ title: 'Roadmap 2027' }, source)
  assert.equal(published.summary, 'Published Roadmap 2027')
  assert.deepEqual(source.calls.create, ['Roadmap 2027'])
  const lower = await plugin.run({ action: 'publish', title: 'Lowercase still publishes' }, source)
  assert.equal(lower.summary, 'Published Lowercase still publishes')
  assert.equal((await plugin.run({ action: 'LIST', title: 'Ignored while listing' }, source)).countLabel, '3 pages')
  assert.deepEqual(source.calls.create, ['Roadmap 2027', 'Lowercase still publishes'])
})

test('Publish sends the trimmed Title to the connector, shows Published plus the title, and refreshes count and rows', async () => {
  const source = fakeConfluence(Array.from({ length: 12 }, (_, i) => page(i + 1)))
  const result = await plugin.run({ action: 'Publish', title: '  Roadmap 2027  ' }, source)
  assert.deepEqual(source.calls.create, ['Roadmap 2027'], 'the connector is asked once with the title')
  assert.equal(result.summary, 'Published Roadmap 2027')
  assert.equal(result.countLabel, '13 pages')
  assert.equal(result.count, 13)
  assert.equal(result.rows.length, 13)
  assert.equal(result.rows.at(-1).title, 'Roadmap 2027')
  assert.equal(result.warning, '')
  assert.equal(source.calls.list, 1, 'the list is refreshed after publishing')
})

test('a blank or missing title is refused in words before the connector is called', async () => {
  const source = fakeConfluence([page(1)])
  for (const input of [{ action: 'Publish', title: '' }, { action: 'Publish', title: '   ' }, { action: 'Publish' }, { title: 42 }]) {
    await assert.rejects(plugin.run(input, source), /title is required.*Title field.*Publish/)
  }
  assert.deepEqual(source.calls.create, [])
  assert.equal(source.calls.list, 0)
})

test('an action the plan has no button for is refused, and a missing connector is explained', async () => {
  await assert.rejects(plugin.run({ action: 'Explode', title: 'x' }, fakeConfluence()), /"Explode" is not one of list, Publish/)
  for (const source of [undefined, null, {}]) await assert.rejects(plugin.run({ action: 'list' }, source), /needs the Confluence connector.*Install and enable Confluence under Plugins/)
})

test('a connector failure on publish is passed on in words with its status, and no Published line is invented', async () => {
  const refused = Object.assign(new Error('Confluence refused the credentials (HTTP 401) while publishing. Check the email and apiToken settings.'), { status: 401 })
  const source = { calls: { list: 0, create: 0 }, async listPages() { this.calls.list++; return { count: 0, pages: [] } }, async createPage() { this.calls.create++; throw refused } }
  await assert.rejects(plugin.run({ action: 'Publish', title: 'Roadmap 2027' }, source), error => error === refused)
  assert.deepEqual(source.calls, { list: 0, create: 1 })
})

test('a page published but not listed back is still reported Published, with a warning and no invented count', async () => {
  const source = fakeConfluence([page(1)])
  // First list (opening the screen) succeeds; the refresh after publishing fails.
  await plugin.run({ action: 'list' }, source)
  source.breakRefresh()
  const result = await plugin.run({ action: 'Publish', title: 'Roadmap 2027' }, source)
  assert.equal(result.summary, 'Published Roadmap 2027')
  assert.equal(result.countLabel, '')
  assert.equal(result.count, 0)
  assert.deepEqual(result.rows, [])
  assert.match(result.warning, /page was published, but the page list could not be refreshed: Confluence answered HTTP 503/)
})

const callRoute = (handler, method, body) => new Promise(async resolve => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text); resolve(res) } }
  await handler(req, res)
})

test('the route gives the screen the same answers as run, tolerates the JSON body, and answers failures with reasons', async () => {
  const source = fakeConfluence([page(1, 'Launch checklist')])
  const handler = plugin.handle(() => source)
  const listed = await callRoute(handler, 'POST', JSON.stringify({ action: 'list', title: '' }))
  assert.equal(listed.statusCode, 200)
  assert.deepEqual(listed.body, await plugin.run({ action: 'list' }, fakeConfluence([page(1, 'Launch checklist')])))
  const published = await callRoute(handler, 'POST', JSON.stringify({ action: 'Publish', title: 'Roadmap 2027' }))
  assert.equal(published.statusCode, 200)
  assert.equal(published.body.summary, 'Published Roadmap 2027')
  assert.equal(published.body.rows.at(-1).title, 'Roadmap 2027')
  const empty = await callRoute(handler, 'POST', JSON.stringify({ action: 'Publish', title: '   ' }))
  assert.equal(empty.statusCode, 400)
  assert.match(empty.body.error, /title is required/)
  const bad = await callRoute(handler, 'POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.match(bad.body.error, /not valid JSON/)
  const wrongMethod = await callRoute(handler, 'GET')
  assert.equal(wrongMethod.statusCode, 405)
  assert.match(wrongMethod.body.error, /use POST/)
})

test('the route surfaces the connector refusal with its status and names email and apiToken, with no rows', async () => {
  const refusal = Object.assign(new Error('Confluence refused the credentials (HTTP 401) while listing the pages in Confluence space 4242. Check the email and API token settings for the Confluence connector: the `email` setting and the API token (`apiToken`).'), { status: 401 })
  const handler = plugin.handle(() => ({ async listPages() { throw refusal }, async createPage() { throw refusal } }))
  const res = await callRoute(handler, 'POST', JSON.stringify({ action: 'list' }))
  assert.equal(res.statusCode, 401)
  assert.match(res.body.error, /HTTP 401/)
  assert.match(res.body.error, /email/)
  assert.match(res.body.error, /apiToken/)
  assert.equal('rows' in res.body, false)
  assert.equal('summary' in res.body, false)
})

test('without the connector the route still answers with what to install', async () => {
  const res = await callRoute(plugin.handle(() => undefined), 'POST', JSON.stringify({ action: 'list' }))
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.error, plugin.MISSING_CONNECTOR)
})

test('apply registers the tool and route only through the confluence service and both call the same run', async () => {
  const source = fakeConfluence([page(1, 'Launch checklist'), page(2, 'Roadmap archive')])
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    get: name => name === 'confluence' ? source : undefined,
    inject: (names, use) => {
      if (names.includes('webServer')) use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } })
      if (names.includes('confluence')) use({ effect: start => start(), tools: ctx.tools, confluence: source })
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(t => t.name), ['release_notes_run'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
  assert.deepEqual(Object.keys(tools[0].parameters.properties), ['action', 'title'])
  const listed = await tools[0].execute({ action: 'list' })
  assert.equal(listed.countLabel, '2 pages')
  const rendered = tools[0].output.render({}, listed)[0].text
  assert.match(rendered, /^2 pages\n- Launch checklist — http:\/\/127\.0\.0\.1:43127\/wiki\/spaces\/ENG\/pages\/10001\//)
  assert.match(rendered, /- Roadmap archive — /)
  const made = await tools[0].execute({ action: 'Publish', title: 'Roadmap 2027' })
  assert.equal(made.summary, 'Published Roadmap 2027')
  assert.equal(made.countLabel, '3 pages')
  assert.equal(tools[0].output.render({}, made)[0].text.startsWith('Published Roadmap 2027\n- Launch checklist'), true)
  const res = await callRoute(routes[0].handler, 'POST', JSON.stringify({ action: 'list' }))
  assert.equal(res.body.countLabel, '3 pages')
})
