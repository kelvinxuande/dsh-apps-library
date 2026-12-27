/**
 * ModelArk image generation: one outside operation, POST {baseUrl}/images/generations, shared by
 * the model-facing tool and the `modelark` service that apps ask for.
 *
 * The credential stays in dsh's credential store under CREDENTIAL. The form in client.js saves it;
 * keyOf() reads it at each call. The optional apiKey setting is only for trials.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'modelark'
export const inject = ['tools']
/** The name the credential is stored under in dsh's credential store. */
export const CREDENTIAL = 'MODELARK_API_KEY'
export const ROUTE = '/modelark/credential'
/** The real service. The connector adds /images/generations. */
export const DEFAULT_BASE_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3'
export const DEFAULT_MODEL = 'dola-seedream-5-0-flash-260915'
export const DEFAULT_SIZE = '2K'
export const DEFAULT_OUTPUT_FORMAT = 'png'
export const DEFAULT_WATERMARK = true
export const SEEDREAM_55_MODEL = 'dola-seedream-5-5-261028'
export const MODELS = [DEFAULT_MODEL, 'dola-seedream-5-0-pro-260628', SEEDREAM_55_MODEL]
export const OUTPUT_FORMATS = ['png', 'jpeg']
export const MAX_IMAGES = 10
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024
export const MIN_TOTAL_PIXELS = 921_600
export const MAX_TOTAL_PIXELS = 4_624_220
/** Seedream 5.5 accepts larger explicit sizes than 5.0: 1280x720 up to 2880x2880. */
export const SEEDREAM_55_MAX_TOTAL_PIXELS = 8_294_400
export const SEEDREAM_55_MAX_16_9_WIDTH = 3840
export const SEEDREAM_55_MAX_16_9_HEIGHT = 2160

/** Seedream takes 2K as a tier, not a ratio. These are the documented 2K pixel sizes for 5.0 and 5.5. */
export const SIZE_PRESETS = Object.freeze({
  '1:1': '2048x2048',
  '4:3': '2368x1776',
  '3:4': '1776x2368',
  '16:9': '2816x1584',
  '9:16': '1584x2816',
  '3:2': '2496x1664',
  '2:3': '1664x2496',
  '21:9': '3136x1344',
})
export const SIZE_TIERS = Object.freeze({ '1k': '1K', '1.5k': '1.5K', '2k': '2K' })
export const INPUT_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/tiff', 'image/gif', 'image/heic', 'image/heif'])

export const Config = Schema.object({
  apiKey: Schema.string().role('secret').default('').description('For a trial only: a key given here is used in place of the saved one. Leave it empty in use; the key is entered on the Plugins page.'),
  baseUrl: Schema.string().default(DEFAULT_BASE_URL).description('Base address of the BytePlus ModelArk API. Leave it as it is unless you must point at a test server.'),
})

/** The credential for one call: the trial's setting when given, else what the user saved. Undefined when there is none. */
export async function keyOf(ctx, config) {
  const given = String(config?.apiKey ?? '').trim()
  if (given) return given
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  return String(hit?.value ?? '').trim() || undefined
}

export const NO_KEY = 'No API key is saved for ModelArk image generation. Open Plugins, choose ModelArk image generation, and save your key in the form on its page.'

function bad(message) {
  return new Error(message)
}

/** One of the offered Seedream models, ignoring letter case. */
export function normalizeModel(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_MODEL
  const wanted = String(value).trim().toLowerCase()
  const hit = MODELS.find(model => model.toLowerCase() === wanted)
  if (!hit) throw bad(`ModelArk does not offer the model "${String(value).trim()}". Use one of ${MODELS.join(', ')}.`)
  return hit
}

