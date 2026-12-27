import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

// The real screen (client.js) is loaded the way the Apps page loads it, with a small stand-in for
// React that keeps hooks and re-renders on state changes. Every press goes through its real route
// handler (index.js), which talks only to a local mock Stripe account; nothing leaves this file.
const SOURCE = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const KEY = 'sk_test_refund_desk_not_a_real_key'
const BASE = 'https://stripe.example.test'
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const chargeOf = (id, more = {}) => ({
  id,
  object: 'charge',
  amount: 4500,
  amount_refunded: 0,
  currency: 'usd',
  customer: `cus_${id}`,
  description: `Charge ${id}`,
  refunded: false,
  status: 'succeeded',
  ...more,
})

const textContent = node => {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  return (node.props?.children ?? []).map(textContent).join('')
}
const findAll = (node, predicate, found = []) => {
  if (node === null || node === undefined || typeof node === 'string') return found
  if (typeof node.type !== 'string') return found
  if (predicate(node)) found.push(node)
  for (const child of node.props?.children ?? []) findAll(child, predicate, found)
  return found
}

/**
 * Mount the screen against a local mock Stripe account. `charges()` is read live on every Stripe
 * GET, so a test can change the account between a listing, a preview and a confirmation. `control`
 * lets a test decide how the mock answers a refund write. Returns the current tree's query helpers
 * and the recorded route requests (`calls`) and Stripe requests (`stripeCalls`).
 */
