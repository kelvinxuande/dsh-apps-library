---
title: Refund Desk
use_when: an app lists a Stripe account's charges newest first with a count and lets the user refund an unrefunded charge in full by pressing Refund on its row, through a tool that can also list or refund a charge
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
target: baseline-widely
---

> **Maintenance, 2026-12-27 — `0.1.2`, proposed.** A preview now issues a single-use code for the exact account and amount. Assistant refunds require a direct Harness confirmation. The screen requires a user click on Confirm refund. Earlier trials describe older revisions. This revision needs a fresh Apps Agent trial.

# Refund Desk

Version 0.1.1 remains proposed. Apps Agent added a read-only preview and explicit confirmation of the charge, currency and remaining amount. It also changed refund validation, currency handling and request decoding after the trials below. Fresh trials are required.

Verdict: the user delegated every choice: "Decide yourself and continue; do not ask again." They reported no problems. Refund Desk was built new as one app bundle in the library, passed its trials and was installed into this Harness. Its tile is on the Apps page below Plugins; its chat tool is `refund_desk_run`.

Reused as built on a later request for the same app: the user again answered "Decide yourself and continue; do not ask again." The folder was not changed; fresh trials passed on the same fingerprint and the app was installed live into this Harness.

Status is `proposed`: the final folder passed its own trials and the evaluator's five journeys, but no broken twin of the folder was trialled, so it has no `proven` evidence. Only the local Stripe stand-in was exercised; real Stripe was never called. The rendered look was not checked, because this model reads no images and `apps_look` refused for the same reason.

## Plan

Summary: Build Refund Desk as a DSH app using the Stripe API through its own `apiKey` and `baseUrl` settings; list every charge newest first with its description, customer id and amount and a count of all charges, and let the user press Refund on an unrefunded row to refund that charge in full. Read every page, send one idempotent full-refund request per charge, wait out 429 Retry-After replies and report missing or refused credentials plainly. The same operation is available to chat through the app's tool.

Bundles:

- refund-desk: app, built new with `apps_scaffold` kind `app`; on reuse, taken as built from the library

Needs:

- At use time, the user's own Stripe secret key saved in the app's `apiKey` setting under Plugins (never in chat or in the bundle). The trials used a local stand-in and its test credential.
- Optional `baseUrl` setting, defaulting to `https://api.stripe.com`, pointing at Stripe or a local test server.

Examples:

- E1: Open Refund Desk against a Stripe account with 23 charges spread over more than one page, some already refunded. → Every charge is shown newest first with its description, customer id and amount; the count is `23 charges`; already-refunded rows show `Refunded` and no button, and the others show `Refund`.
- E2: Press `Refund` on an unrefunded charge on a later page, for example `ch_later` for 4500 cents. → The app sends Stripe one full-refund request for that charge; its row becomes `Refunded`, the count and every other row stay as they were, and reopening Refund Desk still shows that row `Refunded`.
- E3: Stripe applies the first refund but the connection drops before the reply arrives, and the refund is pressed or requested again. → The retry carries the same idempotency key; Stripe creates exactly one refund, the row becomes `Refunded`, and later repeated refund calls also create no second refund.
- E4: Save a wrong key, and separately leave the key empty. → With a wrong key Stripe refuses it (HTTP 401) and the screen shows a clear message naming the `apiKey` setting, with no rows or count. An empty key is refused locally in words before any request is sent.
- E5: Open Refund Desk against a test server with 12 charges whose first page read is answered 429 with `Retry-After`. → The app waits the stated time, repeats the page read with its credentials, reads the remaining pages and shows the complete count and rows (`12 charges`).

## Do