/** A tier (1K, 1.5K, 2K), one of the documented 2K ratios, or an explicit WxH the chosen model accepts. */
export function normalizeSize(value, model = DEFAULT_MODEL) {
  const chosen = normalizeModel(model)
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_SIZE
  const raw = String(value).trim().toLowerCase().replace(/\s+/g, '').replace(/×/g, 'x')
  if (SIZE_TIERS[raw]) return SIZE_TIERS[raw]
  const ratio = SIZE_PRESETS[raw] ? raw : raw.replace(/^(\d+)[x/](\d+)$/, '$1:$2')
  if (SIZE_PRESETS[ratio]) return SIZE_PRESETS[ratio]
  const explicit = raw.match(/^(\d+)x(\d+)$/)
  if (!explicit) throw bad(`ModelArk cannot use the size "${String(value).trim()}". Choose 1K, 1.5K, 2K, a listed ratio such as 16:9, or pixel dimensions such as 2816x1584.`)
  const width = Number(explicit[1]), height = Number(explicit[2])
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw bad(`ModelArk cannot use the size "${String(value).trim()}". Give width and height as positive whole numbers, such as 2816x1584.`)
  const newer = chosen === SEEDREAM_55_MODEL
  const maxTotal = newer ? SEEDREAM_55_MAX_TOTAL_PIXELS : MAX_TOTAL_PIXELS
  if (newer && width * 9 === height * 16 && (width > SEEDREAM_55_MAX_16_9_WIDTH || height > SEEDREAM_55_MAX_16_9_HEIGHT)) throw bad(`ModelArk cannot use ${width}x${height} with ${SEEDREAM_55_MODEL}: 16:9 images can be at most ${SEEDREAM_55_MAX_16_9_WIDTH}x${SEEDREAM_55_MAX_16_9_HEIGHT}.`)
  const total = width * height
  if (total < MIN_TOTAL_PIXELS || total > maxTotal) throw bad(`ModelArk cannot use ${width}x${height} with ${chosen}: it has ${total.toLocaleString('en-US')} pixels, outside the allowed ${MIN_TOTAL_PIXELS.toLocaleString('en-US')} to ${maxTotal.toLocaleString('en-US')}. Choose a 2K ratio preset or other dimensions in that range.`)
  const aspect = width / height
  if (aspect < 1 / 16 || aspect > 16) throw bad(`ModelArk cannot use ${width}x${height}: its aspect ratio is outside the allowed range of 1:16 to 16:1.`)
  return `${width}x${height}`
}

export function normalizeOutputFormat(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_OUTPUT_FORMAT
  const raw = String(value).trim().toLowerCase()
  const map = { png: 'png', 'image/png': 'png', jpg: 'jpeg', jpeg: 'jpeg', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg' }
  if (!map[raw]) throw bad(`ModelArk cannot return "${String(value).trim()}". Choose png or jpeg.`)
  return map[raw]
}

export function normalizeWatermark(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_WATERMARK
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const raw = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(raw)) return true
    if (['false', '0', 'no', 'off'].includes(raw)) return false
  }
  throw bad('Watermark must be true or false.')
}

/** What the bytes really are, from their signature: the service only gets lower-case canonical types. */
export function sniffImageMime(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? [])
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (b.length >= 2 && b.subarray(0, 2).toString('ascii') === 'BM') return 'image/bmp'
  if (b.length >= 4 && (b.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) || b.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))) return 'image/tiff'
  if (b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brands = [b.subarray(8, 12).toString('ascii')]
    for (let at = 16; at + 4 <= Math.min(b.length, 64); at += 4) brands.push(b.subarray(at, at + 4).toString('ascii'))
    if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx'].includes(brand))) return 'image/heic'
    if (brands.some(brand => ['mif1', 'msf1', 'heif'].includes(brand))) return 'image/heif'
  }
  return undefined
}

function checkImageBytes(bytes, label) {
  if (!bytes.length) throw bad(`${label} is empty. Choose an image file with content.`)
  if (bytes.length > MAX_IMAGE_BYTES) throw bad(`${label} is larger than 30 MB. Each input image must be 30 MB or smaller.`)
  const mime = sniffImageMime(bytes)
  if (!mime) throw bad(`${label} is not a supported image. Use JPEG, PNG, WebP, BMP, TIFF, GIF, HEIC or HEIF.`)
  return mime
}

function decodeBase64(text) {
  const clean = String(text).replace(/\s+/g, '')
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 === 1) return undefined
  return Buffer.from(clean, 'base64')
}

