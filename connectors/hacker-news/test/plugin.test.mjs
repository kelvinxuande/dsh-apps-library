import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A fake Hacker News answering the given ids and items, and recording each request. */
function fakeHackerNews({ ids = [], items = {} } = {}) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    const path = new URL(url).pathname
    if (path.endsWith('/showstories.json')) return json(ids)
    const match = path.match(/\/item\/(\d+)\.json$/)
    if (match) return json(items[match[1]] ?? null)
    return json({ error: 'not found' }, 404)
  }
  return { fetch, calls }
}

const story = (id, score, extra = {}) => ({ id, type: 'story', title: `Story ${id}`, by: 'someone', time: 1_700_000_000 + id, score, descendants: id, url: `https://example.com/${id}`, ...extra })

test('the default address is the real public API and trailing slashes are ignored', () => {
  assert.equal(plugin.Config({}).baseUrl, 'https://hacker-news.firebaseio.com/v0')
  assert.equal(plugin.apiRoot({}), 'https://hacker-news.firebaseio.com/v0')
  assert.equal(plugin.apiRoot({ baseUrl: 'http://127.0.0.1:9999/v0///' }), 'http://127.0.0.1:9999/v0')
  assert.throws(() => plugin.apiRoot({ baseUrl: 'ftp://example.com/v0' }), /http or https/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'not a url' }), /not a valid web address/)
  assert.throws(() => plugin.apiRoot({ baseUrl: 'https://user:pass@example.com/v0' }), /username or password/)
})

test('showStories reads the list then each item with a plain GET and no credential', async () => {
  const { fetch, calls } = fakeHackerNews({ ids: [3, 1, 2], items: { 1: story(1, 10), 2: story(2, 30), 3: story(3, 20) } })
  const stories = await plugin.showStories({ baseUrl: 'http://hn.test/v0/' }, {}, { fetch })
  assert.deepEqual(stories.map(s => s.id), [3, 1, 2])
  assert.equal(stories[0].title, 'Story 3')
  assert.equal(stories[0].score, 20)
  assert.equal(calls.length, 4)
  assert.equal(calls[0].url, 'http://hn.test/v0/showstories.json')
  assert.ok(calls.slice(1).every(c => c.url.startsWith('http://hn.test/v0/item/')))
  for (const call of calls) {
    assert.equal(call.init.method, 'GET')
    assert.equal(call.init.headers.Authorization, undefined)
    assert.equal(call.init.headers.authorization, undefined)
  }
})

test('limit reads only that many listed ids, null items are skipped, and the list order is kept', async () => {
  const { fetch, calls } = fakeHackerNews({ ids: [5, 4, 3, 2, 1], items: { 5: story(5, 1), 3: story(3, 3), 2: story(2, 2) } })
  const stories = await plugin.showStories({ baseUrl: 'http://hn.test/v0' }, { limit: 4 }, { fetch })
  assert.deepEqual(stories.map(s => s.id), [5, 3, 2])
  assert.deepEqual(calls.slice(1).map(c => c.url.split('/').pop()).sort(), ['2.json', '3.json', '4.json', '5.json'])
  await assert.rejects(plugin.showStories({}, { limit: 0 }, { fetch }), /whole number from 1 to 200/)
  await assert.rejects(plugin.showStories({}, { limit: 201 }, { fetch }), /whole number from 1 to 200/)
  await assert.rejects(plugin.showStories({}, { limit: 1.5 }, { fetch }), /whole number from 1 to 200/)
})

test('items are read with bounded concurrency', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => i + 1)
  let active = 0
  let peak = 0
  const fetch = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/showstories.json')) return json(ids)
    const id = Number(path.match(/\/item\/(\d+)\.json$/)[1])
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active -= 1
    return json(story(id, id))
  }
  const stories = await plugin.showStories({}, {}, { fetch })
  assert.equal(stories.length, 30)
  assert.ok(peak <= plugin.ITEM_CONCURRENCY, `peak concurrency ${peak}`)
  assert.ok(peak > 1, 'items should be fetched in parallel')
})

test('getItem returns a normalized item or null, and drops unknown fields', async () => {
  const { fetch, calls } = fakeHackerNews({ items: { 424242: story(424242, 321, { title: 'Known story', descendants: 45, unknownField: 'ignored' }) } })
  const item = await plugin.getItem(424242, { baseUrl: 'http://hn.test/v0' }, { fetch })
  assert.deepEqual(item, { id: 424242, type: 'story', title: 'Known story', by: 'someone', time: 1_700_424_242, score: 321, descendants: 45, url: 'https://example.com/424242' })
  assert.equal(calls[0].url, 'http://hn.test/v0/item/424242.json')
  assert.equal(await plugin.getItem(999, { baseUrl: 'http://hn.test/v0' }, { fetch }), null)
  await assert.rejects(plugin.getItem('abc', {}, { fetch }), /positive whole number/)
})