function mount({ charges, control = {} }) {
  const calls = []
  const previews = []
  const stripeCalls = []
  const routeFetch = async (url, init = {}) => {
    assert.equal(url, plugin.ROUTE, 'the screen calls only its own route')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers['content-type'], 'application/json')
    const body = JSON.parse(init.body)
    calls.push(body)
    const req = Object.assign(Readable.from([init.body]), { method: init.method, headers: init.headers })
    let raw = ''
    const res = { headers: {}, setHeader() {}, end(text) { raw = text } }
    await plugin.handle(req, res, { apiKey: KEY, baseUrl: BASE }, { fetch: stripeFetch, sleep: async () => {} })
    const parsed = JSON.parse(raw)
    if (body.action === 'preview') previews.push(parsed.confirmation)
    return { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: async () => parsed }
  }
  const stripeFetch = async (url, init = {}) => {
    const target = new URL(url)
    const method = init.method ?? 'GET'
    stripeCalls.push({ method, url: target.href, body: init.body, idempotencyKey: init.headers?.['Idempotency-Key'] })
    if (method === 'GET') return jsonResponse(200, { object: 'list', url: '/v1/charges', has_more: false, data: charges() })
    return control.onWrite ? control.onWrite(target, init, stripeCalls) : jsonResponse(200, { id: 're_default', object: 'refund', charge: new URLSearchParams(init.body).get('charge'), status: 'succeeded' })
  }

  // --- the stand-in React: hooks for the App component, static hooks for the pure child components.
  const React = {
    createElement(type, props, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(props ?? {}), ...(children.length ? { children: flat } : {}) } }
    },
    useState(initial) {
      if (staticMode) return [typeof initial === 'function' ? initial() : initial, () => {}]
      const at = hookIndex++
      if (!(at in state)) state[at] = typeof initial === 'function' ? initial() : initial
      const set = value => {
        const next = typeof value === 'function' ? value(state[at]) : value
        if (Object.is(next, state[at])) return
        state[at] = next
        schedule()
      }
      return [state[at], set]
    },
    useRef(initial) {
      if (staticMode) return { current: initial }
      const at = hookIndex++
      if (!(at in refs)) refs[at] = { current: initial }
      return refs[at]
    },
    useEffect(fn, deps) {
      if (staticMode) return
      pendingEffects.push({ at: hookIndex++, fn, deps })
    },
  }
  const state = []
  const refs = []
  const effectRecords = new Map()
  const cleanups = []
  let staticMode = false
  let hookIndex = 0
  let pendingEffects = []
  let tree = null
  let scheduled = false
  let renderError = null
  let App = null

  function expand(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(expand)
    if (typeof node.type === 'function') {
      const previous = staticMode
      staticMode = true
      let out
      try { out = node.type(node.props ?? {}) } finally { staticMode = previous }
      return expand(out)
    }
    if (node.type === 'style') return { type: 'style', props: { children: [] } }
    const raw = node.props?.children
    const children = raw === undefined ? [] : (Array.isArray(raw) ? raw : [raw]).map(expand)
    return { type: node.type, props: { ...node.props, children } }
  }

  function render() {
    hookIndex = 0
    staticMode = false
    pendingEffects = []
    tree = expand(App({}))
    const effects = pendingEffects
    pendingEffects = []
    for (const effect of effects) {
      const previous = effectRecords.get(effect.at)
      const first = !effectRecords.has(effect.at)
      const changed = first || effect.deps === undefined || previous === undefined || previous.length !== effect.deps.length || effect.deps.some((dep, at) => !Object.is(dep, previous[at]))
      if (!changed) continue
      effectRecords.set(effect.at, effect.deps)
      const cleanup = effect.fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
  }
  function schedule() {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      try { render() } catch (problem) { renderError = problem }
    })
  }
  async function settle() {
    for (let i = 0; i < 8; i += 1) {
      await new Promise(resolve => setImmediate(resolve))
      if (renderError) throw renderError
    }
    if (renderError) throw renderError
  }

  // --- load client.js the way dsh does: window.__ModuleLoader__.load({ id, factory(require) }).
  let definition = null
  const windowObject = { __ModuleLoader__: { load(value) { definition = value } } }
  const context = vm.createContext({ window: windowObject, fetch: routeFetch, setTimeout, clearTimeout, console, queueMicrotask })
  new vm.Script(SOURCE, { filename: 'client.js' }).runInContext(context)
  assert.ok(definition, 'client.js registers its module')
  assert.equal(definition.id, 'refund-desk')
  const require = name => { assert.equal(name, 'react'); return React }
  require.async = spec => { assert.equal(spec, './client.kit.js'); return new Promise(() => {}) }
  const client = definition.factory(require)
  assert.equal(Array.from(client.inject).join(','), 'slots', 'the screen injects the slots service')
  let registration = null
  client.apply({
    slots: {
      inject(name, callback) { assert.equal(name, 'dsh-apps.apps'); callback() },
      register(target, component) { registration = { target, component } },
    },
  })
  assert.equal(registration.target.id, 'refund-desk')
  assert.equal(registration.target.label, 'Refund Desk')
  App = registration.component

  render()
  if (renderError) throw renderError

  return {
    calls, previews,
    stripeCalls,
    registration,
    settle,
    get tree() { return tree },
    get error() { return renderError },
    button(text) {
      const all = findAll(tree, node => node.type === 'button')
      return all.find(node => textContent(node) === text)
    },
    buttons() { return findAll(tree, node => node.type === 'button').map(node => ({ text: textContent(node), disabled: node.props.disabled === true })) },
    row(id) { return findAll(tree, node => node.type === 'tr' && node.props['data-charge-id'] === id)[0] },
    rowButton(id) {
      const row = this.row(id)
      if (!row) return undefined
      return findAll(row, node => node.type === 'button' && textContent(node) === 'Refund')[0]
    },
    panel() { return findAll(tree, node => node.props?.role === 'alertdialog')[0] },
    alert() { return findAll(tree, node => node.props?.role === 'alert')[0] },
    text(node) { return textContent(node) },
    async click(node) {
      assert.ok(node, 'the control to press exists')
      assert.equal(node.props.disabled === true, false, `control "${textContent(node)}" is enabled`)
      const result = node.props.onClick?.({ nativeEvent: { isTrusted: true } })
      if (result && typeof result.then === 'function') await result
      await settle()
      if (renderError) throw renderError
    },
    unmount() { for (const cleanup of cleanups) cleanup() },
  }
}

