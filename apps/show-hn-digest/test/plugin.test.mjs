import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const NOW = new Date(2026, 11, 20, 13, 30, 0)
// The digest reads the clock itself, so the clock stands at the sample stories' day.
mock.timers.enable({ apis: ['Date'], now: NOW })
const at = (day, hour = 12, minute = 0) => Math.floor(new Date(2026, 11, day, hour, minute, 0).getTime() / 1000)
const story = (id, score, time, extra = {}) => ({ id, type: 'story', title: `Show HN: Story ${id}`, time, score, descendants: id, url: `https://example.com/${id}`, ...extra })

/** A deterministic stand-in for the connector service: 24 live stories today, scrambled scores. */
function sampleStories() {
  const scores = [120, 410, 230, 505, 310, 480, 190, 395, 260, 440, 170, 350, 280, 425, 205, 365, 250, 460, 150, 300, 390, 220, 335, 185]
  const stories = scores.map((score, index) => story(101 + index, score, at(20, 9, index)))
  stories[5].title = 'Show HN: Lumen Notes – markdown notes that stay yours'
  stories[8].text = '<p>Hello &amp; welcome to <b>Glimmer</b>.</p>'
  stories[22].url = undefined
  stories[22].text = '<p>A text-only Show HN post.</p>'
  // Not eligible: older, dead, deleted, not a story, unreadable.
  stories.push(story(90, 9500, at(19, 21)))
  stories.push(story(91, 9000, at(18, 9)))
  stories.push(story(127, 5000, at(20, 12), { dead: true }))
  stories.push(story(128, 4800, at(20, 12), { deleted: true }))
  stories.push({ ...story(129, 4700, at(20, 12)), type: 'comment' })
  stories.push(story(130, 4650, at(20, 12), { title: '   ' }))
  return stories
}

function fakeCtx(answer = () => 'First short sentence.\nSecond short sentence.') {
  const calls = []
  const ctx = {
    calls,
    get(service) {
      if (service === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }) }
      return undefined
    },
    llm: {
      async *stream(request) {
        calls.push(request)
        const reply = await answer(request, calls.length - 1)
        if (reply instanceof Error) throw reply
        if (reply.text !== undefined) yield { type: 'text-delta', text: reply.text }
        else if (typeof reply === 'string') yield { type: 'text-delta', text: reply }
        if (reply && reply.reason) yield { type: 'finish', reason: reply.reason }
        else if (!reply || !reply.noFinish) yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  return ctx
}

function fakeDomain() {
  const rows = new Map()
  return {
    rows,
    table(name) {
      assert.equal(name, 'summaries')
      return {
        get: key => rows.get(key),
        put: async (key, value) => { rows.set(key, structuredClone(value)) },
      }
    },
    close() { this.closed = true },
  }
}

function makeRuntime({ stories = sampleStories(), answer, failOnce = '', refuse = '', refuseAgain = '', domain = fakeDomain(), now = NOW } = {}) {
  const ctx = fakeCtx(answer)
  const runtime = plugin.createRuntime(ctx, plugin.Config({ trialFailSummaryOnceFor: failOnce, trialRefuseSummaryFor: refuse, trialRefuseAfterFirstFor: refuseAgain }))
  runtime.ctx = ctx
  runtime.source = { showStories: async () => stories }
  runtime.domain = domain
  return { runtime, ctx, domain }
}

const titleOf = request => request.messages[0].content[0].text.match(/^Title: (.+)$/m)?.[1]

test('rankToday keeps only live stories posted today, best first, at most 20, with points, comments and links', () => {
  const posts = plugin.rankToday(sampleStories(), NOW)
  assert.equal(posts.length, 20)
  assert.deepEqual(posts.map(post => post.rank), Array.from({ length: 20 }, (_, i) => i + 1))
  const scores = posts.map(post => post.points)
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a))
  // Best is id 104 (505); ids 106 (480) and 118 (460) follow. Dead, deleted, older, comments and untitled are absent.
  assert.deepEqual(posts.slice(0, 3).map(post => post.id), [104, 106, 118])
  const ids = new Set(posts.map(post => post.id))
  for (const excluded of [90, 91, 127, 128, 129, 130]) assert.equal(ids.has(excluded), false)
  // Bottom four of 24 today (scores 120, 150, 170, 185) do not make the top 20.
  assert.deepEqual([101, 119, 111, 124].filter(id => ids.has(id)), [])
  const best = posts[0]
  assert.equal(best.title, 'Show HN: Story 104')
  assert.equal(best.link, 'https://example.com/104')
  assert.equal(best.discussion, 'https://news.ycombinator.com/item?id=104')
  assert.equal(best.comments, 104)
  assert.equal(best.text, '')
})

