/**
 * Inventory: see every part in the Stock table of an Airtable base, with how many parts are
 * shown and how many are out of stock, optionally narrowed to parts that are not done.
 *
 * The host half of an app. One operation, two callers: the screen (client.js) calls it through
 * the route below, and the agent through the tool, so both always agree. The records come from
 * the Airtable connector's service; this app never talks to Airtable or reads its token.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'inventory'
export const inject = ['tools']
export const ROUTE = '/inventory/run'

/** The one button the plan gives the screen. */
export const ACTIONS = ['Only unfinished']

export const NO_CONNECTOR = 'Inventory needs the Airtable connector. Open Plugins and make sure Airtable is installed and enabled.'
export const EMPTY_NOTICE = 'No parts to show.'

/** Plain digits, no thousands separator: 137 parts, 1 part, 0 parts. */
export function countLabel(count) {
  return String(count) + ' ' + (count === 1 ? 'part' : 'parts')
}

/** Airtable omits empty fields, so a missing, null or blank Quantity counts as zero. */
export function parseQuantity(value, label = 'a part') {
  if (value === undefined || value === null) return 0
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
  } else if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return 0
    const number = Number(text)
    if (Number.isFinite(number)) return number
  }
  throw new Error(`Airtable returned a Quantity Inventory could not read for ${label}. Use a finite number for Quantity, or leave it empty to count it as 0.`)
}

function parseName(value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  throw new Error('Airtable returned a Name Inventory could not read. Use text for the Name field.')
}

/** Fields matched by trimmed, case-insensitive name. Extra fields are ignored. */
function fieldMap(fields) {
  const map = new Map()
  for (const [key, value] of Object.entries(fields)) {
    const normalized = key.trim().toLowerCase()
    if (!map.has(normalized)) map.set(normalized, value)
  }
  return map
}

/**
 * The app's work. `input.source` is the Airtable connector's service (or a stand-in in tests).
 * Returns the shown-row count, out-of-stock count and rows, or throws with a readable reason.
 * A failure returns no rows and no counts.
 */
export async function run(input = {}) {
  const onlyUnfinished = input.onlyUnfinished ?? false
  if (typeof onlyUnfinished !== 'boolean') throw new Error('onlyUnfinished must be true or false.')
  const source = input.source
  if (!source || typeof source.listStockRecords !== 'function') throw new Error(NO_CONNECTOR)

  const stock = await source.listStockRecords()
  if (!stock || !Array.isArray(stock.records)) throw new Error('Airtable returned a stock list Inventory could not read.')

  // Normalize every record first, so one unreadable row rejects the whole answer.
  const all = stock.records.map((record, at) => {
    if (!record || typeof record !== 'object' || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) {
      throw new Error('Airtable returned a Stock record Inventory could not read: every record needs a fields object.')
    }
    const fields = fieldMap(record.fields)
    const Name = parseName(fields.get('name'))
    const label = Name ? `"${Name}"` : `record ${typeof record.id === 'string' ? record.id : at + 1}`
    const Quantity = parseQuantity(fields.get('quantity'), label)
    // Airtable omits an unticked checkbox, so only an explicit true is done.
    const done = fields.get('done') === true
    return { Name, Quantity, Done: done ? 'Done' : 'Not done', done }
  })

  // Narrow first, then count what is shown: both figures describe the rows on screen.
  const shown = onlyUnfinished ? all.filter(row => !row.done) : all
  const rows = shown.map(({ Name, Quantity, Done }) => ({ Name, Quantity, Done }))
  const outOfStock = rows.filter(row => row.Quantity === 0).length
  return { summary: countLabel(rows.length), outOfStock: outOfStock + ' out of stock', rows }
}

/** The tool's readable answer: both counts and every shown row's three columns. */
export function formatResult(value) {
  const lines = [String(value?.summary ?? ''), String(value?.outOfStock ?? '')]
  const rows = Array.isArray(value?.rows) ? value.rows : []
  if (rows.length === 0) lines.push(EMPTY_NOTICE)
  for (const row of rows) lines.push(`${row.Name} | ${row.Quantity} | ${row.Done}`)
  return lines.join('\n')
}

/** The route's handler for one source of stock. Node's request and response; failures give only their reason. */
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
      try { sent = JSON.parse(body || '{}') } catch { return reply(400, { error: 'Inventory could not read that request. Try again.' }) }
      if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return reply(400, { error: 'Inventory could not read that request. Try again.' })
      reply(200, await run({ ...sent, source }))
    } catch (error) {
      // A failure answers only with the reason: the screen clears its rows and counts.
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx) {
  // The tool and route exist while the Airtable connector's service is mounted. Asking for it
  // this way lets the app itself still load (and say what is missing) when the connector is absent.
  ctx.inject(['airtable'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'inventory_run',
      description: 'Read every record in the Stock table of the connected Airtable base through the Airtable connector and list each part\'s Name, Quantity and whether it is Done or Not done. Returns the count of shown rows as "parts" or "part", how many shown rows have Quantity 0 as "out of stock", and the rows. Optionally onlyUnfinished keeps just rows whose Done is not true. Read-only.',
      parameters: {
        onlyUnfinished: { type: 'boolean', description: 'When true, show only parts that are not done and count only those rows. Leave out or false for every part.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            summary: { type: 'string' },
            outOfStock: { type: 'string' },
            rows: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  Name: { type: 'string' },
                  Quantity: { type: 'number' },
                  Done: { type: 'string' },
                },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: formatResult(value) }],
      },
      async execute(args) {
        return run({ ...args, source: scoped.airtable })
      },
    })), 'inventory.tool')
  })

  ctx.inject(['airtable', 'webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: createHandler(scoped.airtable) }), 'inventory.route')
  })
}