test('screen: pressing Refund only previews; the panel names the exact remaining amount, currency and charge id; Cancel sends no refund', async () => {
  const account = [
    chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd', description: 'Partly refunded order' }),
    chargeOf('ch_other', { amount: 5000, currency: 'eur', description: 'Untouched order' }),
  ]
  const screen = mount({ charges: () => account })
  await screen.settle()

  // Opening the app lists every charge once and writes nothing.
  assert.deepEqual(screen.calls, [{ action: 'list' }])
  assert.deepEqual(screen.stripeCalls.map(call => call.method), ['GET'])
  assert.equal(screen.text(findAll(screen.tree, node => node.type === 'output')[0]), '2 charges')
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false')
  assert.match(screen.text(screen.row('ch_part')), /Partly refunded order/)
  assert.match(screen.text(screen.row('ch_part')), /\$45\.00/)
  assert.equal(screen.rowButton('ch_part').props.disabled, false)
  assert.equal(screen.rowButton('ch_other').props.disabled, false)
  assert.equal(screen.panel(), undefined, 'no confirmation is shown before the user asks to refund')

  // Pressing Refund asks for a read-only preview of that one charge.
  await screen.click(screen.rowButton('ch_part'))
  assert.deepEqual(screen.calls.slice(1), [{ action: 'preview', chargeId: 'ch_part' }])
  assert.equal(screen.calls.some(call => call.action === 'Refund'), false, 'no refund action is sent by pressing Refund')
  assert.equal(screen.calls.some(call => 'confirmation' in call), false, 'no confirmation code is sent before the user confirms')
  assert.deepEqual(screen.stripeCalls.map(call => call.method), ['GET', 'GET'], 'the preview only reads Stripe')
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)

  const panel = screen.panel()
  assert.ok(panel, 'the confirmation panel is shown')
  assert.match(screen.text(panel), /Confirm refund/)
  const values = findAll(panel, node => node.type === 'dd').map(screen.text)
  const labels = findAll(panel, node => node.type === 'dt').map(screen.text)
  assert.deepEqual(labels, ['Charge ID', 'Currency', 'Remaining amount'])
  assert.deepEqual(values, ['ch_part', 'USD', '$35.00'], 'the panel shows the exact charge, currency code and remaining amount after the earlier $10.00 refund')
  assert.match(screen.text(panel), /Refund the remaining \$35\.00 USD \(3500 minor units\) on charge ch_part in full\? Nothing is sent to Stripe until you confirm\./)
  assert.equal(screen.text(panel).includes(KEY), false)
  // While the panel is open the row's Refund button is locked, and both choices are offered.
  assert.equal(screen.rowButton('ch_part').props.disabled, true)
  assert.equal(screen.rowButton('ch_other').props.disabled, true)
  assert.deepEqual(screen.buttons().map(button => button.text), ['Confirm refund', 'Cancel', 'Refund', 'Refund'])

  // Cancel closes the panel and sends nothing more: no refund request, no read, no write.
  const beforeCancel = screen.calls.length
  const stripeBeforeCancel = screen.stripeCalls.length
  await screen.click(screen.button('Cancel'))
  assert.equal(screen.panel(), undefined, 'Cancel closes the confirmation')
  assert.equal(screen.alert(), undefined, 'Cancel shows no error')
  assert.equal(screen.calls.length, beforeCancel, 'Cancel sends no route request of any kind')
  assert.equal(screen.stripeCalls.length, stripeBeforeCancel, 'Cancel sends nothing to Stripe')
  assert.equal(screen.calls.some(call => call.action === 'Refund'), false)
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false', 'nothing was refunded')
  assert.equal(screen.rowButton('ch_part').props.disabled, false, 'the row can be reviewed again')
  assert.equal(screen.rowButton('ch_other').props.disabled, false)

  // Another charge previews its own exact target: the whole €50.00, in EUR.
  await screen.click(screen.rowButton('ch_other'))
  assert.deepEqual(screen.calls.at(-1), { action: 'preview', chargeId: 'ch_other' })
  const otherPanel = screen.panel()
  assert.ok(otherPanel)
  assert.deepEqual(findAll(otherPanel, node => node.type === 'dd').map(screen.text), ['ch_other', 'EUR', '€50.00'])
  assert.match(screen.text(otherPanel), /€50\.00 EUR \(5000 minor units\) on charge ch_other/)
  await screen.click(screen.button('Cancel'))
  assert.equal(screen.panel(), undefined)
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)
  assert.equal(screen.stripeCalls.some(call => call.url.endsWith('/v1/refunds')), false)
  screen.unmount()
})

