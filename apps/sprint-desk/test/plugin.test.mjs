import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

// What the Jira connector's service returns: normalized issues in HSP, already newest first.
const newest = { id: '11650', key: 'HSP-137', summary: 'Add keyboard navigation to the sprint board', status: 'Blocked', assignee: 'Priya Raman', link: 'http://jira.example/browse/HSP-137' }
const middle = { id: '11649', key: 'HSP-136', summary: 'Show sprint capacity in the planning view', status: 'In Progress', assignee: 'Unassigned', link: 'http://jira.example/browse/HSP-136' }
const oldest = { id: '11514', key: 'HSP-1', summary: 'Optimize the loading spinner on the standup digest', status: 'In Progress', assignee: null, link: 'http://jira.example/browse/HSP-1' }
const issues = [newest, middle, oldest]

function sourceOf(list = issues) {
  const calls = { read: [], comments: [] }
  return {
    calls,
    async readIssues(args) { calls.read.push(args); return { count: list.length, issues: list } },
    async addComment(issueKey, text) { calls.comments.push([issueKey, text]); return { id: '1042', issueKey, text, message: `Comment added to ${issueKey}.` } },
  }
}

test('Apply lists every issue newest first as the connector returned them, with count, headings and Unassigned', async () => {
  const source = sourceOf()
  const result = await plugin.run({ action: 'Apply', status: '', source })
  assert.deepEqual(source.calls.read, [{}])
  assert.equal(result.summary, '3 issues')
  assert.equal(result.count, 3)
  assert.deepEqual(result.rows, [
    { Key: 'HSP-137', Summary: 'Add keyboard navigation to the sprint board', Status: 'Blocked', Assignee: 'Priya Raman', Link: 'http://jira.example/browse/HSP-137' },
    { Key: 'HSP-136', Summary: 'Show sprint capacity in the planning view', Status: 'In Progress', Assignee: 'Unassigned', Link: 'http://jira.example/browse/HSP-136' },
    { Key: 'HSP-1', Summary: 'Optimize the loading spinner on the standup digest', Status: 'In Progress', Assignee: 'Unassigned', Link: 'http://jira.example/browse/HSP-1' },
  ])
  assert.deepEqual(Object.keys(result.rows[0]), ['Key', 'Summary', 'Status', 'Assignee', 'Link'])
  assert.deepEqual(source.calls.comments, [])
})

test('the count follows the rows: one issue is singular, none is zero issues, and an omitted action still lists', async () => {
  assert.equal(plugin.countLabel(0), '0 issues')
  assert.equal(plugin.countLabel(1), '1 issue')
  assert.equal(plugin.countLabel(137), '137 issues')
  assert.equal((await plugin.run({ source: sourceOf([newest]) })).summary, '1 issue')
  const none = await plugin.run({ status: 'Blocked', source: sourceOf([]) })
  assert.deepEqual(none, { summary: '0 issues', count: 0, rows: [] })
})

test('Status narrows to whole matching statuses, ignoring letter case and surrounding whitespace', async () => {
  const source = sourceOf()
  const blocked = await plugin.run({ action: 'Apply', status: 'Blocked', source })
  assert.deepEqual(blocked.rows.map(row => row.Key), ['HSP-137'])
  assert.equal(blocked.summary, '1 issue')
  assert.equal(blocked.rows[0].Assignee, 'Priya Raman')

  const progress = await plugin.run({ status: '  in PROGRESS  ', source })
  assert.equal(progress.summary, '2 issues')
  assert.deepEqual(progress.rows.map(row => row.Key), ['HSP-136', 'HSP-1'])
  assert.ok(progress.rows.every(row => row.Status === 'In Progress'))

  for (const typed of ['Block', 'In Prog', 'Done', 'Blocked ']) {
    const result = await plugin.run({ status: typed, source })
    if (typed === 'Blocked ') assert.equal(result.summary, '1 issue')
    else assert.deepEqual(result, { summary: '0 issues', count: 0, rows: [] })
  }

  const cleared = await plugin.run({ status: '   ', source })
  assert.equal(cleared.summary, '3 issues')
  assert.deepEqual(cleared.rows.map(row => row.Key), ['HSP-137', 'HSP-136', 'HSP-1'])
  assert.equal(source.calls.read.length, 7, 'each Apply makes one complete fresh read of the connector')
})

test('Add note posts the fixed review note on the chosen issue once and confirms it', async () => {
  const source = sourceOf()
  const result = await plugin.run({ action: 'Add note', issueKey: '  hsp-137 ', source })
  assert.deepEqual(result, { message: 'Note added', issueKey: 'HSP-137', commentId: '1042' })
  assert.deepEqual(source.calls.comments, [['HSP-137', 'Checked at review']])
  assert.deepEqual(source.calls.read, [], 'adding a note does not reload or change the list')
})

