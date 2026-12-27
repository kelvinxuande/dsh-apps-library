/**
 * Shopify: read every product's title and in-stock quantity from a store's Admin GraphQL API.
 *
 * The read is a single curated operation, shopify_list_products. It walks every page at
 * first: 250, follows Shopify's reported query cost, and waits out a THROTTLED error that
 * Shopify sends in an HTTP 200 body.
 *
 * The access token is kept in dsh's credential store (CREDENTIAL below), never in a file of
 * this bundle, never in the chat and never sent back to the page. Its form lives in client.js.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'shopify'
export const inject = ['tools']

/** The name the credential is stored under in dsh's credential store. */
export const CREDENTIAL = 'SHOPIFY_ACCESS_TOKEN'
export const ROUTE = '/shopify/credential'
/** The real Shopify store-host pattern. A store's own myshopify address replaces it. */
export const DEFAULT_BASE_URL = 'https://your-store.myshopify.com'
export const API_VERSION = '2026-10'
export const PAGE_SIZE = 250

/** A bounded number of tries for one page. Every try after a refusal waits first. */
export const MAX_THROTTLE_RETRIES = 12
export const MAX_TRANSIENT_RETRIES = 6
/** Do not send the next query until this much time past the reported refill point. */
export const PACING_SAFETY_MS = 100
/** Shopify recommends backing off about one second when the reported cost cannot show a wait. */
export const MIN_RETRY_DELAY_MS = 1000
/** A single Admin GraphQL query may request at most 1000 points; used only when no cost was reported yet. */
export const MAX_QUERY_COST = 1000

export const Config = Schema.object({
  accessToken: Schema.string().role('secret').default('').description('For a trial only: an Admin API access token given here is used in place of the saved one. Leave it empty in use and save the token in the Shopify form on the Plugins page.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Your Shopify store address, such as https://your-store.myshopify.com. Leave the default unless you are pointing at a test server.'),
})

/** The credential for one call: the trial's setting when given, else what the user saved. Undefined when there is none. */
export async function keyOf(ctx, config) {
  const given = String(config?.accessToken ?? '').trim()
  if (given) return given
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  return String(hit?.value ?? '').trim() || undefined
}

export const NO_TOKEN = 'No Shopify accessToken is saved. Open Plugins, choose Shopify, and save your Admin API access token (with read_products) in the form on its page.'
const REFUSED_ACCESS = 'Shopify refused the access token (HTTP 401). Check the accessToken setting for the Shopify connector under Plugins.'
const MISSING_SCOPE = 'Shopify denied access (HTTP 403, ACCESS_DENIED). The access token is missing the read_products scope. Check the accessToken setting for the Shopify connector under Plugins.'

/** The Admin GraphQL address for a store origin, store address, or a full test address. */
export function graphqlEndpoint(baseUrl = DEFAULT_BASE_URL) {
  const raw = String(baseUrl ?? '').trim()
  if (!raw) throw new Error('Shopify baseUrl is missing. Set it to your store address, such as https://your-store.myshopify.com.')
  const trimmed = raw.replace(/\/+$/, '')
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Shopify baseUrl is not a valid http(s) address: ' + raw.slice(0, 160))
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Shopify baseUrl must start with https:// (or http:// for a local test server).')
  }
  if (/\/graphql(?:\.json)?$/i.test(parsed.pathname)) return trimmed
  return trimmed + '/admin/api/' + API_VERSION + '/graphql.json'
}

/** The one query this connector sends. No mutations. */
export const PRODUCTS_QUERY = `query RestockProducts($cursor: String) {
  products(first: 250, after: $cursor) {
    nodes {
      id
      title
      totalInventory
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`

/** Read Shopify's cost object, or null when it is not complete and numeric. */
export function readCost(cost) {
  if (!cost || typeof cost !== 'object') return null
  const requested = cost.requestedQueryCost
  const status = cost.throttleStatus
  if (!status || typeof status !== 'object') return null
  const numbers = [requested, status.maximumAvailable, status.currentlyAvailable, status.restoreRate]
  if (!numbers.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) return null
  return {
    requestedQueryCost: requested,
    actualQueryCost: typeof cost.actualQueryCost === 'number' && Number.isFinite(cost.actualQueryCost) ? cost.actualQueryCost : null,
    maximumAvailable: status.maximumAvailable,
    currentlyAvailable: status.currentlyAvailable,
    restoreRate: status.restoreRate,
  }
}