test('a story without a url links to its Hacker News discussion, and missing numbers count as zero', () => {
  const posts = plugin.rankToday(sampleStories(), NOW)
  const note = posts.find(post => post.id === 123)
  assert.equal(note.link, 'https://news.ycombinator.com/item?id=123')
  assert.match(note.text, /A text-only Show HN post\./)
  const bare = plugin.rankToday([{ id: 1, type: 'story', title: 'Show HN: Bare', time: at(20, 10) }], NOW)
  assert.equal(bare[0].points, 0)
  assert.equal(bare[0].comments, 0)
  assert.equal(bare[0].link, 'https://news.ycombinator.com/item?id=1')
})

test('ties keep the list order, and the local day is a half-open calendar day', () => {
  const tied = [story(3, 50, at(20, 9)), story(2, 80, at(20, 8)), story(1, 50, at(20, 10))]
  assert.deepEqual(plugin.rankToday(tied, NOW).map(post => post.id), [2, 3, 1])
  const { start, end } = plugin.localDayBounds(NOW)
  assert.equal(plugin.isFromToday({ time: start / 1000 }, NOW), true)
  assert.equal(plugin.isFromToday({ time: start / 1000 - 1 }, NOW), false)
  assert.equal(plugin.isFromToday({ time: end / 1000 }, NOW), false)
  assert.equal(plugin.isFromToday({ time: end / 1000 - 1 }, NOW), true)
  assert.equal(plugin.isFromToday({}, NOW), false)
})

test('summaryLinesFrom accepts exactly two non-empty lines, tolerating blank lines, a fence or bullets', () => {
  assert.deepEqual(plugin.summaryLinesFrom('First line.\nSecond line.'), ['First line.', 'Second line.'])
  assert.deepEqual(plugin.summaryLinesFrom('\r\n  First line.  \r\n\r\nSecond line.\r\n'), ['First line.', 'Second line.'])
  assert.deepEqual(plugin.summaryLinesFrom('```\nFirst line.\nSecond line.\n```'), ['First line.', 'Second line.'])
  assert.deepEqual(plugin.summaryLinesFrom('- First line.\n2. Second line.'), ['First line.', 'Second line.'])
  assert.deepEqual(plugin.summaryLinesFrom('**First line.**\n**Second line.**'), ['First line.', 'Second line.'])
  assert.deepEqual(plugin.summaryLinesFrom('First sentence. Second sentence!'), ['First sentence.', 'Second sentence!'])
  assert.equal(plugin.summaryLinesFrom('One sentence with a decimal 1.5 inside.'), null)
  assert.equal(plugin.summaryLinesFrom('Only one line.'), null)
  assert.equal(plugin.summaryLinesFrom('One.\nTwo.\nThree.'), null)
  assert.equal(plugin.summaryLinesFrom('   \n\n'), null)
  assert.equal(plugin.summaryLinesFrom(null), null)
  assert.equal(plugin.summaryLinesFrom('First.\n-   '), null)
})

test('the prompt carries the title, link and readable text, and asks only for two lines', () => {
  const post = plugin.rankToday(sampleStories(), NOW).find(item => item.id === 109)
  const prompt = plugin.summaryPrompt(post)
  assert.match(prompt, /Title: Show HN: Story 109/)
  assert.match(prompt, /Link: https:\/\/example\.com\/109/)
  assert.match(prompt, /Glimmer/)
  assert.equal(prompt.includes('<b>'), false)
  assert.match(plugin.SUMMARY_SYSTEM_PROMPT, /exactly two lines/i)
  assert.match(plugin.SUMMARY_SYSTEM_PROMPT, /do not invent/i)
})

