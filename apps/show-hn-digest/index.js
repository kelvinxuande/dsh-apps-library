/**
 * Show HN Digest: today's top 20 Show HN posts, best first, each with a two-line summary written
 * by the Harness's own model through the `llm` service.
 *
 * One operation, `run`, serves the screen's route and the agent's tool. Hacker News is read only
 * through the `hackerNews` connector service; summaries live in the Harness's storage domain, keyed
 * by post id, so reopening the app reuses them without calling the model again. A failed summary
 * never hides the list: only that post is marked unavailable, and the screen can retry it alone.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'

export const name = 'show-hn-digest'
export const inject = ['tools', 'llm']
export const ROUTE = '/show-hn-digest/run'

/** The only control the plan gives the screen; it appears on a post whose summary failed. */
export const ACTIONS = ['Retry']

export const DIGEST_SIZE = 20
export const SUMMARY_CONCURRENCY = 3
export const OPEN_ACTION = "Open today's digest"
export const SUMMARISE_ACTION = 'Summarise one'
export const SUMMARY_UNAVAILABLE = 'Summary unavailable'

/**
 * Settings that exist only to make failure and refusal reproducible in a trial. They are never a
 * way to use the app: both are empty by default, so the Harness's selected model writes every
 * missing summary for real.
 */
export const Config = Schema.object({
  trialFailSummaryOnceFor: Schema.string().default('').description('For trials only: comma-separated Show HN post ids whose next summary attempt fails once, before calling the model. Leave empty in normal use.'),
  trialRefuseSummaryFor: Schema.string().default('').description('For trials only: comma-separated Show HN post ids, or *, whose summary generation is always refused before calling the model. Saved summaries are still shown. Leave empty in normal use.'),
  trialRefuseAfterFirstFor: Schema.string().default('').description('For trials only: comma-separated Show HN post ids, or *, for which the model is refused if a summary is ever requested again after this run has already written and saved one. Saved summaries are still shown. Leave empty in normal use.'),
})

/** The summaries this app owns. Version rises when the stored shape changes. */
export const digestDomain = defineDomain({
  name: 'show_hn_digest',
  version: 1,
  tables: {
    summaries: domainTable(z.object({
      postId: z.number(),
      title: z.string(),
      lines: z.array(z.string()),
      createdAt: z.string(),
    })),
  },
})

// ---------------------------------------------------------------------------
// The day, the ranking, and the fields the screen and the tool both show.
// ---------------------------------------------------------------------------

/** The local calendar day `now` falls in: [local midnight, next local midnight). */
export function localDayBounds(now = new Date()) {
  const year = now.getFullYear()
  const month = now.getMonth()
  const date = now.getDate()
  return {
    start: new Date(year, month, date).getTime(),
    end: new Date(year, month, date + 1).getTime(),
  }
}

/** True when the story's Unix-seconds posting time falls on today's local calendar day. */
export function isFromToday(item, now = new Date()) {
  if (!item || typeof item.time !== 'number' || !Number.isFinite(item.time)) return false
  const { start, end } = localDayBounds(now)
  const posting = item.time * 1000
  return posting >= start && posting < end
}

/** A live Show HN story that can be ranked and summarised. */
export function isEligible(item) {
  return item !== null && typeof item === 'object'
    && item.type === 'story'
    && item.dead !== true
    && item.deleted !== true
    && Number.isInteger(item.id)
    && typeof item.title === 'string'
    && item.title.trim() !== ''
}

export function discussionUrl(id) {
  return `https://news.ycombinator.com/item?id=${id}`
}

const whole = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0)

/**
 * Today's top 20 Show HN stories, best first. Only live stories posted today (local calendar day)
 * take part; the score is the points, descendants the comment count. Ties keep Hacker News's
 * newest-first list order. A story without a url links to its Hacker News discussion.
 */