/** Turn one reference into what the API receives: an accessible URL or a canonical image data URL. */
function referenceImage(entry, at) {
  const label = `Input image ${at + 1}`
  if (typeof entry === 'string') {
    const text = entry.trim()
    if (/^https?:\/\//i.test(text)) return text
    const match = text.match(/^data:([^;,]+);base64,(.*)$/is)
    if (!match) throw bad(`${label} must be an https address or a base64 image data URL.`)
    const declared = match[1].trim().toLowerCase().replace('image/jpg', 'image/jpeg')
    if (!INPUT_MIME_TYPES.includes(declared)) throw bad(`${label} has an unsupported type "${match[1]}". Use JPEG, PNG, WebP, BMP, TIFF, GIF, HEIC or HEIF.`)
    const bytes = decodeBase64(match[2])
    if (!bytes) throw bad(`${label} is not valid base64 image data.`)
    const actual = checkImageBytes(bytes, label)
    return `data:${actual};base64,${bytes.toString('base64')}`
  }
  if (entry && typeof entry === 'object') {
    const raw = Buffer.isBuffer(entry) || entry instanceof Uint8Array || entry instanceof ArrayBuffer ? entry : entry.bytes ?? entry.data
    let bytes
    if (Buffer.isBuffer(raw)) bytes = raw
    else if (raw instanceof Uint8Array) bytes = Buffer.from(raw)
    else if (raw instanceof ArrayBuffer) bytes = Buffer.from(new Uint8Array(raw))
    else throw bad(`${label} has no image bytes.`)
    const mime = checkImageBytes(bytes, label)
    return `data:${mime};base64,${bytes.toString('base64')}`
  }
  throw bad(`${label} is not an image the connector can read.`)
}

function serviceError(raw, status) {
  let detail
  try {
    const parsed = JSON.parse(raw)
    detail = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed
  } catch { /* a non-JSON refusal is still described by its status */ }
  return { detail, code: String(detail?.code ?? ''), message: String(detail?.message ?? '').trim() }
}

function refusal(status, raw) {
  const { code, message } = serviceError(raw, status)
  if (status === 401 || status === 403) return bad(`ModelArk refused the API key (HTTP ${status}). Check the key saved for ModelArk image generation under Plugins, then try again.`)
  if (status === 429) return bad('ModelArk is receiving too many requests right now (HTTP 429). Wait a moment, then press Generate again.')
  if (/SensitiveContentDetected/i.test(code)) return bad('ModelArk refused this prompt or a reference image because it may contain sensitive content. Change it and try again.')
  if (status === 400) return bad(`ModelArk could not generate this image${code ? ` (${code})` : ''}${message ? `: ${message.slice(0, 400)}` : '. Check the prompt, reference images and size, then try again.'}`)
  if (status === 413) return bad('ModelArk refused the request because it is too large. Use fewer or smaller reference images, then try again.')
  return bad(`ModelArk could not generate the image right now (HTTP ${status})${message ? `: ${message.slice(0, 300)}` : ''}. Wait a moment and try again.`)
}

/**
 * The operation. `images` holds https URLs, image data URLs, or { name, bytes } references from an
 * app. It asks for base64 bytes so the result does not expire like a signed URL.
 */
export async function generateImage(input = {}, { key, baseUrl = DEFAULT_BASE_URL, fetch: doFetch = fetch } = {}) {
  if (!key) throw bad(NO_KEY)
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) throw bad('Enter a prompt before generating.')
  const model = normalizeModel(input.model)
  const size = normalizeSize(input.size, model)
  const outputFormat = normalizeOutputFormat(input.outputFormat)
  const watermark = normalizeWatermark(input.watermark)
  const images = Array.isArray(input.images) ? input.images : []
  if (images.length > MAX_IMAGES) throw bad(`ModelArk accepts up to ${MAX_IMAGES} reference images. Remove ${images.length - MAX_IMAGES} and try again.`)
  const image = images.length ? images.map(referenceImage) : undefined
  const body = { model, prompt, size, output_format: outputFormat, watermark, response_format: 'b64_json' }
  if (image?.length === 1) body.image = image[0]
  else if (image?.length) body.image = image

  const root = String(baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let response
  try {
    response = await doFetch(`${root}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    })
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw bad('ModelArk took too long to answer. Wait a moment, then press Generate again.')
    throw bad('Could not reach ModelArk. Check your connection, then press Generate again.')
  }
  const raw = await response.text()
  if (!response.ok) throw refusal(response.status, raw)
  let parsed
  try { parsed = JSON.parse(raw) } catch { throw bad('ModelArk returned a response the connector could not read. Try again.') }
  const first = Array.isArray(parsed?.data) ? parsed.data[0] : undefined
  if (!first || (!first.b64_json && !first.url)) throw bad('ModelArk did not return an image. Try changing the prompt and generating again.')
  let bytes
  let mimeType
  if (first.b64_json) {
    const encoded = String(first.b64_json).replace(/^data:[^,]+,/, '')
    bytes = Buffer.from(encoded, 'base64')
    if (!bytes.length) throw bad('ModelArk returned an empty image. Try generating again.')
    mimeType = sniffImageMime(bytes)
  } else {
    let download
    try { download = await doFetch(String(first.url)) } catch { throw bad('ModelArk made an image, but its download could not be reached. Generate again to get a fresh one.') }
    if (!download.ok) throw bad(`ModelArk made an image, but its download was refused (HTTP ${download.status}). Generate again to get a fresh one.`)
    bytes = Buffer.from(await download.arrayBuffer())
    if (!bytes.length) throw bad('ModelArk returned an empty image. Try generating again.')
    mimeType = sniffImageMime(bytes) ?? String(download.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase()
  }
  const format = String(first.output_format ?? outputFormat).toLowerCase()
  if (!mimeType || !mimeType.startsWith('image/')) mimeType = `image/${format === 'jpg' ? 'jpeg' : format}`
  const returnedSize = typeof first.size === 'string' ? first.size.trim() : ''
  if (!returnedSize) throw bad('ModelArk returned an image without its size. Try generating again.')
  return {
    bytes,
    mimeType,
    size: returnedSize,
    format,
    requestedFormat: outputFormat,
    model: String(parsed.model ?? model),
    usage: parsed.usage ?? null,
  }
}

/** The name an app asks for: `ctx.inject(['modelark'], …)`. */
export const SERVICE = 'modelark'

/**
 * The route the form calls. GET says whether a key is saved (never the key); POST saves one;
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
        if (received > 20_000) return reply(413, { error: 'the key is too long' })
        parts.push(bytes)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
      const value = String(JSON.parse(body || '{}').value ?? '').trim()
      if (!value) return reply(400, { error: 'Enter the key first.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx, config) {
  // Apps call this service by name. The key is read here, at each call; an app never sees it.
  ctx.provide(SERVICE, {
    generateImage: async input => generateImage(input, {
      key: await keyOf(ctx, config),
      baseUrl: config?.baseUrl || DEFAULT_BASE_URL,
    }),
  })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'modelark_generate_image',
    description: 'Generate one image through BytePlus ModelArk (Seedream 5.0 flash, Seedream 5.0 pro or newer Seedream 5.5) from a prompt and up to 10 optional reference images. Returns the service-reported pixel size and output format.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'What the image should show. Cannot be empty.' },
      model: { type: 'string', description: `Optional. "${DEFAULT_MODEL}" (default, faster), "${MODELS[1]}", or the newer "${SEEDREAM_55_MODEL}".` },
      size: { type: 'string', description: 'Optional. 1K, 1.5K or 2K (default 2K), a 2K ratio preset (1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3, 21:9), or explicit WxH such as 2816x1584. Explicit sizes need 921,600 pixels or more: Seedream 5.0 allows up to 4,624,220 pixels; Seedream 5.5 allows up to 8,294,400 pixels, with 16:9 at most 3840x2160. Both allow aspect ratios from 1:16 to 16:1.' },
      outputFormat: { type: 'string', description: 'Optional. png (default) or jpeg.' },
      watermark: { type: 'boolean', description: 'Optional. true adds the ModelArk watermark (default); false omits it.' },
      images: { type: 'array', items: { type: 'string' }, description: 'Optional reference images, up to 10: https URLs or data:image/<type>;base64,<data> strings.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          size: { type: 'string' },
          format: { type: 'string' },
          model: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args) {
      const made = await generateImage(args, {
        key: await keyOf(ctx, config),
        baseUrl: config?.baseUrl || DEFAULT_BASE_URL,
      })
      return {
        summary: `ModelArk generated an image with ${made.model}. Returned size: ${made.size}. Format: ${made.format}.`,
        size: made.size,
        format: made.format,
        model: made.model,
      }
    },
  })), 'modelark.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server and no page, so the route is optional: the tool still works there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), 'modelark.credential-route')
  })
}