test('fullDigest writes every missing summary once through the Harness model and saves it; later calls reuse it', async () => {
  const first = makeRuntime({ answer: request => `${titleOf(request)} is a project.\nIt is useful for its readers.` })
  const digest = await plugin.fullDigest(first.runtime)
  assert.equal(digest.summary, '20 posts')
  assert.equal(digest.count, 20)
  assert.equal(digest.ready, 20)
  assert.equal(digest.failed, 0)
  assert.equal(first.ctx.calls.length, 20)
  assert.equal(first.domain.rows.size, 20)
  for (const request of first.ctx.calls) {
    assert.equal(request.provider, 'test-provider')
    assert.equal(request.model, 'test-model')
    assert.equal('maxTokens' in request, false)
    assert.equal('temperature' in request, false)
    assert.equal(request.system, plugin.SUMMARY_SYSTEM_PROMPT)
    assert.equal(request.messages[0].role, 'user')
    assert.equal(request.messages[0].content[0].type, 'text')
  }
  const best = digest.posts[0]
  assert.equal(best.summary.status, 'ready')
  assert.equal(best.summary.lines.length, 2)
  assert.match(best.summary.lines[0], /Show HN: Story 104/)
  assert.equal(best.points, 505)
  assert.equal('text' in best, false)
  // A fresh mount with the same durable store: no model call at all, the same saved lines come back.
  const reopened = makeRuntime({ domain: first.domain })
  const again = await plugin.fullDigest(reopened.runtime)
  assert.equal(reopened.ctx.calls.length, 0)
  assert.deepEqual(again, digest)
})

test('openDigest only reads: cached summaries are ready, the rest pending and the model is not called', async () => {
  const domain = fakeDomain()
  const first = makeRuntime({ domain, answer: () => 'Saved first.\nSaved second.' })
  await plugin.fullDigest(first.runtime)
  // Remove one saved row to see both states together.
  domain.rows.delete('110')
  const second = makeRuntime({ domain })
  const opened = await plugin.openDigest(second.runtime)
  assert.equal(second.ctx.calls.length, 0)
  assert.equal(opened.summary, '20 posts')
  assert.equal(opened.posts.filter(post => post.summary.status === 'ready').length, 19)
  const pending = opened.posts.filter(post => post.summary.status === 'pending')
  assert.deepEqual(pending.map(post => post.id), [110])
  assert.equal('reason' in pending[0].summary, false)
})

test('one summary fails once, the list stays with 19 ready and one failed; Retry calls the model for that post alone', async () => {
  const { runtime, ctx, domain } = makeRuntime({ failOnce: '109', answer: request => `What ${titleOf(request)} is.\nWhy it is useful.` })
  const opened = await plugin.openDigest(runtime)
  assert.equal(opened.posts.length, 20)
  assert.ok(opened.posts.every(post => post.summary.status === 'pending'))
  assert.equal(ctx.calls.length, 0)
  // The digest path: everything else is written; only 109 is marked failed, and its row is still present.
  const digest = await plugin.fullDigest(runtime)
  assert.equal(digest.posts.length, 20)
  assert.equal(digest.summary, '20 posts')
  assert.equal(digest.ready, 19)
  assert.equal(digest.failed, 1)
  assert.equal(ctx.calls.length, 19)
  const failed = digest.posts.find(post => post.id === 109)
  assert.equal(failed.summary.status, 'failed')
  assert.match(failed.summary.reason, /simulated failure/)
  assert.equal(domain.rows.has('109'), false)
  assert.ok(digest.posts.filter(post => post.id !== 109).every(post => post.summary.status === 'ready'))
  const before = new Map([...domain.rows].map(([key, value]) => [key, value.createdAt + JSON.stringify(value.lines)]))
  // Press Retry on the failed post alone.
  const retried = await plugin.summariseOne(runtime, '109')
  assert.equal(retried.id, 109)
  assert.equal(retried.summary.status, 'ready')
  assert.equal(retried.summary.lines.length, 2)
  assert.equal(ctx.calls.length, 20, 'only the failed post asked the model again')
  assert.match(titleOf(ctx.calls[19]), /Story 109/)
  assert.equal(domain.rows.size, 20)
  for (const key of domain.rows.keys()) if (key !== '109') assert.equal(domain.rows.get(key).createdAt + JSON.stringify(domain.rows.get(key).lines), before.get(key))
  // Retrying a post that is already saved calls nothing.
  const savedAgain = await plugin.summariseOne(runtime, 109)
  assert.deepEqual(savedAgain.summary, retried.summary)
  assert.equal(ctx.calls.length, 20)
})

test('a saved summary is shown even when the model is refused for that post', async () => {
  const domain = fakeDomain()
  const first = makeRuntime({ domain, answer: () => 'Saved line one.\nSaved line two.' })
  await plugin.fullDigest(first.runtime)
  const { runtime, ctx } = makeRuntime({ domain, refuse: '*' })
  const opened = await plugin.openDigest(runtime)
  assert.ok(opened.posts.every(post => post.summary.status === 'ready' && post.summary.lines[0] === 'Saved line one.'))
  // A missing row with the same refusal fails cleanly without reaching the model.
  domain.rows.delete('110')
  const retried = await plugin.summariseOne(runtime, 110)
  assert.equal(retried.summary.status, 'failed')
  assert.match(retried.summary.reason, /simulated failure/)
  assert.equal(ctx.calls.length, 0)
})