export function rankToday(stories, now = new Date()) {
  if (!Array.isArray(stories)) throw new Error('Hacker News did not give a list of stories.')
  const today = stories
    .map((item, order) => ({ item, order }))
    .filter(({ item }) => isEligible(item) && isFromToday(item, now))
    .map(({ item, order }) => ({
      item,
      order,
      points: whole(item.score),
      comments: whole(item.descendants),
    }))
  today.sort((a, b) => b.points - a.points || a.order - b.order)
  return today.slice(0, DIGEST_SIZE).map(({ item, points, comments }, index) => ({
    id: item.id,
    rank: index + 1,
    title: item.title.trim(),
    points,
    comments,
    link: typeof item.url === 'string' && item.url.trim() ? item.url.trim() : discussionUrl(item.id),
    discussion: discussionUrl(item.id),
    // Used only to write the summary; never sent to the screen.
    text: typeof item.text === 'string' ? item.text : '',
  }))
}

export function formatCount(count) {
  return `${count} ${count === 1 ? 'post' : 'posts'}`
}

function publicPost(post) {
  return {
    id: post.id,
    rank: post.rank,
    title: post.title,
    points: post.points,
    comments: post.comments,
    link: post.link,
    discussion: post.discussion,
  }
}

// ---------------------------------------------------------------------------
// The two-line summary: prompt, call, check.
// ---------------------------------------------------------------------------

export const SUMMARY_SYSTEM_PROMPT = [
  'You write two-line summaries of Show HN posts for a daily technology digest.',
  'Reply with exactly two lines of plain text and nothing else: no heading, bullets, numbering, labels, quotation marks, markdown or blank lines.',
  'Each line is one short, clear sentence. Use only the title, link and post text given; do not invent features, numbers or claims.',
].join(' ')

/** Turn HN's simple HTML post text into readable plain text for the model. */
export function plainText(html, limit = 1800) {
  if (typeof html !== 'string' || !html.trim()) return ''
  const text = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|blockquote|pre|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text
}

/** The user message for one post. */
export function summaryPrompt(post) {
  let host = ''
  try { host = new URL(post.link).hostname } catch { /* the title and text still stand */ }
  const details = []
  if (host && post.link !== post.discussion) details.push(`Link: ${post.link}`)
  const text = plainText(post.text)
  if (text) details.push(`Post text: ${text}`)
  return [
    'Show HN post:',
    `Title: ${post.title}`,
    ...details,
    '',
    'Write the summary as two short sentences on two separate lines.',
    'The first line says what the project is. The second line says what it does or why someone might find it useful.',
    'Base it only on what is given above. Output only those two lines.',
  ].join('\n')
}

/**
 * The model's answer as exactly two non-empty lines, or null when it is not two lines.
 * Blank lines around or between them, a surrounding code fence, and simple bullet or number
 * prefixes are tolerated; the words themselves are left as the model wrote them.
 */
export function summaryLinesFrom(answer) {
  if (typeof answer !== 'string') return null
  let raw = answer.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!raw) return null
  if (raw.startsWith('```')) {
    raw = raw.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '').trim()
  }
  let lines = raw.split('\n').map(line => line.trim()).filter(Boolean)
    .map(line => line.replace(/^(?:[-*•]|\d+[.)])(?:\s+|$)/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim())
    .filter(Boolean)
  // Models occasionally put both requested sentences on one line. That is still a two-sentence
  // summary: split it only when the whole answer is one line of exactly two sentences.
  if (lines.length === 1) {
    const sentences = lines[0].split(/(?<=[.!?])["')\]]*\s+/).map(part => part.trim()).filter(Boolean)
    if (sentences.length === 2 && sentences.every(part => /[.!?]["')\]]*$/.test(part))) lines = sentences
  }
  if (lines.length !== 2) return null
  return lines
}

const reasonText = error => String(error?.message ?? error ?? 'Unknown failure.').trim() || 'Unknown failure.'

/**
 * Ask the Harness's selected model for one post's two-line summary. One streamed call, read to
 * its finish chunk; no maxTokens or temperature, and no retry loop around an empty answer.
 */
export async function askForSummary(runtime, post) {
  const ctx = runtime.ctx
  const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.()
  if (!selection) throw new Error('No model is selected in the Harness.')
  if (!ctx.llm || typeof ctx.llm.stream !== 'function') throw new Error('The Harness model service is not available.')
  let text = ''
  let finish
  for await (const chunk of ctx.llm.stream({
    provider: selection.provider,
    model: selection.model,
    system: SUMMARY_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: summaryPrompt(post) }] }],
  })) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind === 'error') {
    const detail = finish.failure?.message ?? finish.error?.message
    throw new Error(detail ? `The model could not write this summary: ${detail}` : 'The model could not write this summary.')
  }
  if (finish?.kind !== 'stop') throw new Error(`The model stopped early (${finish?.kind ?? 'no finish'}).`)
  if (!text.trim()) throw new Error('The model gave no answer.')
  const lines = summaryLinesFrom(text)
  if (!lines) throw new Error(`The model did not answer with exactly two lines: ${JSON.stringify(text.trim().slice(0, 240))}`)
  return { lines, provider: selection.provider, model: selection.model }
}