function costFromBody(body) {
  const direct = body?.extensions?.cost
  if (readCost(direct)) return direct
  if (Array.isArray(body?.errors)) {
    for (const error of body.errors) {
      const found = error?.extensions?.cost
      if (readCost(found)) return found
    }
  }
  return null
}

const sleepFor = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * One connector's pacing state. Calls are serialized through run(), so only one query is in
 * flight against the store's cost bucket. The last bucket state Shopify reported is projected
 * forward at its restoreRate to decide when the next query is affordable.
 */
export class CostPacer {
  constructor({ now = () => Date.now(), sleep = sleepFor, safetyMs = PACING_SAFETY_MS, minRetryDelayMs = MIN_RETRY_DELAY_MS } = {}) {
    this.now = now
    this.sleep = sleep
    this.safetyMs = safetyMs
    this.minRetryDelayMs = minRetryDelayMs
    this.tail = Promise.resolve()
    this.state = null
    this.requestedCost = null
  }

  /** Queue one whole read behind every earlier call. */
  run(task) {
    const result = this.tail.then(task, task)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  /** Points Shopify's last answer implies are available now, after refill at restoreRate. */
  available() {
    if (!this.state) return null
    const elapsed = Math.max(0, this.now() - this.state.at)
    return Math.min(this.state.maximumAvailable, this.state.currentlyAvailable + this.state.restoreRate * elapsed / 1000)
  }

  /** Remember a cost object from any answer, including a THROTTLED refusal. */
  observe(cost) {
    const reported = readCost(cost)
    if (!reported) return null
    if (reported.requestedQueryCost > 0) this.requestedCost = reported.requestedQueryCost
    this.state = {
      at: this.now(),
      maximumAvailable: reported.maximumAvailable,
      currentlyAvailable: reported.currentlyAvailable,
      restoreRate: reported.restoreRate,
    }
    return reported
  }

  /**
   * Proactive pacing: sleep until the bucket should hold the requested cost of this page
   * (the last reported requestedQueryCost, or the conservative query maximum before any
   * answer) plus a small safety margin.
   */
  async pace(sleep = this.sleep) {
    if (!this.state) return 0
    const needed = this.requestedCost ?? MAX_QUERY_COST
    const rate = this.state.restoreRate
    const available = this.available()
    if (!(rate > 0) || available + rate * this.safetyMs / 1000 >= needed) return 0
    const waitMs = Math.max(1, Math.ceil((needed - available) / rate * 1000) + this.safetyMs)
    await sleep(waitMs)
    return waitMs
  }

  /**
   * After a THROTTLED refusal: wait for the reported bucket to refill enough points for the
   * requested cost. If the report cannot show a positive wait, back off for a full second.
   * The caller resends the identical page; it never retries at once.
   */
  async waitAfterThrottle(cost, sleep = this.sleep) {
    const reported = this.observe(cost)
    let waitMs = 0
    if (reported && reported.restoreRate > 0) {
      const needed = reported.requestedQueryCost > 0 ? reported.requestedQueryCost : (this.requestedCost ?? MAX_QUERY_COST)
      const available = this.available()
      const missing = needed - available
      if (missing > 0) waitMs = Math.max(1, Math.ceil(missing / reported.restoreRate * 1000) + this.safetyMs)
    }
    if (waitMs <= 0) waitMs = this.minRetryDelayMs
    await sleep(waitMs)
    return waitMs
  }
}

function redact(text, token) {
  let out = String(text ?? '')
  if (token) out = out.split(token).join('[redacted]')
  return out
}

function headerValue(headers, name) {
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : headers[key]
}

/** Retry-After is either delta-seconds or an HTTP date. Undefined when absent or unreadable. */
export function retryAfterMs(value, now = Date.now()) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000))
  const at = Date.parse(text)
  if (Number.isFinite(at)) return Math.max(0, at - now)
  return undefined
}