test('after a summary is saved, a later request for it never reaches a model that would refuse it', async () => {
  const { runtime, ctx, domain } = makeRuntime({ refuseAgain: '*', answer: () => 'Written once.\nKept from now on.' })
  const first = await plugin.fullDigest(runtime)
  assert.equal(first.ready, 20)
  assert.equal(ctx.calls.length, 20)
  // Reopening on the same running app: every row comes from storage, none asks the model again.
  const opened = await plugin.openDigest(runtime)
  assert.equal(opened.summary, '20 posts')
  assert.ok(opened.posts.every(post => post.summary.status === 'ready' && post.summary.lines[1] === 'Kept from now on.'))
  assert.equal(ctx.calls.length, 20)
  // The guard is real: if the saved row is lost, a regeneration attempt is refused before the model.
  domain.rows.delete('110')
  const again = await plugin.summariseOne(runtime, 110)
  assert.equal(again.summary.status, 'failed')
  assert.match(again.summary.reason, /already written and saved/)
  assert.equal(ctx.calls.length, 20)
})

test('empty, truncated, malformed or throwing model answers fail that summary with a reason, never the list', async () => {
  const cases = [
    { answer: () => ({ text: '', reason: { kind: 'stop' } }), expected: /gave no answer/ },
    { answer: () => ({ text: 'Only half a thought.', reason: { kind: 'stop' } }), expected: /exactly two lines/ },
    { answer: () => ({ text: 'Some words before the finish', reason: { kind: 'max-tokens' } }), expected: /stopped early \(max-tokens\)/ },
    { answer: () => ({ reason: { kind: 'error', failure: { message: 'provider is busy' } } }), expected: /provider is busy/ },
    { answer: () => new Error('network down'), expected: /network down/ },
  ]
  for (const item of cases) {
    const { runtime, ctx } = makeRuntime({ answer: item.answer })
    const result = await plugin.fullDigest(runtime)
    assert.equal(result.posts.length, 20)
    assert.equal(result.failed, 20)
    assert.equal(result.summary, '20 posts')
    assert.ok(result.posts.every(post => post.summary.status === 'failed'))
    assert.match(result.posts[0].summary.reason, item.expected)
    assert.equal(ctx.calls.length, 20, 'one call per missing summary, no retry loop')
    assert.equal(runtime.domain.rows.size, 0)
  }
})

test('no selected model is a clear failure for each summary and nothing is saved', async () => {
  const { runtime, domain } = makeRuntime()
  runtime.ctx.get = () => undefined
  const result = await plugin.fullDigest(runtime)
  assert.equal(result.posts.length, 20)
  assert.ok(result.posts.every(post => post.summary.status === 'failed' && /No model is selected/.test(post.summary.reason)))
  assert.equal(domain.rows.size, 0)
})

test('missing storage fails a missing summary with a reason but still shows saved ones and the list', async () => {
  const { runtime, ctx } = makeRuntime()
  runtime.domain = undefined
  runtime.storageError = new Error('backend not ready')
  const result = await plugin.fullDigest(runtime)
  assert.equal(result.posts.length, 20)
  assert.ok(result.posts.every(post => post.summary.status === 'failed' && /storage is not available/.test(post.summary.reason)))
  assert.equal(ctx.calls.length, 0)
})

test('agentText carries the count, every post best first with links, points, comments and both summary lines', async () => {
  const { runtime } = makeRuntime({ answer: request => `${titleOf(request)} is the project.\nReaders get a short, useful summary.` })
  const result = await plugin.run({}, runtime)
  const text = plugin.agentText(result)
  assert.match(text, /^20 posts\n/)
  assert.match(text, /1\. Show HN: Story 104 — 505 points — 104 comments/)
  assert.match(text, /Link: https:\/\/example\.com\/104/)
  assert.match(text, /Hacker News discussion: https:\/\/news\.ycombinator\.com\/item\?id=104/)
  assert.match(text, /Summary:\n {2}Show HN: Story 104 is the project\.\n {2}Readers get a short, useful summary\./)
  assert.equal((text.match(/^Summary:$/gm) ?? []).length, 20)
  // Failed summaries are reported as such with their reason.
  const failedText = plugin.agentText({ summary: '1 post', posts: [{ ...result.posts[0], summary: { status: 'failed', reason: 'The model stopped early (max-tokens).' } }] })
  assert.match(failedText, /Summary unavailable: The model stopped early \(max-tokens\)\./)
})

