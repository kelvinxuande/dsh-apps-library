#!/usr/bin/env node
// Local stand-in for BytePlus ModelArk's image generation API, used only by trials.
// It lives beside connectors/modelark, never inside the bundle. Start it with:
//   MODELARK_STANDIN_PORT=45123 MODELARK_STANDIN_KEY=test-modelark-key node modelark.stand-in.mjs
// Every request is appended to MODELARK_STANDIN_LOG (default: $TMPDIR/modelark.stand-in.log).
// It never logs an Authorization value, only the scheme and whether the test key matched.
import http from 'node:http'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'

const MODELS = ['dola-seedream-5-0-flash-260915', 'dola-seedream-5-0-pro-260628']
const FORMATS = ['png', 'jpeg']
const TIER_SIZES = { '1K': '1024x1024', '1.5K': '1536x1536', '2K': '2048x2048' }
const IMAGE_TYPES = ['png', 'jpeg', 'webp', 'bmp', 'tiff', 'gif', 'heic', 'heif']
const MIN_TOTAL_PIXELS = 921_600
const MAX_TOTAL_PIXELS = 4_624_220
const MAX_IMAGE_BYTES = 30 * 1024 * 1024
const MAX_IMAGES = 10

// ---------- real PNG artwork for the fixture answers ----------

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  CRC_TABLE[n] = c >>> 0
}
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

const PALETTES = [
  { name: 'twilight', top: [14, 24, 64], mid: [96, 62, 140], horizon: [255, 158, 112], glow: [255, 176, 98], sun: [255, 244, 205], farTop: [108, 96, 174], farBase: [190, 142, 170], midTop: [63, 56, 132], midBase: [126, 96, 158], nearTop: [27, 28, 74], nearBase: [52, 50, 104], waterTint: [12, 24, 58], glint: [255, 206, 150] },
  { name: 'lagoon', top: [6, 34, 52], mid: [26, 104, 122], horizon: [250, 203, 132], glow: [255, 196, 116], sun: [255, 247, 210], farTop: [58, 127, 140], farBase: [160, 184, 166], midTop: [28, 84, 106], midBase: [82, 135, 145], nearTop: [12, 43, 63], nearBase: [24, 66, 82], waterTint: [7, 30, 48], glint: [255, 226, 168] },
  { name: 'rose', top: [32, 18, 64], mid: [134, 57, 112], horizon: [255, 174, 128], glow: [255, 166, 124], sun: [255, 242, 220], farTop: [142, 88, 154], farBase: [224, 150, 166], midTop: [96, 56, 124], midBase: [160, 92, 143], nearTop: [46, 31, 82], nearBase: [78, 46, 105], waterTint: [28, 14, 52], glint: [255, 212, 170] },
]

function hashPrompt(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0
  return hash
}

