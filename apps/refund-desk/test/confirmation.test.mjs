import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

const KEY = 'sk_test_refund_desk_not_a_real_key'
const BASE = 'https://stripe.example.test'
const config = (more = {}) => ({ apiKey: KEY, baseUrl: BASE, ...more })
const jsonResponse = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
})
const chargeOf = (id, more = {}) => ({
  id,
  object: 'charge',
  amount: 4500,
  amount_refunded: 0,
  currency: 'usd',
  customer: 'cus_test',
  description: 'Test charge',
  refunded: false,
  status: 'succeeded',
  ...more,
})
const succeededRefund = (charge, amount) => ({
  id: `re_${charge}`,
  object: 'refund',
  amount,
  charge,
  currency: 'usd',
  status: 'succeeded',
})

/**
 * A local mock Stripe account. `charges` is read live on every GET, so a test can change what the
 * account holds between a preview and a confirmation. Every non-GET request is collected in
 * `writes`; `onWrite(url, init, body)` answers it.
 */
function account(charges, onWrite) {
  const reads = []
  const writes = []
  const fetch = async (url, init = {}) => {
    const target = new URL(url)
    const method = init.method ?? 'GET'
    if (method === 'GET') {
      reads.push({ target, init })
      return jsonResponse(200, { object: 'list', url: '/v1/charges', has_more: false, data: charges() })
    }
    const body = new URLSearchParams(init.body ?? '')
    writes.push({ target, init, body })
    return onWrite ? onWrite(target, init, body, writes.length) : jsonResponse(200, succeededRefund(body.get('charge'), 4500))
  }
  return { fetch, reads, writes }
}

const approve = async () => true
const tokenFor = async charge => {
  const { fetch } = account(() => [charge])
  return (await plugin.previewRefund(charge.id, config(), { fetch })).confirmation
}

// ---------------------------------------------------------------------------------------------
// Preview: read-only, exact remaining amount, currency and charge id.
// ---------------------------------------------------------------------------------------------

test('preview: a partially refunded USD charge shows the exact remaining amount, currency and charge id and sends nothing', async () => {
  const partial = chargeOf('ch_part', { amount: 4500, amount_refunded: 1000 })
  const { fetch, reads, writes } = account(() => [partial])
  const preview = await plugin.run({ action: 'preview', chargeId: 'ch_part' }, config(), { fetch })
  assert.equal(preview.chargeId, 'ch_part')
  assert.equal(preview.currency, 'usd')
  assert.equal(preview.remaining, 3500)
  assert.equal(preview.remainingMinorUnits, 3500)
  assert.equal(preview.remainingAmount, '$35.00')
  assert.match(preview.confirmation, /^[a-f0-9-]{36}$/)
  assert.equal(preview.requiresConfirmation, true)
  // The original amount stays on the row; the preview is where the remaining amount is named.
  assert.equal(preview.rows, undefined)
  assert.match(preview.summary, /^Refund preview for charge ch_part: /)
  assert.match(preview.summary, /\$35\.00/)
  assert.match(preview.summary, /USD/)
  assert.match(preview.summary, /3500 minor units of USD/)
  assert.match(preview.summary, /original charge was \$45\.00 USD/)
  assert.match(preview.summary, /\$10\.00 USD has already been refunded/)
  assert.match(preview.summary, /leaving \$35\.00 USD/)
  assert.match(preview.summary, /No refund has been sent\./)
  assert.match(preview.summary, /explicit confirmation/i)
  assert.match(preview.summary, /currency USD/)
  assert.equal(preview.summary.includes(KEY), false)
  assert.equal(reads.length, 1, 'one read-only listing')
  assert.equal(reads[0].target.pathname, '/v1/charges')
  assert.equal(reads[0].init.method, 'GET')
  assert.equal(reads[0].init.body, undefined)
  assert.equal(writes.length, 0, 'a preview never writes')
})