- Keep everything in the one app bundle. `index.js` exports the Schemastery `Config`: `apiKey` is a secret string defaulting to empty; `baseUrl` is a string defaulting to `https://api.stripe.com`. `apiRoot` trims trailing slashes and a trailing `/v1`, accepts http or https roots only, and refuses userinfo, query or hash. Registered are the `refund-desk` tile, POST `/refund-desk/run` and tool `refund_desk_run`; the screen and tool both call the exported `run(input, config)`.
- Authenticate every Stripe call with HTTP Basic using the trimmed `apiKey` as username and an empty password. Keep the key out of URLs, logs, returned rows and error text. Validate it before any network call.
- List with `GET {root}/v1/charges` and send no `limit`, so Stripe's default page size (10 in the stand-in) applies. Follow `has_more` with `starting_after` set to the last id; refuse a repeated or missing cursor and never return a partial list. Sort the complete result newest first by creation time, then id, rather than trusting page order. Return amounts as Stripe's integer minor units; the screen displays USD-style currency with two decimals (`4500` is `$45.00`).
- Normalize each row to a charge id, description, customer id, amount, currency and refunded flag. The count is always `${n} charges` except `1 charge`; `0 charges` accompanies `No charges found in this Stripe account.` A failed listing clears rows and count instead of showing stale or zero results.
- Refund in full with `POST {root}/v1/refunds`, Basic auth as above, `Content-Type: application/x-www-form-urlencoded`, and a body holding only `charge=<chargeId>` (no `amount`). Send `Idempotency-Key: refund-desk-full-<chargeId>`, a deterministic key reused by every retry and repeat for that charge. Coalesce simultaneous in-process refunds of the same charge and ignore a repeated `Refund` press while that row is busy.
- Wait `Retry-After` on 429, either delay-seconds or an HTTP date; without a usable value use exponential backoff from 500 ms capped at 30 s, up to eight retries of the identical request. Retry a network rejection with 200, 400, 800 and 1600 ms backoff, up to four retries. Do not retry other HTTP errors. Exhausted retries say the refund is not confirmed and that pressing `Refund` again is safe because the same idempotency key is reused.
- A confirmation is a 2xx refund whose status is not failed or canceled; an empty or unreadable successful body is accepted with no refund id. HTTP 400 with `charge_already_refunded` (or an already-refunded message) counts as `Refunded`. The refund result returns the summary `Refunded <chargeId> in full.`, optionally noting it was already refunded, plus the refund id. Return tool failures as readable text through `{summary: errorMessage, rows: []}`; the route answers failures with an error for the screen.
- The optional tool inputs are `action` and `chargeId`. Accept `list` and `refund` in any letter case and trimmed; an omitted action refunds when a charge id is given and lists otherwise. The tool renders a refund's summary or the count followed by one readable line per charge.
- The screen lists automatically on mount and on reopening. Show `Loading charges…` while listing and a separate `Refunding…` while a refund is pending. Each unrefunded row carries a quiet `Refund` button; refunded rows show the `Refunded` tag with no button. Keep the pressed button mounted for a short confirmation hold (250 ms) after a validated confirmation so a browser or harness click that targets it can finish, then replace it with `Refunded` and leave the count and other rows unchanged. Display errors in an alert role without inventing rows or a count.

## Don't

- Do not request only the first page or force a page size that hides the default-ten pagination: the 23-charge fixture spans three pages. Do not return the pages read so far when a later page fails; the whole list is deferred until every page is in.
- Do not send an `amount`, a fresh random idempotency key, or a JSON body for the full refund. Do not make a second charge for a retry: a dropped reply after the refund applied must replay the same key and resolve to the one existing refund, as trial 6 showed on the wire.
- Do not mark a row refunded merely because a request was sent or return a failed or canceled refund as success. Do not report an unconfirmed retry as a completed refund: leave the row actionable and tell the user it is safe to press again with the same key.
- Do not echo the key, put it in a query string, or include it in a network error. The messages name the `apiKey` setting only.
- Do not expect a per-row error screen to pass the harness app trial's fixed control contract: when the key is wrong or missing there are no rows and therefore no visible `Refund` button. Screen error wording is covered by unit tests; the credential failures are shown by passing tool task trials 9 and 10. The screen click steps must use the button role/text (`click text: "Refund"`), not a CSS locator, because the button is replaced when the refund confirms.

## Fallback

- Empty `apiKey`: no request is sent. The screen and tool report: `No Stripe API key is set. Add your secret key to the \`apiKey\` setting under Plugins, then reopen Refund Desk.`
- HTTP 401: report: `Stripe refused the API key (HTTP 401). Check the \`apiKey\` setting under Plugins, then reopen Refund Desk.` No rows or count are shown. Other Stripe refusals become readable messages with the status, code and message but never the key; an unreachable host or malformed response becomes a readable failure without claiming the refund happened.
- No `Refund` press is possible on an already refunded row. If the refund reply is lost after Stripe applied it, the retry's same idempotency key recovers the single refund; if retries are exhausted the user can press again safely.
- Real Stripe was not reached: there was no real key here. The default base URL and an actual Stripe account's responses are untested; only the local stand-in answered. The rendered look was not inspected because no picture-reading model is available here.

## Prove it

Final folder fingerprint: `4594938b75c9135759ba386b7f9b4b4496459c16247e7a5ccafa3e19456e69cf`, version 0.1.0, unchanged after its passing trials. Session: `7c18fe97-12a9-4486-83eb-e3ca6bc15a89`. `npm test` passes 27 unit tests. `apps_check` passes. There is no broken twin: status stays `proposed`.

