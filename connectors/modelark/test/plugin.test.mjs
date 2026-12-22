import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00])
const okBody = (overrides = {}) => ({
  created: 1_775_000_000,
  model: plugin.DEFAULT_MODEL,
  data: [{ b64_json: PNG.toString('base64'), size: '2048x2048', output_format: 'png' }],
  usage: { output_images: 1, output_tokens: 10, total_tokens: 10 },
  ...overrides,
})
const fakeFetch = handler => {
  const calls = []
  const doFetch = async (url, init = {}) => {
    calls.push({ url, init })
    return handler(url, init, calls.length)
  }
  doFetch.calls = calls
  return doFetch
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** What the plugin provided, by service name, as cordis keeps it for the apps that ask. */
const provided = {}
const provide = (name, value) => { provided[name] = value; return () => {} }

/** A credential store as dsh's is used here: describe says whether one is set, never its value. */
const store = () => {
  const kept = new Map()
  return { kept, resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined, describe: async ref => ({ configured: kept.has(ref), writable: true }), set: async (ref, value) => { kept.set(ref, value) }, unset: async ref => { kept.delete(ref) } }
}
const ctxWith = credentials => ({ get: name => name === 'credentials' ? credentials : undefined })

test('the plugin registers modelark_generate_image, provides the service, and registers its credential route when a web server exists', () => {
  const tools = [], routes = []
  plugin.apply({ provide,
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    get: () => undefined,
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }, plugin.Config({}))
  assert.deepEqual(tools.map(t => t.name), ['modelark_generate_image'])
  assert.equal(typeof provided[plugin.SERVICE]?.generateImage, 'function')
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
})

test('the key is the saved one, a trial setting wins over it, and with neither the user is told where to enter it', async () => {
  const credentials = store()
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), undefined)
  await assert.rejects(plugin.generateImage({ prompt: 'a red fox' }, { key: undefined, fetch: fakeFetch(() => json(okBody())) }), /Open Plugins/)
  credentials.kept.set(plugin.CREDENTIAL, 'saved-key')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), 'saved-key')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ apiKey: 'trial-key' })), 'trial-key')
})

test('defaults send the RFC fields explicitly to the documented endpoint with Bearer auth and ask for base64 bytes', async () => {
  const doFetch = fakeFetch(() => json(okBody()))
  const made = await plugin.generateImage({ prompt: '  A calm tea house in the rain  ' }, { key: 'k-test', fetch: doFetch })
  assert.equal(doFetch.calls.length, 1)
  assert.equal(doFetch.calls[0].url, `${plugin.DEFAULT_BASE_URL}/images/generations`)
  assert.equal(doFetch.calls[0].url, 'https://ark.ap-southeast.bytepluses.com/api/v3/images/generations')
  assert.equal(doFetch.calls[0].init.method, 'POST')
  assert.equal(doFetch.calls[0].init.headers.authorization, 'Bearer k-test')
  assert.equal(doFetch.calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(doFetch.calls[0].init.body), {
    model: plugin.DEFAULT_MODEL,
    prompt: 'A calm tea house in the rain',
    size: '2K',
    output_format: 'png',
    watermark: true,
    response_format: 'b64_json',
  })
  assert.equal(made.size, '2048x2048')
  assert.equal(made.format, 'png')
  assert.equal(made.mimeType, 'image/png')
  assert.ok(made.bytes.equals(PNG))
  assert.equal(made.model, plugin.DEFAULT_MODEL)
})

test('model, size, format and watermark accept the usual spellings, and ratios become explicit 2K dimensions', () => {
  assert.equal(plugin.normalizeModel('DOLA-SEEDREAM-5-0-PRO-260628'), 'dola-seedream-5-0-pro-260628')
  assert.equal(plugin.normalizeSize('1k'), '1K')
  assert.equal(plugin.normalizeSize('1.5K'), '1.5K')
  assert.equal(plugin.normalizeSize('2k'), '2K')
  for (const [ratio, explicit] of Object.entries(plugin.SIZE_PRESETS)) {
    assert.equal(plugin.normalizeSize(ratio), explicit)
    assert.equal(plugin.normalizeSize(ratio.replace(':', 'x')), explicit)
  }
  assert.equal(plugin.normalizeSize('16:9'), '2816x1584')
  assert.equal(plugin.normalizeSize(' 2816 X 1584 '), '2816x1584')
  assert.equal(plugin.normalizeOutputFormat('PNG'), 'png')
  assert.equal(plugin.normalizeOutputFormat('image/png'), 'png')
  assert.equal(plugin.normalizeOutputFormat('jpg'), 'jpeg')
  assert.equal(plugin.normalizeOutputFormat('JPEG'), 'jpeg')
  assert.equal(plugin.normalizeWatermark(undefined), true)
  assert.equal(plugin.normalizeWatermark(false), false)
  assert.equal(plugin.normalizeWatermark('off'), false)
  assert.equal(plugin.normalizeWatermark('YES'), true)
  assert.throws(() => plugin.normalizeModel('flux-pro'), /does not offer the model/)
  assert.throws(() => plugin.normalizeSize('100x100'), /outside the allowed/)
  assert.throws(() => plugin.normalizeSize('160000x10'), /aspect ratio/)
  assert.throws(() => plugin.normalizeOutputFormat('webp'), /Choose png or jpeg/)
  assert.throws(() => plugin.normalizeWatermark('maybe'), /true or false/)
})

