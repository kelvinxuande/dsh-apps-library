/**
 * Restock: see every product in a Shopify store with its in-stock quantity, and narrow the rows
 * to the products whose stock is strictly below a level the user chooses.
 *
 * The host half of an app. One operation, two callers: the screen (client.js) calls it through
 * the route below, and the agent through the tool, so both always agree. The product list comes
 * from the Shopify connector's service; this app never talks to Shopify or reads its token.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'restock'
export const inject = ['tools']
export const ROUTE = '/restock/run'

/** The button the plan gives the screen. Auto-loading on open uses the same operation. */
export const ACTIONS = ['Apply']

export const NO_CONNECTOR = 'Restock needs the Shopify connector. Open Plugins and make sure Shopify is installed and enabled.'
export const EMPTY_BELOW = 'No products are below this level.'

/**
 * Read the Below field. Empty means no level was given. A level is a finite, non-negative number
 * (whole or decimal); the shop's stock is compared strictly below it. Returns null for no level.
 */
export function parseBelow(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Enter a finite number for Below, such as 20.')
    if (value < 0) throw new Error('Enter zero or a positive number for Below.')
    return value
  }
  if (typeof value !== 'string') throw new Error('Enter a number for Below, such as 20.')
  const text = value.trim()
  if (!text) return null
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    throw new Error('Enter a number for Below, such as 20 or 2.5. Do not include units or commas.')
  }
  const level = Number(text)
  if (!Number.isFinite(level)) throw new Error('Enter a smaller number for Below.')
  if (level < 0) throw new Error('Enter zero or a positive number for Below.')
  return level
}

/** Plain digits, no thousands separator: 1001 products, 1 product, 0 products. */
export function countLabel(count) {
  return String(count) + ' ' + (count === 1 ? 'product' : 'products')
}

/**
 * The app's work. `input.source` is the Shopify connector's service (or a stand-in in tests).
 * Returns the count and rows the screen shows, or throws with a readable reason. A failure
 * returns no rows and no count.
 */
export async function run(input = {}) {
  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  // Check the typed level before spending a call on Shopify.
  const below = parseBelow(input.below)
  const source = input.source
  if (!source || typeof source.listProducts !== 'function') throw new Error(NO_CONNECTOR)

  const catalog = await source.listProducts()
  if (!catalog || !Array.isArray(catalog.products)) throw new Error('Shopify returned a product list Restock could not read.')

  const rows = []
  for (const product of catalog.products) {
    if (!product || typeof product.title !== 'string' || !Number.isInteger(product.inStock)) {
      throw new Error('Shopify returned a product Restock could not read: every product needs a title and a whole-number stock quantity.')
    }
    if (below !== null && !(product.inStock < below)) continue
    rows.push({ Title: product.title, 'In stock': product.inStock })
  }

  const answer = { summary: countLabel(rows.length), rows }
  if (rows.length === 0) answer.notice = EMPTY_BELOW
  return answer
}

/** The tool's readable answer: the same count, rows and empty notice as the screen. */
export function formatResult(value) {
  const lines = [String(value?.summary ?? '')]
  if (value?.notice) lines.push(value.notice)
  for (const row of value?.rows ?? []) lines.push(`${row.Title} | ${row['In stock']} in stock`)
  return lines.join('\n')
}

/** The route's handler for one source of products. Node's request and response; failures give their reason. */
export function createHandler(source) {
  return async function handle(req, res) {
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
      try { sent = JSON.parse(body || '{}') } catch { return reply(400, { error: 'Restock could not read that request. Try again.' }) }
      if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Restock could not read that request. Try again.' })
      reply(200, await run({ ...sent, source }))
    } catch (error) {
      // A failure answers only with the reason: the screen clears its rows and count.
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx) {
  // The tool exists while the Shopify connector's service is mounted. Asking for it this way lets
  // the app itself still load (and say what is missing) when the connector is not installed.
  ctx.inject(['shopify'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'restock_run',
      description: 'List every product in the connected Shopify store with its title and in-stock quantity, optionally only those whose stock is strictly below a level. Reads all pages through the Shopify connector; no changes are made. Returns the plain-digit count and matching rows.',
      parameters: {
        below: { type: 'string', description: 'Optional stock level. Only products with fewer than this many items in stock are returned. Leave empty for every product.' },
        action: { type: 'string', description: 'Which button\'s work to do: Apply.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            summary: { type: 'string' },
            rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
            notice: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: formatResult(value) }],
      },
      async execute(args) {
        return run({ ...args, source: scoped.shopify })
      },
    })), 'restock.tool')
  })

  ctx.inject(['shopify', 'webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: createHandler(scoped.shopify) }), 'restock.route')
  })
}