/** Draw a small procedural sunset-lake artwork as a real RGBA PNG of the requested dimensions. */
export function renderPng(width, height, prompt = '') {
  const palette = PALETTES[hashPrompt(prompt) % PALETTES.length]
  const raw = Buffer.alloc((width * 4 + 1) * height)
  const horizon = Math.max(4, Math.round(height * 0.64))
  const minDim = Math.min(width, height)
  const sunX = width * 0.69
  const sunY = height * 0.395
  const radius = minDim * 0.084
  const farY = new Float64Array(width)
  const midY = new Float64Array(width)
  const nearY = new Float64Array(width)
  for (let x = 0; x < width; x++) {
    const u = x / width
    farY[x] = height * (0.500 + 0.075 * Math.sin(u * 6.2 + 0.4) + 0.032 * Math.sin(u * 15.1 + 1.1) + 0.012 * Math.sin(u * 33 + 0.7))
    midY[x] = height * (0.556 + 0.060 * Math.sin(u * 5.1 + 2.3) + 0.027 * Math.sin(u * 11.7 + 0.2) + 0.012 * Math.sin(u * 23 + 4.4))
    nearY[x] = height * (0.598 + 0.040 * Math.sin(u * 7.7 + 4.1) + 0.018 * Math.sin(u * 19 + 0.6))
  }
  const baseSky = new Float32Array(horizon * 3)
  for (let y = 0; y < horizon; y++) {
    const t = y / (horizon - 1)
    let r, g, b
    if (t < 0.50) {
      const s = t / 0.50, e = s * s * (3 - 2 * s)
      r = palette.top[0] + (palette.mid[0] - palette.top[0]) * e
      g = palette.top[1] + (palette.mid[1] - palette.top[1]) * e
      b = palette.top[2] + (palette.mid[2] - palette.top[2]) * e
    } else {
      const s = (t - 0.50) / 0.50, e = Math.pow(s, 1.22)
      r = palette.mid[0] + (palette.horizon[0] - palette.mid[0]) * e
      g = palette.mid[1] + (palette.horizon[1] - palette.mid[1]) * e
      b = palette.mid[2] + (palette.horizon[2] - palette.mid[2]) * e
    }
    baseSky[y * 3] = r; baseSky[y * 3 + 1] = g; baseSky[y * 3 + 2] = b
  }
  const clamp = value => value < 0 ? 0 : value > 255 ? 255 : value
  const mix = (a, b, t) => a + (b - a) * t
  const rowLength = width * 4 + 1
  const waveFreq = 2 * Math.PI / (minDim * 0.036)

  for (let y = 0; y < height; y++) {
    const offset = y * rowLength + 1
    if (y < horizon) {
      const br = baseSky[y * 3], bg = baseSky[y * 3 + 1], bb = baseSky[y * 3 + 2]
      for (let x = 0; x < width; x++) {
        let r = br, g = bg, b = bb
        const dx = (x - sunX) / radius, dy = (y - sunY) / radius
        const d2 = dx * dx + dy * dy
        if (d2 < 144) {
          const glow = Math.exp(-d2 / 16) * 0.62
          r = mix(r, palette.glow[0], glow); g = mix(g, palette.glow[1], glow); b = mix(b, palette.glow[2], glow)
          const d = Math.sqrt(d2)
          const disk = Math.min(1, Math.max(0, (1 - d) * radius / 1.5 + 0.5))
          if (disk > 0) {
            const warm = clamp(dy * 0.25 + 0.5) * 0.22
            r = mix(r, mix(palette.sun[0], 255, warm), disk); g = mix(g, mix(palette.sun[1], 203, warm), disk); b = mix(b, mix(palette.sun[2], 139, warm), disk)
          }
        }
        if (y >= farY[x]) {
          const t = Math.min(1, Math.max(0, (y - farY[x]) / Math.max(1, horizon - farY[x])))
          r = mix(palette.farTop[0], palette.farBase[0], t); g = mix(palette.farTop[1], palette.farBase[1], t); b = mix(palette.farTop[2], palette.farBase[2], t)
          if (y >= midY[x]) {
            const tm = Math.min(1, Math.max(0, (y - midY[x]) / Math.max(1, horizon - midY[x])))
            r = mix(palette.midTop[0], palette.midBase[0], tm); g = mix(palette.midTop[1], palette.midBase[1], tm); b = mix(palette.midTop[2], palette.midBase[2], tm)
            if (y >= nearY[x]) {
              const tn = Math.min(1, Math.max(0, (y - nearY[x]) / Math.max(1, horizon - nearY[x])))
              r = mix(palette.nearTop[0], palette.nearBase[0], tn); g = mix(palette.nearTop[1], palette.nearBase[1], tn); b = mix(palette.nearTop[2], palette.nearBase[2], tn)
            }
          }
        }
        const at = offset + x * 4
        raw[at] = clamp(r); raw[at + 1] = clamp(g); raw[at + 2] = clamp(b); raw[at + 3] = 255
      }
    } else {
      const depth = (y - horizon) / Math.max(1, height - 1 - horizon)
      const displacement = Math.sin(y * waveFreq * 1.25 + Math.sin(y * waveFreq * 0.31) * 1.8) * (1.2 + depth * 8)
      const shimmer = 0.9 + 0.1 * Math.sin(y * waveFreq * 1.7 + depth * 11)
      const fade = Math.pow(depth, 1.25) * 0.6
      for (let x = 0; x < width; x++) {
        const xr = Math.min(width - 1, Math.max(0, x + displacement))
        const yr = Math.round(Math.min(horizon - 1, Math.max(0, horizon - (y - horizon) * 1.65 + Math.sin(x * 0.013 + y * waveFreq) * 2.2)))
        let r = baseSky[yr * 3], g = baseSky[yr * 3 + 1], b = baseSky[yr * 3 + 2]
        const dx = (xr - sunX) / radius, dy = (yr - sunY) / radius
        const d2 = dx * dx + dy * dy
        if (d2 < 144) {
          const glow = Math.exp(-d2 / 16) * 0.62
          r = mix(r, palette.glow[0], glow); g = mix(g, palette.glow[1], glow); b = mix(b, palette.glow[2], glow)
          const d = Math.sqrt(d2)
          const disk = Math.min(1, Math.max(0, (1 - d) * radius / 1.5 + 0.5))
          if (disk > 0) {
            r = mix(r, palette.sun[0], disk); g = mix(g, palette.sun[1], disk); b = mix(b, palette.sun[2], disk)
          }
        }
        r = r * shimmer; g = g * shimmer; b = b * shimmer
        r = mix(r, palette.waterTint[0], fade); g = mix(g, palette.waterTint[1], fade); b = mix(b, palette.waterTint[2], fade)
        const column = Math.exp(-Math.pow((x - sunX) / (radius * 2.5), 2))
        if (column > 0.02) {
          const wave = Math.sin(y * waveFreq * 1.9 + Math.sin(x * 0.015) * 1.2)
          const glint = Math.pow(Math.max(0, wave), 10) * column * (0.30 + depth * 0.25)
          r = mix(r, palette.glint[0], glint); g = mix(g, palette.glint[1], glint); b = mix(b, palette.glint[2], glint)
        }
        const at = offset + x * 4
        raw[at] = clamp(r); raw[at + 1] = clamp(g); raw[at + 2] = clamp(b); raw[at + 3] = 255
      }
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------- the stand-in service ----------

function authScheme(header) {
  if (typeof header !== 'string' || !header.trim()) return 'none'
  return header.trim().split(/\s+/)[0]
}

function fail(res, status, code, message, type) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { code, message, type } }))
}

