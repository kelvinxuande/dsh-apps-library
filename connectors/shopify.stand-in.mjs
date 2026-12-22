// Local stand-in for a Shopify store's Admin GraphQL endpoint. It lives beside the bundles,
// never inside one, and is reached only by a trial's baseUrl setting.
//
// Environment:
//   SHOPIFY_STANDIN_PORT       listen port (default 43120)
//   SHOPIFY_STANDIN_MODE       "full" (default) or "throttle"
//   SHOPIFY_STANDIN_TOKEN      the one Admin API access token accepted (default below)
//   SHOPIFY_STANDIN_LOG        request log path (default $TMPDIR/shopify.stand-in.log)
//   SHOPIFY_STANDIN_START      starting points for throttle mode (default 0)
//
// The cost bucket models Shopify's documented Standard plan for an app and store:
// maximumAvailable 2000 points and restoreRate 100 points/second. The model query
// products(first: N, after: $cursor) requesting nodes id/title/totalInventory and
// pageInfo hasNextPage/endCursor has requestedQueryCost N + 2 and charges that actual cost.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const PORT = Number(process.env.SHOPIFY_STANDIN_PORT || 43120)
const MODE = process.env.SHOPIFY_STANDIN_MODE || 'full'
const TEST_TOKEN = process.env.SHOPIFY_STANDIN_TOKEN || 'shpat_standin_read_products_2f7c9a'
const LOG = process.env.SHOPIFY_STANDIN_LOG || path.join(process.env.TMPDIR || os.tmpdir(), 'shopify.stand-in.log')
const START = Number.isFinite(Number(process.env.SHOPIFY_STANDIN_START)) ? Number(process.env.SHOPIFY_STANDIN_START) : 0
const MAXIMUM = 2000
const RESTORE_RATE = 100
const API_PATH = '/admin/api/2026-10/graphql.json'
const TOTAL = 1001

// ---------- deterministic fixture ----------
const ADJECTIVES = ['Alpine', 'Basalt', 'Cedar', 'Dune', 'Ember', 'Fjord', 'Granite', 'Harbor', 'Juniper', 'Linden', 'Meadow', 'Nordic', 'Orchard', 'Pebble', 'Quartz', 'Rowan', 'Saffron', 'Tundra', 'Umber', 'Willow', 'Yarrow', 'Zephyr', 'Cobalt', 'Hazel']
const MATERIALS = ['Canvas', 'Linen', 'Copper', 'Oak', 'Waxed', 'Ribbed', 'Merino', 'Ceramic', 'Bamboo', 'Cork', 'Slate', 'Cotton']
const ITEMS = ['Backpack', 'Apron', 'Lantern', 'Throw', 'Bottle', 'Satchel', 'Mug', 'Candle', 'Notebook', 'Cushion', 'Pouch', 'Kettle']

/** The fixture: 1001 unique products. The last one has zero stock; stock rises and falls by a fixed cycle. */
export const FIXTURE = Array.from({ length: TOTAL }, (_, k) => {
  const i = k + 1
  const adjective = ADJECTIVES[(i * 7 + Math.floor(i / 12)) % ADJECTIVES.length]
  const material = MATERIALS[(i * 5 + Math.floor(i / 24)) % MATERIALS.length]
  const item = ITEMS[(i * 11 + Math.floor(i / 36)) % ITEMS.length]
  return {
    id: 'gid://shopify/Product/' + (100000 + k),
    title: `${adjective} ${material} ${item} ${String(i).padStart(4, '0')}`,
    totalInventory: i === TOTAL ? 0 : 1 + ((i * 73) % 480),
  }
})

const encodeCursor = offset => Buffer.from('restock-cursor:' + offset, 'utf8').toString('base64url')
const decodeCursor = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null
  const text = Buffer.from(value, 'base64url').toString('utf8')
  const match = /^restock-cursor:(\d+)$/.exec(text)
  return match ? Number(match[1]) : null
}

// ---------- cost bucket ----------
// Throttle mode is a depleted store: the refill clock starts when the first request arrives,
// so waiting for the server to start or for a trial to launch cannot silently refill the bucket.
const bucket = { available: MODE === 'throttle' ? START : MAXIMUM, at: null }
function refill() {
  const now = Date.now()
  if (bucket.at === null) bucket.at = now
  const elapsed = Math.max(0, now - bucket.at)
  bucket.available = Math.min(MAXIMUM, bucket.available + RESTORE_RATE * elapsed / 1000)
  bucket.at = now
  return bucket.available
}
function costObject(requested, actual) {
  return {
    requestedQueryCost: requested,
    actualQueryCost: actual,
    throttleStatus: {
      maximumAvailable: MAXIMUM,
      currentlyAvailable: Math.max(0, Math.floor(bucket.available)),
      restoreRate: RESTORE_RATE,
    },
  }
}

function appendLog(entry) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    fs.appendFileSync(LOG, JSON.stringify(entry) + '\n')
  } catch (error) {
    process.stderr.write('stand-in could not write its log: ' + error.message + '\n')
  }
}