// ---------------------------------------------------------------------------
// The runtime one mounted app owns: storage handle, connector, in-flight work.
// ---------------------------------------------------------------------------

function parseIds(value) {
  const ids = new Set()
  for (const part of String(value ?? '').split(/[,\s]+/)) {
    const id = Number(part)
    if (Number.isInteger(id) && id > 0) ids.add(id)
  }
  return ids
}

export function createRuntime(ctx, config = Config({})) {
  const refuseRaw = typeof config?.trialRefuseSummaryFor === 'string' ? config.trialRefuseSummaryFor.trim() : ''
  return {
    ctx,
    opening: Promise.resolve(),
    domain: undefined,
    storageError: undefined,
    source: undefined,
    posts: new Map(),
    inFlight: new Map(),
    failOnce: parseIds(config?.trialFailSummaryOnceFor),
    refuse: parseIds(config?.trialRefuseSummaryFor),
    refuseAll: refuseRaw === '*',
    refuseAgain: parseIds(config?.trialRefuseAfterFirstFor),
    refuseAgainAll: typeof config?.trialRefuseAfterFirstFor === 'string' && config.trialRefuseAfterFirstFor.trim() === '*',
    generated: new Set(),
  }
}

let activeRuntime

function requireRuntime(runtime) {
  if (!runtime) throw new Error('Show HN Digest is not running.')
  return runtime
}

async function storageSettled(runtime) {
  await runtime.opening
}

function storageFailure(runtime) {
  const detail = runtime.storageError?.message
  return new Error(`Summaries cannot be saved because the Harness's storage is not available${detail ? ` (${detail})` : ''}. Try again in a moment.`)
}

/** The saved summary for a post id from the opened domain, or null. Synchronous. */
export function savedSummary(runtime, id) {
  if (!runtime.domain) return null
  const record = runtime.domain.table('summaries').get(String(id))
  if (!record) return null
  const lines = summaryLinesFrom(Array.isArray(record.lines) ? record.lines.join('\n') : '')
  return lines
}

async function persistSummary(runtime, post, lines) {
  if (!runtime.domain) throw storageFailure(runtime)
  try {
    await runtime.domain.table('summaries').put(String(post.id), {
      postId: post.id,
      title: post.title,
      lines,
      createdAt: new Date().toISOString(),
    })
  } catch (error) {
    throw new Error(`The summary was written but could not be saved (${reasonText(error)}). Try again in a moment.`)
  }
}