test('screen: only Confirm refund writes, with the preview\'s matching confirmation, and the row turns Refunded only after Stripe confirms', async () => {
  const account = [
    chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd', description: 'Partly refunded order' }),
    chargeOf('ch_other', { amount: 5000, currency: 'eur', description: 'Untouched order' }),
  ]
  const screen = mount({
    charges: () => account,
    control: {
      onWrite(target, init) {
        assert.equal(target.pathname, '/v1/refunds')
        const charge = new URLSearchParams(init.body).get('charge')
        assert.equal(charge, 'ch_part')
        return jsonResponse(200, { id: 're_part', object: 'refund', amount: 3500, charge, currency: 'usd', status: 'succeeded' })
      },
    },
  })
  await screen.settle()
  await screen.click(screen.rowButton('ch_part'))
  const panel = screen.panel()
  assert.ok(panel)

  // Pressing Refund and waiting for the preview wrote nothing; the write happens on this press.
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)
  const confirm = screen.button('Confirm refund')
  assert.ok(confirm)
  await confirm.props.onClick({ nativeEvent: { isTrusted: false } })
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)
  await screen.click(confirm)

  assert.deepEqual(screen.calls, [
    { action: 'list' },
    { action: 'preview', chargeId: 'ch_part' },
    { action: 'Refund', chargeId: 'ch_part', confirmation: screen.previews[0] },
  ])
  const posts = screen.stripeCalls.filter(call => call.method === 'POST')
  assert.equal(posts.length, 1, 'exactly one refund is written')
  assert.equal(posts[0].url, `${BASE}/v1/refunds`)
  assert.equal(posts[0].body, 'charge=ch_part', 'only the charge id is sent; Stripe refunds the remaining $35.00')
  assert.equal(posts[0].idempotencyKey, 'refund-desk-full-ch_part')
  const confirmation = screen.calls[2].confirmation
  assert.equal(confirmation, screen.previews[0], 'the exact code from the preview is what is confirmed')
  assert.equal(screen.calls[2].chargeId, 'ch_part')
  assert.equal(screen.calls[2].action, 'Refund')

  // After Stripe confirms: the panel is gone, the pressed row reads Refunded and offers no button,
  // and the other charge is untouched.
  assert.equal(screen.panel(), undefined)
  assert.equal(screen.alert(), undefined)
  assert.equal(screen.row('ch_part').props['data-refunded'], 'true')
  assert.match(screen.text(screen.row('ch_part')), /Refunded/)
  assert.equal(screen.rowButton('ch_part'), undefined, 'a refunded charge has no Refund button')
  assert.equal(screen.row('ch_other').props['data-refunded'], 'false')
  assert.equal(screen.rowButton('ch_other').props.disabled, false)
  assert.equal(screen.text(findAll(screen.tree, node => node.type === 'output')[0]), '2 charges')
  assert.equal(screen.stripeCalls.filter(call => call.method === 'POST').length, 1, 'no further write after confirmation')
  screen.unmount()
})

test('screen: a preview that is refused shows the reason, opens no confirmation and writes nothing', async () => {
  let account = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd', description: 'Partly refunded order' })]
  const screen = mount({ charges: () => account })
  await screen.settle()
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false')

  // Before the button is pressed, someone else refunds the rest of the charge.
  account = [chargeOf('ch_part', { amount: 4500, amount_refunded: 4500, refunded: true, currency: 'usd', description: 'Partly refunded order' })]
  await screen.click(screen.rowButton('ch_part'))

  assert.deepEqual(screen.calls, [{ action: 'list' }, { action: 'preview', chargeId: 'ch_part' }])
  assert.equal(screen.panel(), undefined, 'there is nothing to confirm, so no panel opens')
  const alert = screen.alert()
  assert.ok(alert, 'the refusal is shown')
  assert.match(screen.text(alert), /Charge ch_part has already been refunded in full/)
  assert.match(screen.text(alert), /\$45\.00 USD refunded of \$45\.00 USD/)
  assert.match(screen.text(alert), /no refund was previewed/)
  assert.equal(screen.text(alert).includes('refund-desk:confirm:'), false, 'no confirmation code is shown or stored')
  assert.equal(screen.calls.some(call => 'confirmation' in call), false)
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false, 'nothing was written')
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false', 'the row stays as it was')
  assert.equal(screen.rowButton('ch_part').props.disabled, false, 'the row is still actionable')
  assert.deepEqual(screen.buttons().map(button => button.text), ['Refund'])

  // A fresh listing later still offers the row; a new press previews again and clears the old error.
  account = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd', description: 'Partly refunded order' })]
  await screen.click(screen.rowButton('ch_part'))
  assert.equal(screen.alert(), undefined, 'the previous error is cleared')
  assert.ok(screen.panel())
  assert.deepEqual(findAll(screen.panel(), node => node.type === 'dd').map(screen.text), ['ch_part', 'USD', '$35.00'])
  assert.equal(screen.stripeCalls.some(call => call.method === 'POST'), false)
  screen.unmount()
})

