import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const MADE = { bytes: PNG, mimeType: 'image/png', size: '2048x2048', format: 'png', requestedFormat: 'png', model: plugin.DEFAULTS.model, usage: null }
const serviceReturning = (made = MADE) => {
  const calls = []
  return { calls, generateImage: async input => { calls.push(input); return made } }
}
const request = (method, body) => Object.assign(Readable.from(body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]), { method })
const jsonResponse = () => ({ headers: {}, statusCode: 0, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = String(text ?? ''); this.body = this.text ? JSON.parse(this.text) : undefined } })
const filled = { prompt: 'A calm tea house in the rain', model: 'dola-seedream-5-0-flash-260915', size: '2K', outputFormat: 'png', watermark: true, inputImages: [{ name: 'reference.png', bytes: PNG }] }

test('the default Generate sends the planned defaults to the connector and returns the service-reported size', async () => {
  assert.deepEqual(plugin.OPTIONS.model, ['dola-seedream-5-0-flash-260915', 'dola-seedream-5-0-pro-260628', 'dola-seedream-5-5-261028'])
  assert.equal(plugin.DEFAULTS.model, 'dola-seedream-5-0-flash-260915')
  const service = serviceReturning()
  const made = await plugin.run({ prompt: '  A calm tea house in the rain  ' }, { service })
  assert.equal(service.calls.length, 1)
  assert.deepEqual(service.calls[0], { prompt: 'A calm tea house in the rain', model: 'dola-seedream-5-0-flash-260915', size: '2K', outputFormat: 'png', watermark: true, images: [] })
  assert.equal(made.size, '2048x2048')
  assert.equal(made.mimeType, 'image/png')
  assert.ok(made.bytes.equals(PNG))
  assert.match(made.filename, /^image-studio-[0-9a-f]{8}\.png$/)
})

test('explicit model, ratio, jpeg, watermark off and reference files all reach the connector', async () => {
  const service = serviceReturning({ ...MADE, size: '2816x1584', format: 'jpeg', requestedFormat: 'jpeg' })
  const made = await plugin.run({ ...filled, model: 'dola-seedream-5-0-pro-260628', size: '16:9', outputFormat: 'jpeg', watermark: false }, { service })
  assert.equal(service.calls[0].model, 'dola-seedream-5-0-pro-260628')
  assert.equal(service.calls[0].size, '16:9')
  assert.equal(service.calls[0].outputFormat, 'jpeg')
  assert.equal(service.calls[0].watermark, false)
  assert.equal(service.calls[0].images.length, 1)
  assert.equal(service.calls[0].images[0].name, 'reference.png')
  assert.ok(service.calls[0].images[0].bytes.equals(PNG))
  assert.equal(made.size, '2816x1584')
})

test('the newer Seedream 5.5 is offered as a third choice and forwards its model, format, watermark and reference images', async () => {
  const service = serviceReturning({ ...MADE, size: '2816x1584', format: 'jpeg', requestedFormat: 'jpeg', model: 'dola-seedream-5-5-261028' })
  const made = await plugin.run({
    prompt: 'A lantern-lit street in the rain, cinematic',
    model: 'DOLA-SEEDREAM-5-5-261028',
    size: '16:9',
    outputFormat: 'jpeg',
    watermark: false,
    inputImages: [{ name: 'reference.png', bytes: PNG }, { name: 'reference-2.png', bytes: PNG }],
  }, { service })
  assert.equal(service.calls.length, 1)
  assert.equal(service.calls[0].model, 'dola-seedream-5-5-261028')
  assert.equal(service.calls[0].size, '16:9')
  assert.equal(service.calls[0].outputFormat, 'jpeg')
  assert.equal(service.calls[0].watermark, false)
  assert.equal(service.calls[0].images.length, 2)
  assert.equal(service.calls[0].images[0].name, 'reference.png')
  assert.equal(service.calls[0].images[1].name, 'reference-2.png')
  assert.ok(service.calls[0].images[1].bytes.equals(PNG))
  assert.equal(made.model, 'dola-seedream-5-5-261028')
  assert.equal(made.size, '2816x1584')
  assert.equal(made.format, 'jpeg')
  assert.equal(made.summary, 'Generated image · 2816x1584')
})

test('usual spellings are accepted, while a value the plan does not offer is refused before the connector', async () => {
  const service = serviceReturning()
  await plugin.run({ prompt: 'x', model: 'DOLA-SEEDREAM-5-0-PRO-260628', size: '16x9', outputFormat: 'JPG', watermark: 'off' }, { service })
  assert.equal(service.calls[0].model, 'dola-seedream-5-0-pro-260628')
  assert.equal(service.calls[0].size, '16:9')
  assert.equal(service.calls[0].outputFormat, 'jpeg')
  assert.equal(service.calls[0].watermark, false)
  await assert.rejects(plugin.run({ ...filled, model: 'something else' }, { service }), /must be one of/)
  await assert.rejects(plugin.run({ ...filled, size: '64:9' }, { service }), /must be one of/)
  await assert.rejects(plugin.run({ ...filled, outputFormat: 'webp' }, { service }), /must be one of/)
  assert.equal(service.calls.length, 1)
})