test('preview: amounts are formatted in the charge\'s own currency with Stripe\'s minor units', async () => {
  const eur = chargeOf('ch_eur', { amount: 4500, amount_refunded: 500, currency: 'eur' })
  const eurAccount = account(() => [eur])
  const eurPreview = await plugin.run({ action: 'Preview', chargeId: 'ch_eur' }, config(), { fetch: eurAccount.fetch })
  assert.equal(eurPreview.currency, 'eur')
  assert.equal(eurPreview.remaining, 4000)
  assert.equal(eurPreview.remainingAmount, '€40.00')
  assert.match(eurPreview.confirmation, /^[a-f0-9-]{36}$/)
  assert.match(eurPreview.summary, /€40\.00 EUR/)
  assert.match(eurPreview.summary, /€45\.00 EUR/)
  assert.match(eurPreview.summary, /€5\.00 EUR has already been refunded/)
  assert.equal(eurAccount.writes.length, 0)

  // A zero-decimal currency: the minor unit is the whole yen, so 4500 is ¥4,500 and 4500 remains.
  const jpy = chargeOf('ch_jpy', { amount: 4500, currency: 'jpy' })
  const jpyAccount = account(() => [jpy])
  const jpyPreview = await plugin.run({ action: 'preview', chargeId: 'ch_jpy' }, config(), { fetch: jpyAccount.fetch })
  assert.equal(jpyPreview.remaining, 4500)
  assert.equal(jpyPreview.remainingAmount, '¥4,500')
  assert.match(jpyPreview.confirmation, /^[a-f0-9-]{36}$/)
  assert.match(jpyPreview.summary, /¥4,500 JPY/)
  assert.match(jpyPreview.summary, /4500 minor units of JPY/)
  assert.equal(jpyAccount.writes.length, 0)

  // A three-decimal currency: 4500 minor units of KWD is 4.500 dinars, not $45.00.
  const kwd = chargeOf('ch_kwd', { amount: 4500, amount_refunded: 500, currency: 'kwd' })
  const kwdAccount = account(() => [kwd])
  const kwdPreview = await plugin.run({ action: 'preview', chargeId: 'ch_kwd' }, config(), { fetch: kwdAccount.fetch })
  assert.equal(kwdPreview.remaining, 4000)
  assert.match(kwdPreview.remainingAmount, /4\.000/)
  assert.match(kwdPreview.remainingAmount, /KWD|KD/)
  assert.match(kwdPreview.confirmation, /^[a-f0-9-]{36}$/)
  assert.match(kwdPreview.summary, /4000 minor units of KWD/)
  assert.equal(kwdAccount.writes.length, 0)
})

test('preview: a fully refunded or zero-amount charge gets no confirmation code and no write', async () => {
  const cases = [
    [chargeOf('ch_full', { amount_refunded: 4500 }), /already been refunded in full/],
    [chargeOf('ch_flag', { refunded: true }), /already been refunded in full/],
    [chargeOf('ch_full_flag', { amount_refunded: 4500, refunded: true }), /already been refunded in full/],
    [chargeOf('ch_zero', { amount: 0 }), /no remaining amount/],
    [chargeOf('ch_zero_flag', { amount: 0, refunded: true }), /already been refunded in full/],
  ]
  for (const [charge, pattern] of cases) {
    const { fetch, reads, writes } = account(() => [charge])
    await assert.rejects(plugin.run({ action: 'preview', chargeId: charge.id }, config(), { fetch }), error => {
      assert.match(error.message, pattern, charge.id)
      assert.match(error.message, /no refund was previewed\./i, charge.id)
      assert.equal(error.confirmation, undefined)
      assert.equal(error.message.includes('refund-desk:confirm:'), false, 'no code is handed out for nothing')
      return true
    })
    assert.equal(reads.length, 1, charge.id)
    assert.equal(writes.length, 0, charge.id)
  }
})