test('Add note refuses a missing or malformed issue identifier before contacting Jira', async () => {
  for (const issueKey of [undefined, null, '', '   ']) {
    const source = sourceOf()
    await assert.rejects(plugin.run({ action: 'Add note', issueKey, source }), /needs an issue identifier/)
    assert.deepEqual(source.calls.comments, [])
  }
  for (const issueKey of ['HSP-0', 'HSP-', 'HSP-12a', 'ENG-137', 'HSP/137', 'HSP-1 OR 1=1']) {
    const source = sourceOf()
    await assert.rejects(plugin.run({ action: 'Add note', issueKey, source }), /is not an HSP issue identifier/)
    assert.deepEqual(source.calls.comments, [])
  }
})

test('a refusal is an error for both buttons, never an empty list and never a false Note added', async () => {
  const refused = 'Jira refused the credentials (HTTP 401) while reading issues in HSP. Check the email and API token for the Jira connector under Plugins.'
  const readRefused = { ...sourceOf(), async readIssues() { throw new Error(refused) } }
  await assert.rejects(plugin.run({ action: 'Apply', status: 'Blocked', source: readRefused }), error => { assert.equal(error.message, refused); return true })

  const noteRefused = { ...sourceOf(), async addComment() { throw new Error('Jira refused the credentials (HTTP 401) while adding your comment.') } }
  await assert.rejects(plugin.run({ action: 'Add note', issueKey: 'HSP-137', source: noteRefused }), /Jira refused the credentials \(HTTP 401\).*No note was added|Jira refused the credentials \(HTTP 401\) while adding your comment/)

  const unreadable = { ...sourceOf(), async readIssues() { return null } }
  await assert.rejects(plugin.run({ status: '', source: unreadable }), /unreadable issue list/)
  const notArray = { ...sourceOf(), async readIssues() { return { issues: 'nope' } } }
  await assert.rejects(plugin.run({ status: '', source: notArray }), /unreadable issue list/)
  const malformed = { ...sourceOf([null]) }
  await assert.rejects(plugin.run({ status: '', source: malformed }), /unreadable issue list/)

  const unconfirmed = { ...sourceOf(), async addComment() { return null } }
  await assert.rejects(plugin.run({ action: 'Add note', issueKey: 'HSP-137', source: unconfirmed }), /did not confirm the note on HSP-137/)
})

test('refuses an unknown action and says when the Jira connector is unavailable', async () => {
  await assert.rejects(plugin.run({ action: 'Explode', source: sourceOf() }), /"Explode" is not one of Apply, Add note/)
  await assert.rejects(plugin.run({ status: '' }), /Jira connector is not available/)
  await assert.rejects(plugin.run({ action: 'Add note', issueKey: 'HSP-137', source: { readIssues: async () => ({ issues: [] }) } }), /Jira connector is not available/)
})

test('agentText gives the count and every shown field including the last issue and its browse link', () => {
  const result = { summary: '3 issues', count: 3, rows: [
    { Key: 'HSP-137', Summary: newest.summary, Status: 'Blocked', Assignee: 'Priya Raman', Link: newest.link },
    { Key: 'HSP-136', Summary: middle.summary, Status: 'In Progress', Assignee: 'Unassigned', Link: middle.link },
    { Key: 'HSP-1', Summary: oldest.summary, Status: 'In Progress', Assignee: 'Unassigned', Link: oldest.link },
  ] }
  const text = plugin.agentText(result)
  assert.equal(text.split('\n').length, 4)
  assert.equal(text.split('\n')[0], '3 issues')
  assert.equal(text.split('\n')[3], '- HSP-1: Optimize the loading spinner on the standup digest — In Progress — Unassigned — http://jira.example/browse/HSP-1')
  assert.match(text, /HSP-137: Add keyboard navigation to the sprint board — Blocked — Priya Raman — http:\/\/jira\.example\/browse\/HSP-137/)
  assert.equal(plugin.agentText({ summary: '0 issues', rows: [] }), '0 issues')
})

function registeredFor(source) {
  const tools = [], routes = []
  const ctx = {
    inject(names, use) {
      if (!names.includes('jira')) return
      if (names.includes('webServer')) {
        use({ jira: source, effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } })
      } else {
        use({ jira: source, effect: start => start(), tools: { register: tool => { tools.push(tool); return () => {} } } })
      }
    },
  }
  plugin.apply(ctx)
  return { tools, routes }
}