/** Write one missing summary with the Harness's model and save it. May throw with the reason. */
async function generateAndSave(runtime, post) {
  await storageSettled(runtime)
  if (runtime.refuseAll || runtime.refuse.has(post.id)) {
    throw new Error('The model is unavailable for this post right now (simulated failure for a trial).')
  }
  if (runtime.failOnce.has(post.id)) {
    runtime.failOnce.delete(post.id)
    throw new Error('The model did not answer this time (simulated failure for a trial).')
  }
  if (runtime.generated.has(post.id) && (runtime.refuseAgainAll || runtime.refuseAgain.has(post.id))) {
    throw new Error('The model is unavailable for a summary that was already written and saved (simulated failure for a trial).')
  }
  if (!runtime.domain) throw storageFailure(runtime)
  const { lines } = await askForSummary(runtime, post)
  await persistSummary(runtime, post, lines)
  runtime.generated.add(post.id)
  return lines
}

/**
 * The summary state of one post: ready with its two saved lines, or failed with the reason.
 * Saved summaries are returned without calling the model. Two callers asking for the same missing
 * post share one call. Never throws for a summary failure: the list stays and this post says why.
 */
export async function summarisePostState(runtime, post) {
  try {
    await storageSettled(runtime)
    const saved = savedSummary(runtime, post.id)
    if (saved) return { status: 'ready', lines: saved }
    let pending = runtime.inFlight.get(post.id)
    if (!pending) {
      pending = (async () => {
        try {
          const lines = await generateAndSave(runtime, post)
          return { status: 'ready', lines }
        } finally {
          runtime.inFlight.delete(post.id)
        }
      })()
      runtime.inFlight.set(post.id, pending)
    }
    return await pending
  } catch (error) {
    return { status: 'failed', reason: reasonText(error) }
  }
}

// ---------------------------------------------------------------------------
// Reading the digest, generating missing summaries, and the one operation.
// ---------------------------------------------------------------------------

function sourceOf(runtime) {
  const source = runtime.source ?? runtime.ctx?.get?.('hackerNews')
  if (!source || typeof source.showStories !== 'function') {
    throw new Error('The Hacker News connector is not installed or not enabled. Install the hacker-news connector, then try again.')
  }
  return source
}

/** Read the Show HN list through the connector and keep today's top 20 for this mount. */
async function loadToday(runtime, now = new Date()) {
  const stories = await sourceOf(runtime).showStories()
  const ranked = rankToday(stories, now)
  runtime.posts = new Map(ranked.map(post => [post.id, post]))
  return ranked
}