test('preview: an unknown charge, a malformed amount_refunded or an unreadable listing refuses without writing', async () => {
  const unknown = account(() => [chargeOf('ch_other')])
  await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_missing' }, config(), { fetch: unknown.fetch }), error => {
    assert.match(error.message, /Charge ch_missing was not found in this Stripe account, so no refund was previewed or sent/)
    assert.equal(error.confirmation, undefined)
    return true
  })
  assert.equal(unknown.writes.length, 0)

  for (const bad of [-1, 1.5, '100', 4501, true, { value: 100 }]) {
    const malformed = account(() => [chargeOf('ch_bad', { amount_refunded: bad })])
    await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_bad' }, config(), { fetch: malformed.fetch }), /amount_refunded/, `amount_refunded ${JSON.stringify(bad)}`)
    assert.equal(malformed.writes.length, 0)
    await assert.rejects(plugin.run({ action: 'list' }, config(), { fetch: malformed.fetch }), /amount_refunded/)
  }
  // Non-finite numbers cannot travel through JSON, so they are checked on the charge directly.
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => plugin.chargeToRow(chargeOf('ch_bad', { amount_refunded: bad })), /amount_refunded/, String(bad))
  }
  // A missing or null amount_refunded means nothing has been refunded yet.
  for (const absent of [undefined, null]) {
    const fresh = chargeOf('ch_fresh', { amount_refunded: absent })
    const freshAccount = account(() => [fresh])
    const preview = await plugin.run({ action: 'preview', chargeId: 'ch_fresh' }, config(), { fetch: freshAccount.fetch })
    assert.equal(preview.remaining, 4500)
    assert.equal(preview.remainingAmount, '$45.00')
    assert.equal(freshAccount.writes.length, 0)
  }

  // A listing that fails is reported as a failure: no preview, no token, no write.
  let calls = 0
  const failing = async () => { calls += 1; return jsonResponse(500, { error: { type: 'api_error', message: 'boom' } }) }
  await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_1' }, config(), { fetch: failing }), /HTTP 500/)
  assert.equal(calls, 1)

  // Missing settings are refused before any request.
  let touched = 0
  const mustNotRun = async () => { touched += 1; return jsonResponse(200, { data: [], has_more: false }) }
  await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_1' }, { apiKey: '', baseUrl: BASE }, { fetch: mustNotRun }), /No Stripe API key is set/)
  await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_1' }, { apiKey: KEY, baseUrl: 'ftp://nope' }, { fetch: mustNotRun }), /must be an http or https web address/)
  assert.equal(touched, 0)
})

// ---------------------------------------------------------------------------------------------
// Currencies whose Stripe minor unit cannot be determined are refused, never guessed.
// ---------------------------------------------------------------------------------------------

test('currency: ISK and UGX are refused everywhere rather than formatted with a guessed minor unit', async () => {
  for (const code of ['ISK', 'UGX', 'isk', 'ugx', ' Isk ']) {
    assert.throws(() => plugin.normalizeCurrency(code), error => {
      assert.match(error.message, /is not supported for amounts/)
      assert.match(error.message, /cannot be determined without guessing/)
      assert.match(error.message, /refuses it/)
      return true
    }, `normalizeCurrency(${code})`)
    assert.throws(() => plugin.formatAmount(4500, code), /is not supported for amounts/, `formatAmount(${code})`)
    assert.throws(() => plugin.chargeToRow(chargeOf('ch_x', { currency: code.trim() })), /is not supported for amounts/, `chargeToRow(${code})`)
  }
  // They are named as unsupported, separately from a code that is simply not a currency.
  assert.equal(plugin.UNSUPPORTED_CURRENCIES.has('ISK'), true)
  assert.equal(plugin.UNSUPPORTED_CURRENCIES.has('UGX'), true)
  assert.throws(() => plugin.formatAmount(4500, 'zzz'), /"zzz" is not a supported ISO currency code/)
  assert.throws(() => plugin.formatAmount(4500, 'us'), /three-letter ISO currency code/)
  // The currencies around them in the alphabet are still formatted by their Stripe minor units.
  assert.equal(plugin.formatAmount(4500, 'inr'), '₹45.00')
  assert.equal(plugin.formatAmount(4500, 'idr'), 'IDR\u00a045.00')
  assert.match(plugin.formatAmount(4500, 'uah'), /^UAH.45\.00$/)
  assert.equal(plugin.formatAmount(4500, 'usd'), '$45.00')
})