test('registers both tools and the route while the Jira service is available, with closed output schemas', () => {
  const { tools, routes } = registeredFor(sourceOf())
  assert.deepEqual(tools.map(tool => tool.name), ['sprint_desk_issues', 'sprint_desk_add_note'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
  assert.equal(routes[0].kind, 'exact')
  assert.equal(routes[0].match, 'exact')
  for (const tool of tools) {
    assert.equal(tool.output.schema.additionalProperties, false)
    for (const part of Object.values(tool.output.schema.properties)) {
      if (part.type === 'array') assert.equal(part.items.additionalProperties, false)
    }
  }
  const descriptions = tools.map(tool => tool.description).join(' ')
  assert.doesNotMatch(descriptions, /\b(token|secret|password|credential)s?\b/i)
})

test('a headless dsh without a web server still gets the tools', () => {
  const tools = []
  plugin.apply({
    inject(names, use) {
      if (names.length === 1 && names[0] === 'jira') use({ jira: sourceOf(), effect: start => start(), tools: { register: tool => { tools.push(tool); return () => {} } } })
    },
  })
  assert.deepEqual(tools.map(tool => tool.name), ['sprint_desk_issues', 'sprint_desk_add_note'])
})

test('both tools call the same operation and return readable text with every row and the confirmation', async () => {
  const source = sourceOf()
  const { tools } = registeredFor(source)
  const [issuesTool, noteTool] = tools

  const all = await issuesTool.execute({})
  assert.deepEqual(all, await plugin.run({ action: 'Apply', source }))
  const rendered = issuesTool.output.render({}, all)[0].text
  assert.match(rendered, /^3 issues\n/)
  assert.match(rendered, /HSP-137: Add keyboard navigation to the sprint board — Blocked — Priya Raman — http:\/\/jira\.example\/browse\/HSP-137/)
  assert.match(rendered, /HSP-1: Optimize the loading spinner on the standup digest — In Progress — Unassigned — http:\/\/jira\.example\/browse\/HSP-1/)

  const blocked = await issuesTool.execute({ status: 'blocked' })
  assert.equal(blocked.summary, '1 issue')
  assert.deepEqual(blocked.rows.map(row => row.Key), ['HSP-137'])
  assert.match(issuesTool.output.render({}, blocked)[0].text, /^1 issue\n- HSP-137:/)
  assert.doesNotMatch(issuesTool.output.render({}, blocked)[0].text, /HSP-136/)

  const noted = await noteTool.execute({ issueKey: 'HSP-137' })
  assert.deepEqual(noted, { message: 'Note added', issueKey: 'HSP-137', commentId: '1042' })
  assert.equal(noteTool.output.render({}, noted)[0].text, 'Note added to HSP-137.')
  assert.deepEqual(source.calls.comments, [['HSP-137', 'Checked at review']])
})

test('the route gives the screen the same answers as the operation, and a readable error instead of a list when Jira refuses', async () => {
  const source = sourceOf()
  const call = async (method, body, passed = source) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, passed)
    return res
  }

  const listed = await call('POST', JSON.stringify({ action: 'Apply', status: '' }))
  assert.equal(listed.statusCode, 200)
  assert.deepEqual(listed.body, await plugin.run({ action: 'Apply', status: '', source }))

  const narrowed = await call('POST', JSON.stringify({ action: 'Apply', status: 'Blocked' }))
  assert.equal(narrowed.body.summary, '1 issue')
  assert.deepEqual(narrowed.body.rows.map(row => row.Key), ['HSP-137'])

  const noted = await call('POST', JSON.stringify({ action: 'Add note', issueKey: 'HSP-137' }))
  assert.equal(noted.statusCode, 200)
  assert.deepEqual(noted.body, { message: 'Note added', issueKey: 'HSP-137', commentId: '1042' })
  assert.deepEqual(source.calls.comments, [['HSP-137', 'Checked at review']])

  assert.equal((await call('GET', '')).statusCode, 405)
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  const unknown = await call('POST', JSON.stringify({ action: 'Delete all' }))
  assert.equal(unknown.statusCode, 400)
  assert.match(unknown.body.error, /not one of Apply, Add note/)

  const message = 'Jira refused the credentials (HTTP 401) while reading issues in HSP. Check the email and API token for the Jira connector under Plugins.'
  const refused = await call('POST', JSON.stringify({ action: 'Apply', status: '' }), { ...source, async readIssues() { throw new Error(message) } })
  assert.equal(refused.statusCode, 400)
  assert.equal(refused.body.error, message)
  assert.equal(refused.body.rows, undefined)
  assert.equal(refused.body.summary, undefined)

  const noteFailed = await call('POST', JSON.stringify({ action: 'Add note', issueKey: 'HSP-137' }), { ...source, async addComment() { throw new Error('Jira is unavailable (HTTP 503). Nothing was changed.') } })
  assert.equal(noteFailed.statusCode, 400)
  assert.match(noteFailed.body.error, /HTTP 503/)
  assert.equal(noteFailed.body.message, undefined)
})