test('a landscape jpeg request uses explicit dimensions, the pro model, jpeg and no watermark', async () => {
  const doFetch = fakeFetch(() => json(okBody({ model: 'dola-seedream-5-0-pro-260628', data: [{ b64_json: PNG.toString('base64'), size: '2816x1584', output_format: 'jpeg' }] })))
  const made = await plugin.generateImage({ prompt: 'Wide mountain lake', model: 'dola-seedream-5-0-pro-260628', size: '16:9', outputFormat: 'jpeg', watermark: false }, { key: 'k', fetch: doFetch })
  const sent = JSON.parse(doFetch.calls[0].init.body)
  assert.equal(sent.model, 'dola-seedream-5-0-pro-260628')
  assert.equal(sent.size, '2816x1584')
  assert.equal(sent.output_format, 'jpeg')
  assert.equal(sent.watermark, false)
  assert.equal(made.size, '2816x1584')
  assert.equal(made.format, 'jpeg')
})

test('one or many references are sent as already canonical base64 data URLs, and an https URL stays a URL', async () => {
  let doFetch = fakeFetch(() => json(okBody()))
  await plugin.generateImage({ prompt: 'two references', images: [{ name: 'a.jpg', bytes: JPEG_HEAD }, PNG] }, { key: 'k', fetch: doFetch })
  let sent = JSON.parse(doFetch.calls[0].init.body)
  assert.ok(Array.isArray(sent.image))
  assert.equal(sent.image.length, 2)
  assert.equal(sent.image[0], `data:image/jpeg;base64,${JPEG_HEAD.toString('base64')}`)
  assert.equal(sent.image[1], `data:image/png;base64,${PNG.toString('base64')}`)

  doFetch = fakeFetch(() => json(okBody()))
  await plugin.generateImage({ prompt: 'one reference', images: [`data:image/jpg;base64,${JPEG_HEAD.toString('base64')}`] }, { key: 'k', fetch: doFetch })
  sent = JSON.parse(doFetch.calls[0].init.body)
  assert.equal(typeof sent.image, 'string')
  assert.equal(sent.image, `data:image/jpeg;base64,${JPEG_HEAD.toString('base64')}`)

  doFetch = fakeFetch(() => json(okBody()))
  await plugin.generateImage({ prompt: 'a link', images: [{ bytes: PNG }] }, { key: 'k', fetch: doFetch })
  sent = JSON.parse(doFetch.calls[0].init.body)
  assert.equal(sent.image, `data:image/png;base64,${PNG.toString('base64')}`)

  doFetch = fakeFetch(() => json(okBody()))
  await plugin.generateImage({ prompt: 'a linked reference', images: ['https://cdn.example/reference.png'] }, { key: 'k', fetch: doFetch })
  sent = JSON.parse(doFetch.calls[0].init.body)
  assert.equal(sent.image, 'https://cdn.example/reference.png')
})