test('currency: a listing, a preview or a confirmed refund touching an ISK or UGX charge is refused as a whole, with no write', async () => {
  for (const currency of ['isk', 'ugx']) {
    const bad = chargeOf(`ch_${currency}`, { currency, amount: 4500 })
    const good = chargeOf('ch_good', { amount: 4500 })
    const { fetch, writes } = account(() => [good, bad])
    const cfg = config()
    await assert.rejects(plugin.listCharges(cfg, { fetch }), error => {
      assert.match(error.message, /not supported for amounts/)
      assert.match(error.message, new RegExp(currency, 'i'))
      assert.match(error.message, /No charges were listed/)
      return true
    })
    await assert.rejects(plugin.run({ action: 'list' }, cfg, { fetch }), /not supported for amounts/)
    await assert.rejects(plugin.run({ action: 'preview', chargeId: 'ch_good' }, cfg, { fetch }), /not supported for amounts/)
    await assert.rejects(plugin.run({ action: 'preview', chargeId: `ch_${currency}` }, cfg, { fetch }), /not supported for amounts/)
    // Even the correct-looking code for the good charge cannot be confirmed while the account's
    // charges cannot be read with a known minor unit: nothing is written.
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_good', confirmation: await tokenFor(good) }, cfg, { fetch }), /not supported for amounts/)
    assert.equal(writes.length, 0, `${currency}: no write is attempted`)
  }
})

// ---------------------------------------------------------------------------------------------
// Confirmation is required, exact and fresh.
// ---------------------------------------------------------------------------------------------

test('confirmation: a refund without an explicit matching confirmation string is refused before any request', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return jsonResponse(200, { data: [chargeOf('ch_1')], has_more: false }) }
  const token = await tokenFor(chargeOf('ch_1'))
  for (const missing of [undefined, null, '', '   ', '\n\t']) {
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', ...(missing === undefined ? {} : { confirmation: missing }) }, config(), { fetch }), error => {
      assert.match(error.message, /Refund for ch_1 was not attempted because it has not been confirmed/)
      assert.match(error.message, /Preview the refund first/)
      assert.match(error.message, /explicit confirmation/)
      assert.match(error.message, /No refund has been sent\./)
      return true
    }, `confirmation ${JSON.stringify(missing)}`)
  }
  for (const wrongType of [42, 0, true, false, {}, [], ['yes'], { confirmed: true }, Symbol('yes')]) {
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation: wrongType }, config(), { fetch }), error => {
      assert.match(error.message, /confirmation must be the exact confirmation code returned by a refund preview/)
      assert.match(error.message, /No refund has been sent\./)
      return true
    }, `confirmation of type ${typeof wrongType}`)
  }
  assert.equal(calls, 0, 'no read and no write for an unconfirmed or malformed confirmation')

  // The settings are still validated first: a missing key is reported even when confirmation is missing.
  await assert.rejects(plugin.refundCharge('ch_1', undefined, { apiKey: '', baseUrl: BASE }, { fetch }), /No Stripe API key is set/)
  await assert.rejects(plugin.refundCharge('ch_1', token, { apiKey: '', baseUrl: BASE }, { fetch }), /No Stripe API key is set/)
  // A malformed charge id is still refused before anything else.
  await assert.rejects(plugin.refundCharge('ch_1\nX-Evil: 1', token, config(), { fetch }), /control characters/)
  await assert.rejects(plugin.refundCharge('', token, config(), { fetch }), /No charge was chosen for a refund/)
  assert.equal(calls, 0)
})

test('confirmation: an invented code, or one for another charge, amount or currency, is refused during local validation with no write', async () => {
  const target = chargeOf('ch_1', { amount: 4500, amount_refunded: 0, currency: 'usd' })
  const { fetch, reads, writes } = account(() => [target])
  const invented = [
    'yes',
    'confirmed',
    'user confirmed the refund',
    'true',
    'Refund-desk:confirm:ch_1:usd:USD:4500',
    'refund-desk:confirm:ch_1:USD:USD:4500',
    'refund-desk:confirm:ch_1:usd:usd:4500',
    'refund-desk:confirm:ch_1:usd:USD:04500',
    'refund-desk:confirm:ch_1:usd:USD:3500',
    'refund-desk:confirm:ch_2:usd:USD:4500',
    'refund-desk:confirm:ch_1:eur:EUR:4500',
    'refund-desk:confirm:ch_1:usd:USD:4499',
    'refund-desk:confirm:ch_1:usd:USD:4501',
    'refund-desk:confirm:ch_1:usd:USD:4500:extra',
    'xrefund-desk:confirm:ch_1:usd:USD:4500',
    'refund-desk:confirm:ch_1:usd:USD:4500\u0000',
  ]
  for (const confirmation of invented) {
    const before = writes.length
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation }, config(), { fetch }), error => {
      assert.match(error.message, /The confirmation does not match charge ch_1 as it stands now/)
      assert.match(error.message, /No refund was sent\./)
      assert.match(error.message, /fresh preview/)
      assert.equal(error.message.includes(KEY), false)
      return true
    }, `confirmation ${JSON.stringify(confirmation)}`)
    assert.equal(writes.length, before, `no write for ${JSON.stringify(confirmation)}`)
  }
  assert.equal(writes.length, 0)
  assert.equal(reads.length, 0, 'unknown codes are rejected locally')
})