function send(res, status, payload) {
  const text = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function errorBody(message, code, cost) {
  return {
    errors: [{ message, extensions: { code, ...(cost ? { cost } : {}) } }],
    extensions: { cost },
  }
}

const PORT_VALID = /\bproducts\s*\(\s*first\s*:\s*(\d+)\s*,\s*after\s*:\s*\$([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\{/

const server = http.createServer((req, res) => {
  const chunks = []
  let size = 0
  req.on('data', chunk => {
    size += chunk.length
    if (size <= 2_000_000) chunks.push(chunk)
  })
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let body = null
    try { body = JSON.parse(raw) } catch { /* recorded as null */ }
    const receivedToken = req.headers['x-shopify-access-token']
    const loggedHeaders = Object.fromEntries(Object.entries(req.headers).map(([key, value]) => [
      key,
      key.toLowerCase() === 'x-shopify-access-token' ? (value ? '[redacted]' : '[missing]') : value,
    ]))
    const entry = {
      time: new Date().toISOString(),
      mode: MODE,
      method: req.method,
      path: req.url,
      headers: loggedHeaders,
      body,
    }
    const finish = (status, payload, outcome) => {
      appendLog({ ...entry, status, outcome })
      send(res, status, payload)
    }

    try {
      if (req.method !== 'POST' || req.url !== API_PATH) {
        refill()
        return finish(404, { errors: [{ message: 'Not found' }], extensions: { cost: costObject(0, null) } }, 'not-found')
      }
      refill()
      if (typeof receivedToken !== 'string' || receivedToken !== TEST_TOKEN) {
        return finish(401, { errors: [{ message: 'Invalid API key or access token (unrecognized login or wrong password)' }], extensions: { cost: costObject(0, null) } }, 'unauthorized')
      }
      if (!body || typeof body !== 'object' || typeof body.query !== 'string') {
        return finish(400, errorBody('The request must be a JSON GraphQL request.', 'BAD_REQUEST', costObject(0, null)), 'bad-request')
      }

      const query = body.query
      const variables = body.variables && typeof body.variables === 'object' ? body.variables : {}
      const match = PORT_VALID.exec(query)
      if (!match) {
        return finish(200, errorBody('Only products(first: N, after: $cursor) is served by this stand-in.', 'BAD_QUERY', costObject(0, null)), 'bad-query')
      }
      const first = Number(match[1])
      const variableName = match[2]
      if (first < 1 || first > 250) {
        return finish(200, errorBody('The first argument must be between 1 and 250.', 'BAD_QUERY', costObject(0, null)), 'bad-query')
      }
      if (!Object.prototype.hasOwnProperty.call(variables, variableName)) {
        return finish(200, errorBody('The query variable $' + variableName + ' was not given.', 'BAD_QUERY', costObject(0, null)), 'bad-query')
      }
      const nodesMatch = /\bnodes\s*\{([^}]*)\}/.exec(query)
      const pageInfoMatch = /\bpageInfo\s*\{([^}]*)\}/.exec(query)
      const nodeFields = nodesMatch ? nodesMatch[1].trim().split(/[\s,]+/).filter(Boolean) : []
      const pageFields = pageInfoMatch ? pageInfoMatch[1].trim().split(/[\s,]+/).filter(Boolean) : []
      const allowedNodeFields = ['id', 'title', 'totalInventory']
      const allowedPageFields = ['hasNextPage', 'endCursor']
      if (!nodeFields.includes('title') || !nodeFields.includes('totalInventory') || nodeFields.some(f => !allowedNodeFields.includes(f)) || !pageFields.includes('hasNextPage') || !pageFields.includes('endCursor') || pageFields.some(f => !allowedPageFields.includes(f))) {
        return finish(200, errorBody('Select nodes { id title totalInventory } and pageInfo { hasNextPage endCursor }.', 'BAD_QUERY', costObject(0, null)), 'bad-query')
      }

      const requested = first + 2
      const cursor = variables[variableName]
      let start = 0
      if (cursor !== null && cursor !== undefined) {
        const decoded = decodeCursor(cursor)
        if (decoded === null || decoded < 0 || decoded > TOTAL || decoded % first !== 0) {
          return finish(200, errorBody('Invalid cursor for this page size.', 'INVALID_CURSOR', costObject(requested, null)), 'invalid-cursor')
        }
        start = decoded
      }

      const available = refill()
      if (available < requested) {
        const cost = costObject(requested, null)
        return finish(200, errorBody('You have exceeded the rate limit for the Admin API. Your query cost is ' + requested + ' points, and fewer are available. Retry after the bucket refills.', 'THROTTLED', cost), 'throttled')
      }
      bucket.available = available - requested

      const slice = FIXTURE.slice(start, Math.min(start + first, TOTAL))
      const next = start + slice.length
      const hasNextPage = next < TOTAL
      const nodes = slice.map(product => {
        const node = {}
        for (const field of nodeFields) node[field] = product[field]
        return node
      })
      const pageInfo = {}
      for (const field of pageFields) pageInfo[field] = field === 'hasNextPage' ? hasNextPage : (slice.length > 0 ? encodeCursor(next) : null)
      const cost = costObject(requested, requested)
      return finish(200, { data: { products: { nodes, pageInfo } }, extensions: { cost } }, 'ok')
    } catch (error) {
      process.stderr.write('stand-in error: ' + (error && error.stack ? error.stack : String(error)) + '\n')
      if (!res.headersSent) return finish(500, { errors: [{ message: 'Stand-in failed.' }], extensions: { cost: costObject(0, null) } }, 'stand-in-error')
    }
  })
})

server.listen(PORT, '127.0.0.1', () => {
  appendLog({ time: new Date().toISOString(), mode: MODE, event: 'listening', port: PORT, fixture: TOTAL })
  process.stdout.write(`Shopify stand-in (${MODE}) listening on http://127.0.0.1:${PORT}, ${TOTAL} products, cost model Standard ${MAXIMUM} points at ${RESTORE_RATE}/s\n`)
})