async function mapPool(items, limit, work) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      results[index] = await work(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** What the screen asks for when it opens: the ranked list at once, with saved summaries only. */
export async function openDigest(runtime) {
  await storageSettled(runtime)
  const ranked = await loadToday(runtime)
  const posts = ranked.map(post => {
    const saved = savedSummary(runtime, post.id)
    return { ...publicPost(post), summary: saved ? { status: 'ready', lines: saved } : { status: 'pending' } }
  })
  return { summary: formatCount(posts.length), count: posts.length, posts }
}

/** Retry or write one post's summary, found in the digest this mount loaded. */
export async function summariseOne(runtime, postId) {
  const id = typeof postId === 'string' && postId.trim() !== '' ? Number(postId) : postId
  if (!Number.isInteger(id) || id <= 0) throw new Error('A post id must be a positive whole number.')
  await storageSettled(runtime)
  let post = runtime.posts.get(id)
  if (!post) {
    // The host may have restarted between the list and a retry: read today's digest again.
    const ranked = await loadToday(runtime)
    post = runtime.posts.get(id) ?? ranked.find(item => item.id === id)
  }
  if (!post) throw new Error('That post is not in today\'s top 20 anymore.')
  const summary = await summarisePostState(runtime, post)
  return { id: post.id, summary }
}

/** The whole digest, with a two-line summary for every post: missing ones are written now. */
export async function fullDigest(runtime) {
  await storageSettled(runtime)
  const ranked = await loadToday(runtime)
  const summaries = await mapPool(ranked, SUMMARY_CONCURRENCY, post => summarisePostState(runtime, post))
  const posts = ranked.map((post, index) => ({ ...publicPost(post), summary: summaries[index] }))
  const failed = summaries.filter(summary => summary.status === 'failed').length
  return {
    summary: formatCount(posts.length),
    count: posts.length,
    ready: posts.length - failed,
    failed,
    posts,
  }
}

/**
 * The app's one operation. No action (or `digest`) is the agent's whole digest with summaries;
 * `Open today's digest` gives the screen the list with saved summaries only; `Summarise one`
 * (also how a Retry press arrives) writes or retries just that post.
 */
export async function run(input = {}, runtime = activeRuntime) {
  const app = requireRuntime(runtime)
  const action = input?.action
  if (action === undefined || action === 'digest') return fullDigest(app)
  if (action === OPEN_ACTION) return openDigest(app)
  if (action === SUMMARISE_ACTION || ACTIONS.includes(action)) return summariseOne(app, input?.postId)
  throw new Error(`"${action}" is not one of ${[...ACTIONS, OPEN_ACTION, SUMMARISE_ACTION].join(', ')}`)
}

const pointsText = count => `${count} ${count === 1 ? 'point' : 'points'}`
const commentsText = count => `${count} ${count === 1 ? 'comment' : 'comments'}`

/** The text the agent reads: the count, then every post best first with its fields and summary. */
export function agentText(result) {
  const lines = [result.summary]
  for (const post of result.posts ?? []) {
    lines.push('', `${post.rank}. ${post.title} — ${pointsText(post.points)} — ${commentsText(post.comments)}`)
    lines.push(`Link: ${post.link}`)
    lines.push(`Hacker News discussion: ${post.discussion}`)
    if (post.summary?.status === 'ready') {
      lines.push('Summary:')
      for (const line of post.summary.lines) lines.push(`  ${line}`)
    } else if (post.summary?.status === 'failed') {
      lines.push(`${SUMMARY_UNAVAILABLE}: ${post.summary.reason}`)
    } else {
      lines.push('Summary pending.')
    }
  }
  return lines.join('\n')
}

/** The route's handler: POST JSON, answer JSON. A failure carries its reason in words. */
export async function handle(req, res, runtime = activeRuntime) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    let body = ''
    for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) return reply(413, { error: 'the request is too large' }) }
    const sent = JSON.parse(body || '{}')
    reply(200, await run(sent, runtime))
  } catch (error) {
    reply(400, { error: reasonText(error) })
  }
}

export function apply(ctx, config = Config({})) {
  const runtime = createRuntime(ctx, config)
  activeRuntime = runtime

  // Storage is optional to loading: without it the list still shows and each summary says why it could not be saved.
  ctx.inject(['storageDomain'], scoped => {
    scoped.effect(() => {
      let live = true
      runtime.opening = scoped.storageDomain.open(digestDomain).then(opened => {
        if (live) runtime.domain = opened
        else opened.close()
      }).catch(error => { runtime.storageError = error })
      return () => { live = false; runtime.domain?.close(); runtime.domain = undefined }
    }, 'show-hn-digest.storage')
  })

  // The tool exists while the Hacker News connector's service does; both tools share one connector.
  ctx.inject(['hackerNews'], scoped => {
    scoped.effect(() => {
      runtime.source = scoped.hackerNews
      const dispose = scoped.tools.register(defineTool({
        name: 'show_hn_digest',
        description: "Today's top 20 Show HN posts from Hacker News, best first by points, each with its title, points, comment count, link and a two-line summary written by the Harness's own model. Saved summaries are reused; missing ones are written now, and a failed summary leaves its post listed with the reason. The same digest the Show HN Digest app shows.",
        parameters: {},
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              summary: { type: 'string' },
              count: { type: 'integer' },
              ready: { type: 'integer' },
              failed: { type: 'integer' },
              posts: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          },
          render: (_args, value) => [{ type: 'text', text: agentText(value) }],
        },
        async execute() {
          return fullDigest(runtime)
        },
      }))
      return () => { runtime.source = undefined; dispose?.() }
    }, 'show-hn-digest.tool')
  })

  // dsh's web server serves the Apps page and this route from one origin.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, runtime) }), 'show-hn-digest.route')
  })
}