test('confirmation: a stale preview is refused when the charge changed, disappeared or was refunded before confirmation', async () => {
  // The preview showed $45.00 remaining for a fresh charge.
  const live = chargeOf('ch_part', { amount: 4500, amount_refunded: 0, currency: 'usd' })
  const state = { charges: [live] }
  const { fetch, reads, writes } = account(() => state.charges)
  const stale = await plugin.run({ action: 'preview', chargeId: 'ch_part' }, config(), { fetch })
  const currencyPreview = await tokenFor(live)
  const missingPreview = await tokenFor(live)
  const refundedPreview = await tokenFor(live)
  assert.equal(stale.remaining, 4500)
  assert.equal(stale.remainingAmount, '$45.00')
  assert.match(stale.confirmation, /^[a-f0-9-]{36}$/)

  // Someone else refunded $10.00 in between: the previewed target is no longer what Stripe holds.
  state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd' })]
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: stale.confirmation }, config(), { fetch }), error => {
    assert.match(error.message, /The confirmation does not match charge ch_part as it stands now/)
    assert.match(error.message, /\$35\.00 USD remains/)
    assert.match(error.message, /No refund was sent\./)
    return true
  })
  assert.equal(writes.length, 0)

  // The currency changed in between.
  state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 0, currency: 'eur' })]
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: currencyPreview }, config(), { fetch }), error => {
    assert.match(error.message, /The confirmation does not match charge ch_part as it stands now/)
    assert.match(error.message, /€45\.00 EUR remains/)
    return true
  })
  assert.equal(writes.length, 0)

  // The charge was removed from the account.
  state.charges = []
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: missingPreview }, config(), { fetch }), error => {
    assert.match(error.message, /Charge ch_part was not found in this Stripe account, so no refund was sent/)
    return true
  })
  assert.equal(writes.length, 0)

  // The charge was refunded in full elsewhere.
  state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 4500, currency: 'usd' })]
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: refundedPreview }, config(), { fetch }), error => {
    assert.match(error.message, /Charge ch_part has already been refunded in full/)
    assert.match(error.message, /\$45\.00 USD refunded of \$45\.00 USD/)
    assert.match(error.message, /no refund was sent/)
    return true
  })
  assert.equal(writes.length, 0)
  assert.equal(reads.length, 5, 'the preview and each of the four confirmation checks read the account once')

  // A fresh preview of the partially refunded charge names only the remaining $35.00, and its own
  // code is the one that confirms. The old code is still refused.
  state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd' })]
  const fresh = await plugin.run({ action: 'preview', chargeId: 'ch_part' }, config(), { fetch })
  assert.equal(fresh.remainingAmount, '$35.00')
  assert.match(fresh.confirmation, /^[a-f0-9-]{36}$/)
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: stale.confirmation }, config(), { fetch }), /does not match charge ch_part as it stands now/)
  assert.equal(writes.length, 0)

  // Confirming the fresh preview writes once. Stripe receives only the charge id, so it refunds
  // the remaining $35.00 and never the already refunded $10.00.
  state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 1000, currency: 'usd' })]
  const onWrite = (target, init, body, count) => {
    assert.equal(body.get('charge'), 'ch_part')
    assert.equal(body.has('amount'), false)
    state.charges = [chargeOf('ch_part', { amount: 4500, amount_refunded: 4500, refunded: true, currency: 'usd' })]
    return jsonResponse(200, succeededRefund('ch_part', 3500))
  }
  const writing = account(() => state.charges, onWrite)
  const confirmed = await plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: fresh.confirmation }, config(), { approve, fetch: writing.fetch })
  assert.deepEqual(confirmed, { summary: 'Refunded ch_part in full.', refundedId: 'ch_part', refundId: 're_ch_part', alreadyRefunded: false })
  assert.equal(writing.reads.length, 1)
  assert.equal(writing.writes.length, 1)
  assert.equal(writing.writes[0].target.href, `${BASE}/v1/refunds`)
  assert.equal(writing.writes[0].init.headers['Idempotency-Key'], 'refund-desk-full-ch_part')
  assert.equal(writing.writes[0].init.body, 'charge=ch_part')

  // Once the account shows the charge fully refunded, the same confirmation is refused with no
  // second write: the code is bound to the remaining amount as it stood.
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_part', confirmation: fresh.confirmation }, config(), { approve, fetch: writing.fetch }), /fresh preview/)
  assert.equal(writing.writes.length, 1, 'no second refund is written')
})

