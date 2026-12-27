/**
 * Release Notes: List every page in a Confluence space and publish a titled page with a Release Notes paragraph.
 *
 * The host half of an app. One operation, `run`, has two callers: the screen (client.js) calls it
 * through the route below, and the agent through the tool. The app never talks to Confluence or
 * reads a credential itself: it asks the confluence connector's service, whose operations the
 * connector's own tools also call.
 *
 *   list     asks the connector for every visible page in its configured space; returns the count
 *            label ("1 page" or "12 pages") and rows with each page's title and web link.
 *   Publish  asks the connector to publish a page with the Title field's title and its fixed
 *            storage-format paragraph, then refreshes the list so the new page appears.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'release-notes'
export const inject = ['tools']
export const ROUTE = '/release-notes/run'

/** The button the plan gives the screen. Reading the list is the screen's own opening operation. */
export const ACTIONS = ['Publish']
export const READ_ACTION = 'list'

export const MISSING_CONNECTOR = 'Release Notes needs the Confluence connector. Install and enable Confluence under Plugins, then try again.'

/** "1 page" for one, "0 pages" or "12 pages" otherwise. */
export function countLabel(count) {
  return `${count} ${count === 1 ? 'page' : 'pages'}`
}

function connectorOf(source) {
  if (!source || typeof source.listPages !== 'function' || typeof source.createPage !== 'function') throw new Error(MISSING_CONNECTOR)
  return source
}

function answerFrom(result, summary = countLabel(result.count), warning = '') {
  const pages = Array.isArray(result?.pages) ? result.pages : []
  const count = pages.length
  const rows = pages.map(page => ({ id: String(page.id ?? ''), title: String(page.title ?? ''), link: String(page.link ?? '') }))
  return { summary, count, countLabel: countLabel(count), rows, warning }
}

/**
 * The app's work. `input.action` is "list" (read the pages) or "Publish" (publish input.title,
 * then read the pages again); with no action, a title means Publish and an empty input means list.
 * `source` is the confluence connector's service: listPages() and createPage(title).
 */
export async function run(input = {}, source) {
  const connector = connectorOf(source)
  const givenAction = typeof input?.action === 'string' ? input.action.trim() : ''
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  // No action: an empty input lists; a title field (even blank, which is an error) asks to publish.
  const titleGiven = input !== null && typeof input === 'object' && input.title !== undefined
  let action
  if (!givenAction) action = titleGiven ? 'Publish' : READ_ACTION
  else if (givenAction.toLowerCase() === READ_ACTION) action = READ_ACTION
  else if (givenAction.toLowerCase() === 'publish') action = 'Publish'
  else throw new Error(`"${givenAction}" is not one of ${READ_ACTION}, ${ACTIONS.join(', ')}`)

  if (action === READ_ACTION) return answerFrom(await connector.listPages())

  if (!title) throw new Error('A page title is required before publishing. Type a title in the Title field and press Publish again.')
  const created = await connector.createPage(title)
  const published = String(created?.message || `Published ${created?.title || title}`)
  try {
    const refreshed = await connector.listPages()
    return answerFrom(refreshed, published)
  } catch (problem) {
    // The page exists even if the list could not be read back. Say so rather than reporting failure.
    const why = String(problem?.message ?? problem)
    return { summary: published, count: 0, countLabel: '', rows: [], warning: `The page was published, but the page list could not be refreshed: ${why}` }
  }
}

/**
 * The route's handler: Node's request and response. `sourceOrGetter` is the connector's service,
 * or a function returning it at request time (so a missing connector is reported in words).
 * A failure is answered with its reason, which the screen shows.
 */
export function handle(sourceOrGetter) {
  const sourceNow = typeof sourceOrGetter === 'function' ? sourceOrGetter : () => sourceOrGetter
  return async function route(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      if (req.method !== 'POST') return reply(405, { error: 'use POST' })
      // dsh-apps request reader v2
      const parts = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (received > 2_000_000) return reply(413, { error: 'the request is too large' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      let sent
      try { sent = JSON.parse(body || '{}') } catch { return reply(400, { error: 'The request was not valid JSON.' }) }
      const answer = await run({ ...sent }, sourceNow())
      reply(200, answer)
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 400
      reply(status, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx) {
  // The route is registered whenever dsh has a web server. It looks the connector's service up on
  // each request, so without the connector the screen still opens and explains what is missing.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: handle(() => ctx.get?.('confluence')) }), 'release-notes.route')
  })

  // The tool exists only while the connector's service does; cordis removes it with the connector.
  ctx.inject(['confluence'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'release_notes_run',
      description: 'List every page in the Confluence space configured for the Release Notes connector, with the count and each page\'s title and web link, or publish a new page titled with the given title. Publishing creates the page in Confluence as a published page whose body is the single storage-format XHTML paragraph <p>Drafted by Release Notes</p>, then refreshes the list; its summary reads Published followed by the title. Use action "list" (or omit both action and title) to list, and action "Publish" with a title to publish. This is the same operation as the Release Notes app screen.',
      parameters: {
        action: { type: 'string', description: 'Which operation to do: "list" reads the pages and their count; "Publish" publishes the given title and refreshes the list. If omitted, supplying a title means Publish (a blank title is refused in words), while omitting both action and title means list.' },
        title: { type: 'string', description: 'Title of the page to publish when action is "Publish". Not needed for "list".' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            summary: { type: 'string' },
            count: { type: 'integer' },
            countLabel: { type: 'string' },
            rows: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, title: { type: 'string' }, link: { type: 'string' } } } },
            warning: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: [value.summary, ...(value.rows || []).map(row => `- ${row.title} — ${row.link}`), value.warning || ''].filter(Boolean).join('\n') }],
      },
      async execute(args) {
        return run({ ...args }, scoped.confluence)
      },
    })), 'release-notes.tool')
  })
}