test('an empty prompt and more than 10 input images stop before the connector is called', async () => {
  const service = serviceReturning()
  await assert.rejects(plugin.run({ prompt: '   ' }, { service }), /Enter a prompt before generating\./)
  await assert.rejects(plugin.run({ prompt: 'Too many references', inputImages: Array.from({ length: 11 }, (_, i) => ({ name: `ref-${i}.png`, bytes: PNG })) }, { service }), /up to 10 input images/)
  await assert.rejects(plugin.run({ prompt: '   ', inputImages: Array.from({ length: 11 }, (_, i) => ({ name: `ref-${i}.png`, bytes: PNG })) }, { service }), /You can add up to 10 input images\./)
  assert.equal(service.calls.length, 0)
})

test('a missing connector and a refusal from ModelArk are reported in words', async () => {
  await assert.rejects(plugin.run({ prompt: 'x' }, {}), /ModelArk connector is not available/)
  const refusing = { generateImage: async () => { throw new Error('ModelArk refused the API key (HTTP 401). Check the key saved for ModelArk image generation under Plugins, then try again.') } }
  await assert.rejects(plugin.run({ prompt: 'x' }, { service: refusing }), /refused the API key/)
  await assert.rejects(plugin.run({ ...filled, action: 'Download' }, { service: serviceReturning() }), /Download button saves/)
})

test('the plugin registers its tool and both web routes through the connector service', async () => {
  const tools = [], routes = []
  const service = serviceReturning()
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (names, use) => {
      if (names.includes('modelark')) use({ modelark: service, tools: ctx.tools, effect: start => start() })
      if (names.includes('webServer')) use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } })
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(t => t.name), ['image_studio_run'])
  assert.match(tools[0].parameters.properties.model.description, /dola-seedream-5-5-261028/)
  assert.match(tools[0].description, /Seedream 5\.5/)
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE, plugin.FILE_ROUTE])
  const answer = await tools[0].execute({ prompt: 'A quiet harbor at dawn' })
  assert.equal(answer.size, '2048x2048')
  assert.match(answer.summary, /2048x2048/)
  assert.equal(service.calls.length, 1)
})

test('the route generates, restores the result on reopen, and gives the Download button the same bytes', async () => {
  const service = serviceReturning()
  const posted = jsonResponse()
  await plugin.handle(request('POST', { ...filled, inputImages: [{ name: 'reference.png', base64: PNG.toString('base64') }] }), posted, { service })
  assert.equal(posted.statusCode, 200)
  assert.equal(posted.body.result.size, '2048x2048')
  assert.equal(posted.body.result.src, `data:image/png;base64,${PNG.toString('base64')}`)
  assert.equal(posted.body.result.bytes, undefined)
  assert.equal(service.calls.length, 1)
  assert.equal(service.calls[0].inputImages, undefined)
  assert.equal(service.calls[0].images.length, 1)
  assert.ok(service.calls[0].images[0].bytes.equals(PNG))

  const restored = jsonResponse()
  await plugin.handle(request('GET'), restored, { service })
  assert.equal(restored.statusCode, 200)
  assert.deepEqual(restored.body.result, posted.body.result)

  const downloaded = { headers: {}, statusCode: 0, setHeader(k, v) { this.headers[k] = v }, end(bytes) { this.bytes = bytes } }
  await plugin.handleFile(request('POST', { id: posted.body.result.id }), downloaded)
  assert.equal(downloaded.statusCode, 200)
  assert.equal(downloaded.headers['content-type'], 'image/png')
  assert.match(downloaded.headers['content-disposition'], /^attachment; filename="image-studio-[0-9a-f]{8}\.png"$/)
  assert.ok(Buffer.from(downloaded.bytes).equals(PNG))

  const stale = jsonResponse()
  await plugin.handleFile(request('POST', { id: 'not-the-latest' }), stale)
  assert.equal(stale.statusCode, 404)
  assert.match(stale.body.error, /no longer the latest/)
})

test('a failed generation is answered with its reason and keeps the previous result', async () => {
  const before = plugin.fileOf()
  const refused = jsonResponse()
  const refusing = { generateImage: async () => { throw new Error('ModelArk refused the API key (HTTP 401). Check the key saved for ModelArk image generation under Plugins, then try again.') } }
  await plugin.handle(request('POST', { prompt: 'x', inputImages: [] }), refused, { service: refusing })
  assert.equal(refused.statusCode, 400)
  assert.match(refused.body.error, /refused the API key/)
  assert.equal(plugin.fileOf().name, before.name)

  const empty = jsonResponse()
  await plugin.handle(request('POST', { prompt: '', inputImages: [] }), empty, { service: serviceReturning() })
  assert.equal(empty.statusCode, 400)
  assert.match(empty.body.error, /Enter a prompt/)
  const bad = jsonResponse()
  await plugin.handle(request('POST', 'not json'), bad, { service: serviceReturning() })
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
})