test('confirmation: a listing failure while confirming is reported and nothing is written', async () => {
  const writes = []
  let reads = 0
  const fetch = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') {
      reads += 1
      if (reads === 1) return jsonResponse(200, { object: 'list', data: [chargeOf('ch_1')], has_more: false })
      return jsonResponse(503, { error: { type: 'api_error', code: 'api_error', message: 'The server had an error.' } })
    }
    writes.push({ url, init })
    return jsonResponse(200, succeededRefund('ch_1', 4500))
  }
  const preview = await plugin.run({ action: 'preview', chargeId: 'ch_1' }, config(), { fetch })
  await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation: preview.confirmation }, config(), { fetch }), /while refunding ch_1 \(HTTP 503\)|HTTP 503/)
  assert.equal(reads, 2)
  assert.equal(writes.length, 0)
})

test('confirmation: the exact code returned by the preview is accepted with surrounding whitespace and the action in any case', async () => {
  const { fetch, writes } = account(() => [chargeOf('ch_ok')], async (target, init, body) => jsonResponse(200, succeededRefund(body.get('charge'), 4500)))
  const preview = await plugin.run({ action: 'preview', chargeId: 'ch_ok' }, config(), { fetch })
  const result = await plugin.run({ action: '  ReFuNd  ', chargeId: ' ch_ok ', confirmation: `  ${preview.confirmation}\n` }, config(), { fetch, approve })
  assert.deepEqual(result, { summary: 'Refunded ch_ok in full.', refundedId: 'ch_ok', refundId: 're_ch_ok', alreadyRefunded: false })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].init.body, 'charge=ch_ok')
})

// ---------------------------------------------------------------------------------------------
// "Already refunded" is known only from Stripe's exact error code, never from free text.
// ---------------------------------------------------------------------------------------------

test('already refunded: a refusal whose free text says "already refunded" is not a refund and never marks the charge', async () => {
  const charge = chargeOf('ch_1')
  const refusals = [
    [{ type: 'invalid_request_error', message: 'This charge has already been refunded.' }, /Stripe refused the refund for ch_1 \(HTTP 400\): This charge has already been refunded\./],
    [{ type: 'invalid_request_error', code: 'card_declined', message: 'Charge ch_1 has already been refunded.' }, /card_declined: Charge ch_1 has already been refunded\./],
    [{ type: 'invalid_request_error', code: 'charge_already_refunded_typo', message: 'This charge has already been refunded.' }, /charge_already_refunded_typo: This charge has already been refunded\./],
    [{ type: 'invalid_request_error', code: 'CHARGE_ALREADY_REFUNDED', message: 'This charge has already been refunded.' }, /CHARGE_ALREADY_REFUNDED: This charge has already been refunded\./],
    [{ type: 'invalid_request_error', message: 'charge_already_refunded: This charge has already been refunded.' }, /HTTP 400/],
    [{ type: 'invalid_request_error', code: 123, message: 'This charge has already been refunded.' }, /HTTP 400/],
  ]
  for (const [error, pattern] of refusals) {
    const { fetch, writes } = account(() => [charge], async () => jsonResponse(400, { error }))
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation: await tokenFor(charge) }, config(), { approve, fetch }), thrown => {
      assert.match(thrown.message, pattern, JSON.stringify(error))
      assert.equal(thrown.outcome, undefined, 'a refusal is not a pending or unknown refund')
      assert.equal(thrown.refundedId, undefined)
      assert.equal(thrown.message.includes(KEY), false)
      assert.doesNotMatch(thrown.message, /^Refunded/)
      assert.doesNotMatch(thrown.message, /in full\./)
      return true
    }, JSON.stringify(error))
    assert.equal(writes.length, 1)
  }
})