function validateSize(value) {
  if (typeof value !== 'string') return { error: 'size is required and must be a tier (1K, 1.5K, 2K) or explicit WxH.' }
  if (TIER_SIZES[value]) return { size: value, returned: TIER_SIZES[value] }
  const match = value.match(/^(\d+)x(\d+)$/)
  if (!match) return { error: 'size must be 1K, 1.5K, 2K or explicit lowercase WxH such as 2816x1584.' }
  const width = Number(match[1]), height = Number(match[2])
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return { error: 'size dimensions must be positive whole numbers.' }
  const total = width * height
  if (total < MIN_TOTAL_PIXELS || total > MAX_TOTAL_PIXELS) return { error: `size ${value} must have between ${MIN_TOTAL_PIXELS} and ${MAX_TOTAL_PIXELS} total pixels.` }
  const aspect = width / height
  if (aspect < 1 / 16 || aspect > 16) return { error: `size ${value} must have an aspect ratio between 1/16 and 16.` }
  return { size: value, returned: `${width}x${height}`, width, height }
}

function inspectReferences(image) {
  if (image === undefined) return { list: [], log: [], error: null }
  const list = Array.isArray(image) ? image : [image]
  if (list.length === 0) return { list: [], log: [], error: 'image must be a non-empty string or array when present.' }
  if (list.length > MAX_IMAGES) return { list, log: [], error: `image accepts at most ${MAX_IMAGES} reference images.` }
  const log = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (typeof item !== 'string') return { list, log, error: `image[${i}] must be a data URL string.` }
    const match = item.match(/^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/)
    if (!match) return { list, log, error: `image[${i}] must be a base64 data URL with a lower-case image type.` }
    if (!IMAGE_TYPES.includes(match[1])) return { list, log, error: `image[${i}] has unsupported type image/${match[1]}.` }
    if (match[2].length % 4 !== 0) return { list, log, error: `image[${i}] has malformed base64 padding.` }
    const bytes = Buffer.from(match[2], 'base64')
    if (!bytes.length) return { list, log, error: `image[${i}] is empty.` }
    if (bytes.length > MAX_IMAGE_BYTES) return { list, log, error: `image[${i}] is larger than 30 MB.` }
    log.push({ index: i, type: `image/${match[1]}`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  return { list, log, error: null }
}

export function startStandIn({ port = Number(process.env.MODELARK_STANDIN_PORT || 45123), key = process.env.MODELARK_STANDIN_KEY || 'test-modelark-key', logPath = process.env.MODELARK_STANDIN_LOG || join(tmpdir(), 'modelark.stand-in.log'), host = '127.0.0.1' } = {}) {
  const cache = new Map()
  const fixture = (width, height, prompt) => {
    const id = `${width}x${height}:${hashPrompt(prompt) % PALETTES.length}`
    if (!cache.has(id)) {
      const started = Date.now()
      const png = renderPng(width, height, prompt)
      cache.set(id, png)
      console.error(`rendered fixture ${id} (${png.length} bytes) in ${Date.now() - started} ms`)
    }
    return cache.get(id)
  }
  const log = entry => {
    try { appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n') } catch (problem) { console.error('could not write stand-in log:', problem.message) }
  }
  const server = http.createServer(async (req, res) => {
    const path = (req.url || '').split('?')[0]
    const scheme = authScheme(req.headers.authorization)
    const base = { method: req.method, path, auth: scheme }
    if (req.method !== 'POST' || path !== '/images/generations') {
      log({ ...base, status: 404, error: 'route' })
      return fail(res, 404, 'NotFound', 'This stand-in only serves POST /images/generations.', 'NotFound')
    }
    const expected = `Bearer ${key}`
    if (req.headers.authorization !== expected) {
      log({ ...base, status: 401, error: 'AuthenticationError' })
      return fail(res, 401, 'AuthenticationError', 'The request failed because the API key is missing or invalid. Provide a valid API key in the Authorization header.', 'Unauthorized')
    }
    let raw = ''
    try {
      for await (const part of req) raw += part
    } catch {
      log({ ...base, status: 400, error: 'unreadable body' })
      return fail(res, 400, 'InvalidParameter', 'The request body could not be read.', 'BadRequest')
    }
    let body
    try { body = JSON.parse(raw || '{}') } catch {
      log({ ...base, status: 400, error: 'invalid JSON' })
      return fail(res, 400, 'InvalidParameter', 'The request body must be JSON.', 'BadRequest')
    }
    const references = inspectReferences(body.image)
    const entry = {
      ...base,
      validKey: true,
      model: body.model,
      prompt: body.prompt,
      size: body.size,
      output_format: body.output_format,
      watermark: body.watermark,
      response_format: body.response_format,
      images: references.log,
      imageCount: Array.isArray(body.image) ? body.image.length : body.image === undefined ? 0 : 1,
    }
    const reject = (message) => { log({ ...entry, status: 400, error: message }); return fail(res, 400, 'InvalidParameter', message, 'BadRequest') }
    for (const forbidden of ['sequential_image_generation']) {
      if (forbidden in body) return reject(`${forbidden} is not supported by the Seedream 5.0 models.`)
    }
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) return reject('prompt is required and must not be empty.')
    if (body.prompt.length > 20000) return reject('prompt is too long for this stand-in.')
    if (!MODELS.includes(body.model)) return reject(`model must be one of ${MODELS.join(', ')}.`)
    if (!FORMATS.includes(body.output_format)) return reject('output_format must be png or jpeg.')
    if (typeof body.watermark !== 'boolean') return reject('watermark must be a boolean.')
    if (!['url', 'b64_json'].includes(body.response_format)) return reject('response_format must be url or b64_json.')
    const size = validateSize(body.size)
    if (size.error) return reject(size.error)
    if (references.error) return reject(references.error)

    if (/__MODELARK_RATE_LIMIT__/.test(body.prompt)) {
      log({ ...entry, status: 429, error: 'ModelAccountIpmRateLimitExceeded' })
      return fail(res, 429, 'ModelAccountIpmRateLimitExceeded', 'The requests per minute limit for this model version has been reached. Please retry later.', 'TooManyRequests')
    }
    if (/__MODELARK_SENSITIVE__/.test(body.prompt)) {
      log({ ...entry, status: 400, error: 'InputTextSensitiveContentDetected' })
      return fail(res, 400, 'InputTextSensitiveContentDetected', 'The request failed because the input text may contain sensitive content.', 'InvalidParameter')
    }
    const returned = size.returned
    const [width, height] = returned.split('x').map(Number)
    let png
    try { png = fixture(width, height, body.prompt) } catch (problem) {
      log({ ...entry, status: 500, error: String(problem?.message ?? problem) })
      return fail(res, 500, 'InternalServiceError', 'The stand-in could not draw its fixture image.', 'InternalServerError')
    }
    const response = {
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      data: [{ b64_json: png.toString('base64'), size: returned, output_format: body.output_format }],
      usage: { output_images: 1, output_tokens: 4096, total_tokens: 4096 + references.log.length * 64, ...(references.log.length ? { input_images: references.log.length } : {}) },
    }
    log({ ...entry, status: 200, returnedSize: returned, fixtureBytes: png.length })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(response))
  })
  server.listen(port, host, () => {
    const address = server.address()
    console.error(`modelark stand-in listening on http://${host}:${typeof address === 'object' && address ? address.port : port}/images/generations; log ${logPath}`)
  })
  return server
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isMain) {
  const server = startStandIn()
  const stop = () => server.close(() => process.exit(0))
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}