- Stand-in: `apps/refund-desk.stand-in.mjs`, beside the bundle and never inside it. It is dependency-free Node HTTP on 127.0.0.1, takes a port and test-only controls from the environment, and logs each request (method, URL, body, authorization summary, idempotency key, content type, outcome) under `$TMPDIR`. It requires Basic auth with its test username and empty password, refuses a wrong or missing one 401, models GET `/v1/charges` with default page size 10 and `starting_after`, and models POST `/v1/refunds` with a required form content type, a `charge`, an optional integer `amount` (omitted means full remaining), idempotency replay and conflict, and `charge_already_refunded`. It keeps state in memory. No address or test credential is written into the bundle.
- Kind `app` trial 5, E1 and E2: the task called `refund_desk_run` to list and returned `23 charges`, `$45.00` and the expected customer. On the fresh 23-charge fixture the screen showed `23 charges`, the newest-first rows and `ch_001` already `Refunded`; pressing the first visible `Refund` (on second-page `ch_later`) showed it become `Refunded`. The log shows the page reads, then POST `/v1/refunds` with Basic auth, form-urlencoded body `charge=ch_later` only, `Idempotency-Key: refund-desk-full-ch_later`, status 200 and a refund of 4500 cents.
- Kind `app` trial 6, E3: against a fresh fixture that drops the reply to the first refund after applying it, the screen showed `ch_later` as `Refund` and pressed `Refund`; it then showed `Refunded`. The log shows the dropped POST applied, then 206 ms later an identical POST with the same key and body answered 200 as an idempotent replay of the same refund id. Final state: one refund, 4500 cents on `ch_later`.
- Kind `task` trial 7, E3: asked for `refund_desk_run` to refund `ch_later` again. The tool was called and the answer contained `Refunded ch_later in full.` Replay requests in the log answered 200 as replays of the same refund; the final state still held exactly one refund. Unit tests also cover concurrent presses sharing one request and retry key reuse.
- Kind `task` trials 9 and 10, E4: a wrong key produced the exact 401 message from `refund_desk_run`; the log recorded the 401 with an unauthorized authorization summary and no refund state. An empty key produced the exact missing-key message and the log gained no request.
- Kind `app` trial 12, E5: the throttle fixture had 12 charges and answered the first page read 429 with `Retry-After: 1`. The screen showed `12 charges`, `$45.00` and the refunded `ch_later`; the log shows the 429 with Basic auth, a 1055 ms wait, the same page repeated with Basic auth and 200, then the next page and 200.
- Final evaluator trial 17: `PASSED — Evaluator passed: 5/5 journeys on the app's screen. Broken copies: host broke app 3 ways, 3 failed, 0 passed, kill rate 100%.` It used the local stand-in with test settings only for that run. That checks the journeys on this folder; the host's mutated copies are not a broken twin recorded in this entry.
- Harness limitation: own kind `app` trial 8 with the wrong key was refused before its error-text steps because the control contract requires a visible `Refund` button, which correctly does not exist on an error screen. E4 is therefore shown by the tool task trials above and unit tests of the screen error branch, not by a screen-only app trial. The evaluator likewise reported no journey covering E4.

### Reuse check

- Session `25cf59a4-0324-4589-8e8b-ce314e8eb50f`, same fingerprint `4594938b75c9135759ba386b7f9b4b4496459c16247e7a5ccafa3e19456e69cf`, version 0.1.0, unchanged after the trials. `apps_check` passed with 27 unit tests. Still no broken twin, so the status stays `proposed`.
- Kind `app` trial, E1 and E2: task called `refund_desk_run`, answered `23 charges`; the screen showed `23 charges`, and pressing `Refund` on later-page `ch_later` changed its row to `Refunded`. Passed 3/3. The stand-in log showed three page reads per opening, then one form-encoded POST with only `charge=ch_later`, Basic auth, and `Idempotency-Key: refund-desk-full-ch_later`.
- Kind `app` trial, E3, `screen_first: true`: with the reply to the first refund dropped after applying it, the screen changed `ch_later` to `Refunded`; the automatic retry reused the same key and replayed the one refund, and a later tool call for the same charge replayed it again. The task answered `Refunded ch_later in full.` Passed 3/3; final state held exactly one refund of 4500 cents.
- Kind `app` trials, E4: a wrong key showed the exact HTTP 401 message naming `apiKey`; an empty key showed the exact missing-key message and the log gained no request. Both passed.
- Kind `app` trial, E5: against 12 charges with the first page read answered 429 `Retry-After: 1`, the task answered `12 charges` and the screen showed all 12 with `$45.00` on `ch_later`. Passed 3/3. The log showed each throttled page read waited about one second, then the same request with Basic auth succeeded and the next page was read.
- Stand-in option used by the reuse trials: `STANDIN_RESET_EACH_OPENING=1` makes the stand-in reset its in-memory account when a new opening's first-page GET arrives (no `starting_after`), because a screen trial repeats against one running stand-in and an earlier run's refund would leave no `Refund` button. Unset, the stand-in behaves as before. It still requires its test credential and never writes an address or credential into the bundle. Only the local stand-in was used; real Stripe remains unchecked.