test('run dispatches the tool digest, the screen open, and one summary, and refuses other actions', async () => {
  const { runtime, ctx } = makeRuntime()
  const opened = await plugin.run({ action: plugin.OPEN_ACTION }, runtime)
  assert.equal(opened.posts.every(post => post.summary.status === 'pending'), true)
  assert.equal(ctx.calls.length, 0)
  const one = await plugin.run({ action: plugin.SUMMARISE_ACTION, postId: 104 }, runtime)
  assert.equal(one.summary.status, 'ready')
  assert.equal(ctx.calls.length, 1)
  assert.equal(await plugin.run({ action: 'Retry', postId: 104 }, runtime).then(r => r.summary.status), 'ready')
  assert.equal(ctx.calls.length, 1, 'a saved post is not written again')
  const digest = await plugin.run({}, runtime)
  assert.equal(digest.posts.length, 20)
  assert.equal(ctx.calls.length, 20)
  await assert.rejects(plugin.run({ action: 'Explode' }, runtime), /is not one of/)
  await assert.rejects(plugin.run({ action: plugin.SUMMARISE_ACTION, postId: 'abc' }, runtime), /positive whole number/)
  await assert.rejects(plugin.run({ action: plugin.SUMMARISE_ACTION, postId: 999999 }, runtime), /not in today/)
})

test('a failing Hacker News service surfaces its reason from openDigest', async () => {
  const { runtime } = makeRuntime()
  runtime.source = { showStories: async () => { throw new Error('Hacker News answered with HTTP 503 while reading the Show HN story list.') } }
  await assert.rejects(plugin.openDigest(runtime), /HTTP 503/)
  runtime.source = undefined
  runtime.ctx.get = () => undefined
  await assert.rejects(plugin.openDigest(runtime), /Hacker News connector is not installed/)
})

test('the route answers the screen through run, and reports failures as JSON with a reason', async () => {
  const { runtime, ctx } = makeRuntime()
  const call = async (method, body, target = runtime) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res, target)
    return res
  }
  const opened = await call('POST', JSON.stringify({ action: plugin.OPEN_ACTION }))
  assert.equal(opened.statusCode, 200)
  assert.equal(opened.headers['content-type'], 'application/json')
  assert.equal(opened.body.summary, '20 posts')
  assert.equal(ctx.calls.length, 0)
  const one = await call('POST', JSON.stringify({ action: plugin.SUMMARISE_ACTION, postId: 104 }))
  assert.equal(one.statusCode, 200)
  assert.equal(one.body.summary.status, 'ready')
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
  const missingConnector = makeRuntime()
  missingConnector.runtime.source = undefined
  missingConnector.runtime.ctx.get = () => undefined
  const failed = await call('POST', JSON.stringify({ action: plugin.OPEN_ACTION }), missingConnector.runtime)
  assert.equal(failed.statusCode, 400)
  assert.match(failed.body.error, /Hacker News connector is not installed/)
  const wrongMethod = await call('GET', '')
  assert.equal(wrongMethod.statusCode, 405)
})

test('apply registers show_hn_digest as a tool and its route when the connector, storage and web server are present', async () => {
  const tools = []
  const routes = []
  const domain = fakeDomain()
  let openedSpec = null
  const ctx = {
    inject(names, use) {
      if (names.includes('storageDomain')) use({ effect: start => start(), storageDomain: { open: async spec => { openedSpec = spec; return domain } } })
      if (names.includes('hackerNews')) use({ effect: start => start(), tools: { register: tool => { tools.push(tool); return () => {} } }, hackerNews: { showStories: async () => sampleStories(), getItem: async () => null } })
      if (names.includes('webServer')) use({ effect: start => start(), webServer: { register: route => { routes.push(route); return () => {} } } })
    },
  }
  plugin.apply(ctx, plugin.Config({}))
  assert.deepEqual(tools.map(tool => tool.name), ['show_hn_digest'])
  assert.deepEqual(routes.map(route => route.path), [plugin.ROUTE])
  assert.equal(openedSpec.name, 'show_hn_digest')
  assert.equal(plugin.Config({}).trialFailSummaryOnceFor, '')
  assert.equal(plugin.Config({}).trialRefuseSummaryFor, '')
  await new Promise(resolve => setImmediate(resolve))
})