function graphQlMessage(errors, token) {
  const parts = errors.slice(0, 5).map(error => {
    const code = error?.extensions?.code
    const message = String(error?.message ?? 'unknown error')
    return (typeof code === 'string' && code ? code + ': ' : '') + message
  })
  const more = errors.length > 5 ? `; and ${errors.length - 5} more` : ''
  return redact(parts.join('; ') + more, token).slice(0, 700)
}

/**
 * List every product, with title and integer in-stock quantity, across every Admin GraphQL page.
 * Any failure on any page rejects the whole read; no partial list is returned.
 */
export async function listProducts({ token, baseUrl = DEFAULT_BASE_URL, fetch: doFetch = fetch, pacer } = {}) {
  const accessToken = typeof token === 'string' ? token.trim() : ''
  if (!accessToken) throw new Error(NO_TOKEN)
  const endpoint = graphqlEndpoint(baseUrl)
  const pacing = pacer ?? new CostPacer()
  return pacing.run(() => readAllPages({ accessToken, endpoint, doFetch, pacing }))
}

async function readAllPages({ accessToken, endpoint, doFetch, pacing }) {
  const products = []
  const seenCursors = new Set()
  let cursor = null
  let pages = 0

  for (;;) {
    let page = null
    let throttled = 0
    let transient = 0

    for (;;) {
      await pacing.pace()
      let response
      try {
        response = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Shopify-Access-Token': accessToken,
          },
          body: JSON.stringify({ query: PRODUCTS_QUERY, variables: { cursor } }),
        })
      } catch (error) {
        throw new Error('Could not reach Shopify: ' + redact(error?.message ?? error, accessToken))
      }

      const status = Number(response?.status)
      const raw = await response.text()

      if (status === 401) throw new Error(REFUSED_ACCESS)
      if (status === 403) {
        let code = ''
        try { code = String(JSON.parse(raw)?.errors?.[0]?.extensions?.code ?? '') } catch { /* the status alone is enough */ }
        throw new Error(code === 'ACCESS_DENIED' || !code ? MISSING_SCOPE : `Shopify refused access (HTTP 403). Check the accessToken setting for the Shopify connector under Plugins.`)
      }

      if (status === 429 || status === 503) {
        if (transient >= MAX_TRANSIENT_RETRIES) {
          throw new Error(`Shopify kept answering HTTP ${status} after ${transient + 1} tries. Nothing was changed; try again later.`)
        }
        const header = retryAfterMs(headerValue(response?.headers, 'Retry-After'), pacing.now())
        await pacing.sleep(header ?? pacing.minRetryDelayMs)
        transient++
        continue
      }

      if (!response?.ok) {
        let detail = ''
        try {
          const parsed = JSON.parse(raw)
          if (Array.isArray(parsed?.errors)) detail = ': ' + graphQlMessage(parsed.errors, accessToken)
        } catch { /* the HTTP status is the useful part */ }
        throw new Error(`Shopify answered HTTP ${status}${detail}`)
      }

      let body
      try { body = JSON.parse(raw) } catch {
        throw new Error('Shopify returned a malformed reply: the HTTP 200 body was not JSON.')
      }

      const errors = Array.isArray(body?.errors) ? body.errors : null
      const cost = costFromBody(body)

      if (errors && errors.length > 0) {
        if (errors.some(error => error?.extensions?.code === 'THROTTLED')) {
          if (throttled >= MAX_THROTTLE_RETRIES) {
            throw new Error(`Shopify kept throttling the product query after ${throttled + 1} tries. Nothing was changed; try again later.`)
          }
          await pacing.waitAfterThrottle(cost)
          throttled++
          continue
        }
        if (errors.some(error => error?.extensions?.code === 'ACCESS_DENIED')) throw new Error(MISSING_SCOPE)
        throw new Error('Shopify GraphQL error: ' + graphQlMessage(errors, accessToken))
      }

      if (body?.data?.products === undefined) {
        if (body?.data && Object.keys(body.data).length > 0) throw new Error('Shopify acknowledged the request but did not return products.')
        throw new Error('Shopify returned a malformed reply: products are missing.')
      }
      const connection = body.data.products
      if (!connection || typeof connection !== 'object' || !Array.isArray(connection.nodes) || !connection.pageInfo || typeof connection.pageInfo !== 'object') {
        throw new Error('Shopify returned a malformed product page: nodes or pageInfo are missing.')
      }
      if (typeof connection.pageInfo.hasNextPage !== 'boolean') {
        throw new Error('Shopify returned a malformed product page: pageInfo.hasNextPage is not a boolean.')
      }
      if (!readCost(cost)) throw new Error('Shopify returned a product page without extensions.cost, so it cannot be paced safely.')

      const rows = []
      for (const node of connection.nodes) {
        if (!node || typeof node !== 'object' || typeof node.title !== 'string' || !Number.isInteger(node.totalInventory)) {
          throw new Error('Shopify returned a malformed product: every product needs a title and an integer totalInventory.')
        }
        rows.push({ title: node.title, inStock: node.totalInventory })
      }

      page = { rows, hasNextPage: connection.pageInfo.hasNextPage, endCursor: connection.pageInfo.endCursor }
      pacing.observe(cost)
      break
    }

    products.push(...page.rows)
    pages++

    if (page.hasNextPage) {
      if (typeof page.endCursor !== 'string' || page.endCursor.length === 0) {
        throw new Error('Shopify reported another page but gave no endCursor; the product list would be incomplete.')
      }
      if (seenCursors.has(page.endCursor)) {
        throw new Error('Shopify repeated an endCursor; stopped instead of reading the same page twice.')
      }
      seenCursors.add(page.endCursor)
      cursor = page.endCursor
      continue
    }
    break
  }

  return { count: products.length, pages, products }
}