test('screen: a refused or unconfirmed refund keeps the row actionable; free text "already refunded" never shows Refunded', async () => {
  const account = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd', description: 'Partly refunded order' })]
  let reply = 'free-text'
  const screen = mount({
    charges: () => account,
    control: {
      onWrite() {
        if (reply === 'free-text') {
          // A refusal that only says "already refunded" in prose, without Stripe's exact error code.
          return jsonResponse(400, { error: { type: 'invalid_request_error', message: 'This charge has already been refunded.' } })
        }
        if (reply === 'declined') return jsonResponse(402, { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } })
        return jsonResponse(200, { id: 're_part', object: 'refund', amount: 3500, charge: 'ch_part', currency: 'usd', status: 'succeeded' })
      },
    },
  })
  await screen.settle()

  // First confirmed attempt: Stripe refuses with free text that happens to say "already refunded".
  await screen.click(screen.rowButton('ch_part'))
  await screen.click(screen.button('Confirm refund'))
  let alert = screen.alert()
  assert.ok(alert, 'the refusal is shown')
  assert.match(screen.text(alert), /Stripe refused the refund for ch_part \(HTTP 400\): This charge has already been refunded\./)
  assert.match(screen.text(alert), /was not marked as refunded/)
  assert.doesNotMatch(screen.text(alert), /^Refunded/)
  assert.equal(screen.panel(), undefined, 'the confirmation closes after a refusal')
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false', 'free text never marks the row Refunded')
  assert.equal(screen.rowButton('ch_part').props.disabled, false, 'the row can be tried again')
  assert.equal(screen.stripeCalls.filter(call => call.method === 'POST').length, 1)

  // A second confirmed attempt is declined with a card error: again the row is kept and the reason shown.
  reply = 'declined'
  await screen.click(screen.rowButton('ch_part'))
  assert.ok(screen.panel(), 'the panel reopens from a fresh preview')
  await screen.click(screen.button('Confirm refund'))
  alert = screen.alert()
  assert.match(screen.text(alert), /Stripe refused the refund for ch_part \(HTTP 402\): card_declined: Your card was declined\./)
  assert.equal(screen.row('ch_part').props['data-refunded'], 'false')
  assert.equal(screen.rowButton('ch_part').props.disabled, false)
  assert.equal(screen.stripeCalls.filter(call => call.method === 'POST').length, 2)

  // The third confirmed attempt succeeds: only now does the row read Refunded.
  reply = 'succeeded'
  await screen.click(screen.rowButton('ch_part'))
  await screen.click(screen.button('Confirm refund'))
  assert.equal(screen.alert(), undefined)
  assert.equal(screen.panel(), undefined)
  assert.equal(screen.row('ch_part').props['data-refunded'], 'true')
  assert.match(screen.text(screen.row('ch_part')), /Refunded/)
  assert.equal(screen.rowButton('ch_part'), undefined)
  const posts = screen.stripeCalls.filter(call => call.method === 'POST')
  assert.equal(posts.length, 3)
  // All three attempts confirmed the same target, so the host reused one Idempotency-Key.
  assert.deepEqual(posts.map(call => call.idempotencyKey), ['refund-desk-full-ch_part', 'refund-desk-full-ch_part', 'refund-desk-full-ch_part'])
  assert.deepEqual(posts.map(call => call.body), ['charge=ch_part', 'charge=ch_part', 'charge=ch_part'])
  screen.unmount()
})