test('a text-only story keeps its text and has no url', async () => {
  const raw = { id: 7, type: 'story', title: 'Ask HN style text post', time: 1_700_000_007, score: 5, descendants: 0, text: '<p>Hello</p>', dead: false, deleted: false }
  const { fetch } = fakeHackerNews({ ids: [7], items: { 7: raw } })
  const [item] = await plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch })
  assert.equal(item.url, undefined)
  assert.equal(item.text, '<p>Hello</p>')
  assert.equal('dead' in item, false)
})

test('official story kids and comment parents are exposed, in order and without unreadable ids', async () => {
  const rawStory = story(500, 123, { kids: [501, 502, 503], parent: undefined, junk: 'ignored' })
  const rawComment = { id: 501, type: 'comment', by: 'reader', time: 1_700_000_501, text: '<p>Useful, thanks.</p>', parent: 500, kids: [601, 602] }
  const { fetch, calls } = fakeHackerNews({ ids: [500], items: { 500: rawStory, 501: rawComment } })
  const [listed] = await plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch })
  assert.deepEqual(listed.kids, [501, 502, 503])
  assert.equal('parent' in listed, false)
  const storyItem = await plugin.getItem(500, { baseUrl: 'http://hn.test/v0' }, { fetch })
  assert.deepEqual(storyItem.kids, [501, 502, 503])
  const comment = await plugin.getItem(501, { baseUrl: 'http://hn.test/v0' }, { fetch })
  assert.deepEqual(comment, {
    id: 501,
    type: 'comment',
    by: 'reader',
    time: 1_700_000_501,
    text: '<p>Useful, thanks.</p>',
    parent: 500,
    kids: [601, 602],
  })
  // The fields reach the agent's rendering too, so the agent can see and use them.
  const listedText = plugin.listAgentText({ count: 1, stories: [listed] })
  assert.match(listedText, /kids: 501, 502, 503/)
  const itemText = plugin.agentText({ found: true, id: 501, item: comment })
  assert.match(itemText, /parent: 500/)
  assert.match(itemText, /kids: 601, 602/)
  // No extra requests: kids are only exposed from the official item, never fetched here.
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
    '/v0/showstories.json',
    '/v0/item/500.json',
    '/v0/item/500.json',
    '/v0/item/501.json',
  ])
})

test('missing or malformed kids and parent are left out; an empty official kids list stays an empty list', () => {
  assert.deepEqual(plugin.normalizeItem({ id: 1, type: 'story', kids: [] }, 1).kids, [])
  assert.deepEqual(plugin.normalizeItem({ id: 1, type: 'story', kids: [3, 3, '4', 0, -1, 1.5, 5] }, 1).kids, [3, 5])
  assert.equal('kids' in plugin.normalizeItem({ id: 1, type: 'story', kids: 'many' }, 1), false)
  assert.equal('kids' in plugin.normalizeItem({ id: 1, type: 'story' }, 1), false)
  assert.equal('parent' in plugin.normalizeItem({ id: 1, type: 'comment', parent: 'story' }, 1), false)
  assert.equal('parent' in plugin.normalizeItem({ id: 1, type: 'comment', parent: 0 }, 1), false)
  assert.equal(plugin.normalizeItem({ id: 1, type: 'comment', parent: 42 }, 1).parent, 42)
})

test('a non-2xx status, unreachable host, non-JSON body or wrong shape is a clear failure, never an empty list', async () => {
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch: async () => json({ error: 'down' }, 503) }), /HTTP 503/)
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch: async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }) } }), /Could not reach Hacker News.*ECONNREFUSED/)
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch: async () => new Response('<html>oops</html>', { status: 200 }) }), /could not be read as JSON/)
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch: async () => json({ ids: [1] }) }), /expected a list of ids/)
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch: async () => json(['1']) }), /unreadable id/)
  await assert.rejects(plugin.getItem(1, { baseUrl: 'http://hn.test/v0' }, { fetch: async () => json('nope') }), /unexpected reply for item 1/)
})

test('one failing item fails the whole list instead of silently dropping it', async () => {
  const fetch = async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/showstories.json')) return json([1, 2])
    if (path.endsWith('/item/1.json')) return json(story(1, 1))
    return json({ error: 'boom' }, 500)
  }
  await assert.rejects(plugin.showStories({ baseUrl: 'http://hn.test/v0' }, {}, { fetch }), /HTTP 500.*item 2/)
})

test('the plugin registers both tools and provides the service apps ask for', async () => {
  const provided = {}
  const tools = []
  plugin.apply({
    provide: (service, value) => { provided[service] = value; return () => {} },
    effect: fn => fn(),
    tools: { register: tool => { tools.push(tool); return () => {} } },
  }, plugin.Config({ baseUrl: 'http://hn.test/v0' }))
  assert.deepEqual(tools.map(t => t.name), ['hacker_news_show_stories', 'hacker_news_get_item'])
  assert.equal(typeof provided[plugin.SERVICE]?.showStories, 'function')
  assert.equal(typeof provided[plugin.SERVICE]?.getItem, 'function')
})