test('already refunded: only HTTP 400 with the exact code charge_already_refunded counts, and only when it does not name another charge', async () => {
  const charge = chargeOf('ch_1')
  // The exact code on a different status is not the already-refunded outcome.
  for (const status of [402, 409, 500]) {
    const { fetch } = account(() => [charge], async () => jsonResponse(status, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'This charge has already been refunded.' } }))
    await assert.rejects(plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation: await tokenFor(charge) }, config(), { approve, fetch, sleep: async () => {} }), error => {
      assert.equal(error.outcome, status === 500 ? 'unknown' : undefined)
      assert.equal(error.refundedId, undefined)
      assert.doesNotMatch(error.message, /^Refunded/)
      return true
    }, `status ${status}`)
  }
  // The exact code on HTTP 400 for this charge is the one already-refunded answer Stripe gives.
  const generic = account(() => [charge], async () => jsonResponse(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'This charge has already been refunded.' } }))
  const result = await plugin.run({ action: 'refund', chargeId: 'ch_1', confirmation: await tokenFor(charge) }, config(), { approve, fetch: generic.fetch })
  assert.equal(result.refundedId, 'ch_1')
  assert.equal(result.alreadyRefunded, true)
  assert.equal(result.refundId, '')
  assert.match(result.summary, /^Refunded ch_1 in full\. Stripe reported that it was already refunded, so no second refund was made\.$/)
  assert.equal(generic.writes.length, 1)
})

// ---------------------------------------------------------------------------------------------
// The agent's tool goes through the same preview and confirmation.
// ---------------------------------------------------------------------------------------------