/** The wording an agent and the app share for a product count. */
export function countLabel(count) {
  return String(count) + ' ' + (count === 1 ? 'product' : 'products')
}

/** The readable text the connector tool returns. */
export function formatProducts(result) {
  const lines = [countLabel(result.count)]
  for (const product of result.products) lines.push(`${product.title} | ${product.inStock} in stock`)
  return lines.join('\n')
}

export const SERVICE = 'shopify'

export function apply(ctx, config) {
  const pacing = new CostPacer()
  const read = async () => listProducts({
    token: await keyOf(ctx, config),
    baseUrl: config?.baseUrl || DEFAULT_BASE_URL,
    pacer: pacing,
  })

  // The same operation the tool uses, for the Restock app through ctx.inject(['shopify'], …).
  ctx.provide(SERVICE, { listProducts: read })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'shopify_list_products',
    description: 'List every product in the connected Shopify store: each title and its in-stock quantity (Shopify totalInventory). Reads every Admin GraphQL page at 250 per page, pacing requests by Shopify\'s reported query cost and waiting out throttling. Takes no arguments.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'integer' },
          pages: { type: 'integer' },
          products: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { title: { type: 'string' }, inStock: { type: 'integer' } },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatProducts(value) }],
    },
    async execute() {
      // Read at each call, so a token the user has just saved or changed is the one used.
      return read()
    },
  })), 'shopify.tool')

  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server and no page, so the route is optional: the tool still works there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'shopify.credential-route')
  })
}

/**
 * The route the form calls. GET says whether a token is saved (never the token); POST saves one;
 * DELETE removes it. A request must carry JSON, which a page of another origin cannot send
 * without the browser asking first.
 */
export function credentialRoute(ctx) {
  return async function handle(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      const store = ctx.get?.('credentials')
      if (!store) return reply(503, { error: 'This Harness has no credential store.' })
      if (req.method === 'GET') {
        const info = await store.describe(CREDENTIAL)
        return reply(200, { saved: Boolean(info?.configured) })
      }
      if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return reply(415, { error: 'send JSON' })
      if (req.method === 'DELETE') {
        await store.unset(CREDENTIAL)
        return reply(200, { saved: false })
      }
      if (req.method !== 'POST') return reply(405, { error: 'use GET, POST or DELETE' })
      // dsh-apps request reader v2
      const parts = []
      let received = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (received > 20_000) return reply(413, { error: 'the token is too long' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      const value = String(JSON.parse(body || '{}').value ?? '').trim()
      if (!value) return reply(400, { error: 'Enter the Admin API access token first.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}