test('empty prompts and more than 10 references stop before any call; bad files and dimensions are refused', async () => {
  const doFetch = fakeFetch(() => json(okBody()))
  await assert.rejects(plugin.generateImage({ prompt: '   ' }, { key: 'k', fetch: doFetch }), /Enter a prompt/)
  await assert.rejects(plugin.generateImage({ prompt: 'many', images: Array.from({ length: 11 }, () => ({ bytes: PNG })) }, { key: 'k', fetch: doFetch }), /up to 10 reference images/)
  await assert.rejects(plugin.generateImage({ prompt: 'fake', images: [{ bytes: Buffer.from('not an image') }] }, { key: 'k', fetch: doFetch }), /not a supported image/)
  await assert.rejects(plugin.generateImage({ prompt: 'tiny', images: [`data:image/png;base64,${Buffer.from('nope').toString('base64')}`] }, { key: 'k', fetch: doFetch }), /not a supported image/)
  await assert.rejects(plugin.generateImage({ prompt: 'huge', images: [{ bytes: Buffer.concat([PNG, Buffer.alloc(plugin.MAX_IMAGE_BYTES)]) }] }, { key: 'k', fetch: doFetch }), /larger than 30 MB/)
  assert.equal(doFetch.calls.length, 0)
})

test('the connector fetches a URL answer immediately, without sending the key to the download host', async () => {
  const doFetch = fakeFetch(async url => {
    if (url.endsWith('/images/generations')) return json(okBody({ data: [{ url: 'https://temp-files.example/generated.png', size: '1584x2816', output_format: 'png' }] }))
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  })
  const made = await plugin.generateImage({ prompt: 'tall', size: '9:16' }, { key: 'secret', fetch: doFetch, baseUrl: 'http://127.0.0.1:5555/api/v3/' })
  assert.equal(doFetch.calls[0].url, 'http://127.0.0.1:5555/api/v3/images/generations')
  assert.equal(doFetch.calls[1].url, 'https://temp-files.example/generated.png')
  assert.equal(doFetch.calls[1].init.authorization, undefined)
  assert.ok(made.bytes.equals(PNG))
  assert.equal(made.size, '1584x2816')
  assert.equal(made.mimeType, 'image/png')
})

test('a refused key, a rate limit, sensitive content and network failure are said in words and never resent', async () => {
  const refused = async (status, body, expected) => {
    const doFetch = fakeFetch(() => json(body, status))
    await assert.rejects(plugin.generateImage({ prompt: 'x' }, { key: 'k', fetch: doFetch }), expected)
    assert.equal(doFetch.calls.length, 1, 'one request, no automatic retry of a billed generation')
  }
  await refused(401, { error: { code: 'AuthenticationError', message: 'The request failed because the API key is invalid.' } }, /refused the API key/)
  await refused(429, { error: { code: 'ModelAccountIpmRateLimitExceeded', type: 'TooManyRequests', message: 'IPM limit' } }, /too many requests right now \(HTTP 429\)/)
  await refused(400, { error: { code: 'InputTextSensitiveContentDetected', message: 'sensitive' } }, /may contain sensitive content/)
  await refused(400, { error: { code: 'InvalidParameter', message: 'bad param' } }, /InvalidParameter.*bad param/)
  await refused(500, { error: { code: 'ServerError', message: 'busy' } }, /HTTP 500/)
  await assert.rejects(plugin.generateImage({ prompt: 'x' }, { key: 'k', fetch: async () => { throw new TypeError('fetch failed') } }), /Could not reach ModelArk/)
  await assert.rejects(plugin.generateImage({ prompt: 'x' }, { key: 'k', fetch: fakeFetch(() => json({ data: [] })) }), /did not return an image/)
})

test('the form\'s route saves, reports and removes the key, and never returns it', async () => {
  const credentials = store()
  const handle = plugin.credentialRoute(ctxWith(credentials))
  const call = async (method, body, type = 'application/json') => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: { 'content-type': type } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handle(req, res)
    return res
  }
  assert.deepEqual((await call('GET')).body, { saved: false })
  const saved = await call('POST', JSON.stringify({ value: ' my-secret-key ' }))
  assert.deepEqual(saved.body, { saved: true })
  assert.equal(credentials.kept.get(plugin.CREDENTIAL), 'my-secret-key')
  const read = await call('GET')
  assert.deepEqual(read.body, { saved: true })
  assert.ok(!read.text.includes('my-secret-key'))
  assert.equal((await call('POST', JSON.stringify({ value: '' }))).statusCode, 400)
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415, 'a form of another page cannot save a key')
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(credentials.kept.size, 0)
})

test('without any key the provided service reports where to save one instead of calling the network', async () => {
  const credentials = store()
  const services = {}
  plugin.apply({ provide: (name, value) => { services[name] = value }, tools: { register: () => () => {} }, effect: start => start(), get: name => name === 'credentials' ? credentials : undefined, inject: () => {} }, plugin.Config({}))
  await assert.rejects(services[plugin.SERVICE].generateImage({ prompt: 'x' }), /Open Plugins/)
})