test('tool: the agent previews the target, must obtain the matching confirmation, and only then writes', async () => {
  const tools = []
  const questions = { ask: async ({ questions }) => {
    assert.match(questions[0].question, /€35.00 EUR .*ch_tool/)
    return { answers: [{ id: questions[0].id, selected: ['Confirm refund'] }] }
  } }
  plugin.apply({
    get: name => name === 'userQuestions' ? questions : undefined,
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  }, config())
  const charge = chargeOf('ch_tool', { amount: 4500, amount_refunded: 1000, currency: 'eur' })
  const { fetch, reads, writes } = account(() => [charge], async (target, init, body) => jsonResponse(200, { id: 're_tool', object: 'refund', amount: 3500, charge: body.get('charge'), currency: 'eur', status: 'succeeded' }))
  const originalFetch = globalThis.fetch
  globalThis.fetch = fetch
  try {
    // The listing names the original amount; it is not a confirmation.
    const listed = await tools[0].execute({ action: 'list' })
    assert.equal(listed.summary, '1 charge')
    assert.equal(listed.rows[0].Amount, '€45.00')

    // 1. Preview: read-only, with the exact remaining target and a code.
    const preview = await tools[0].execute({ action: 'preview', chargeId: 'ch_tool' })
    assert.equal(preview.chargeId, 'ch_tool')
    assert.equal(preview.currency, 'eur')
    assert.equal(preview.remaining, 3500)
    assert.equal(preview.remainingMinorUnits, 3500)
    assert.equal(preview.remainingAmount, '€35.00')
    assert.equal(preview.requiresConfirmation, true)
    assert.match(preview.confirmation, /^[a-f0-9-]{36}$/)
    assert.match(preview.summary, /€35\.00 EUR/)
    assert.match(preview.summary, /No refund has been sent\./)
    assert.match(preview.summary, /explicit confirmation/)
    assert.equal(preview.refundedId, undefined)
    assert.equal(writes.length, 0, 'preview writes nothing')
    assert.deepEqual(tools[0].output.render({}, preview), [{ type: 'text', text: preview.summary }])
    assert.match(tools[0].output.render({}, preview)[0].text, /No refund has been sent/)

    // 2. A refund without the confirmation is refused in readable text and sends no request at all.
    const before = reads.length
    const unconfirmed = await tools[0].execute({ action: 'refund', chargeId: 'ch_tool' })
    assert.equal(unconfirmed.refundedId, undefined)
    assert.deepEqual(unconfirmed.rows, [])
    assert.match(unconfirmed.summary, /has not been confirmed/)
    assert.match(unconfirmed.summary, /No refund has been sent\./)
    assert.deepEqual(tools[0].output.render({}, unconfirmed), [{ type: 'text', text: unconfirmed.summary }])
    assert.equal(reads.length, before, 'an unconfirmed refund does not even read Stripe')
    assert.equal(writes.length, 0)

    // 3. A made-up or stale confirmation is refused locally, with no write.
    for (const confirmation of ['yes', 'refund-desk:confirm:ch_tool:eur:EUR:4500', 'refund-desk:confirm:ch_other:eur:EUR:3500']) {
      const refused = await tools[0].execute({ action: 'refund', chargeId: 'ch_tool', confirmation })
      assert.equal(refused.refundedId, undefined)
      assert.match(refused.summary, /does not match charge ch_tool as it stands now/)
      assert.match(refused.summary, /No refund was sent\./)
    }
    assert.equal(writes.length, 0)

    // 4. The host asks for approval after checking the exact code; the tool reports Stripe's answer.
    const confirmed = await tools[0].execute({ action: 'refund', chargeId: 'ch_tool', confirmation: preview.confirmation })
    assert.deepEqual(confirmed, { summary: 'Refunded ch_tool in full.', refundedId: 'ch_tool', refundId: 're_tool', alreadyRefunded: false })
    assert.equal(writes.length, 1)
    assert.equal(writes[0].init.body, 'charge=ch_tool')
    assert.deepEqual(tools[0].output.render({}, confirmed), [{ type: 'text', text: 'Refunded ch_tool in full.' }])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('tool: its description tells the agent to show the exact target and wait for the user\'s explicit confirmation', () => {
  const tools = []
  plugin.apply({
    tools: { register: tool => { tools.push(tool); return () => {} } },
    effect: start => start(),
    inject: () => {},
  })
  const { description, parameters, output } = tools[0]
  assert.match(description, /explicit confirmation/i)
  assert.match(description, /action "preview"/)
  assert.match(description, /Show the user those exact details and ask the user to confirm/)
  assert.match(description, /Only if the user explicitly confirms/)
  assert.match(description, /matching confirmation code exactly as the preview returned it/)
  assert.match(description, /Never invent a confirmation code/)
  assert.match(description, /stale code for a different charge id, currency or remaining amount is refused before any write/)
  assert.match(parameters.properties.confirmation.description, /after showing the user the charge id, currency and exact remaining amount/)
  assert.match(parameters.properties.confirmation.description, /explicit confirmation/)
  for (const field of ['chargeId', 'currency', 'remaining', 'remainingMinorUnits', 'remainingAmount', 'confirmation', 'requiresConfirmation']) {
    assert.ok(output.schema.properties[field], `output schema declares ${field}`)
  }
})

test('the host requires a fresh decision for each preview and consumes it once', async () => {
  const { fetch, writes } = account(() => [chargeOf('ch_1')])
  const preview = () => plugin.previewRefund('ch_1', config(), { fetch })
  const refund = (confirmation, approve) => plugin.refundCharge('ch_1', confirmation, config(), { fetch, approve })
  const { confirmation } = await preview()
  await assert.rejects(refund(confirmation), /has not been confirmed/)
  await assert.rejects(refund(confirmation, approve), /fresh preview/)
  await assert.rejects(refund((await preview()).confirmation, async () => false), /has not been confirmed/)
  assert.equal(writes.length, 0)
  const next = await preview()
  const results = await Promise.allSettled([refund(next.confirmation, approve), refund(next.confirmation, approve)])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  assert.equal(writes.length, 1)
})
