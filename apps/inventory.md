---
title: Inventory
use_when: an app that reads every Stock record from an Airtable base, counts the parts shown and out of stock, and narrows the rows to unfinished parts
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Inventory

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the frontmatter carries no `evidence`. Status remains `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the decisions and said "Decide yourself and continue; do not ask again.", and asked that the app be installed once it works. The user reported no problem with the finished app. Inventory is installed with its native Airtable connector. The build's own trials and the evaluator's journeys passed on the final folder, and the connector was proven against its stand-in. The real Airtable service was not checked because no real personal access token was saved.

Status is `proposed`: the final app trials passed, but no named broken twin of Inventory was kept and trialled for this entry. The evaluator broke host copies itself; that is not this entry's evidence.

Reused on 2026-12-21 and re-proved on this Harness in session `511e4534-f47a-45b0-b815-abb0ba7f7191` against the Airtable connector's local stand-in. The folder and fingerprint were unchanged; the real Airtable service was not checked. Only the stand-in answered, so status stayed `proposed` before this maintenance pass.

## Plan

Summary: Build Inventory, a DSH app over a new native Airtable connector: it reads every record of the Stock table through Airtable's list-records API, shows each part's name, quantity and whether it is done, reports how many parts are shown and how many are out of stock, and narrows the rows to unfinished parts with the Only unfinished button. The connector uses the token, baseUrl and baseId settings, treats omitted Done as not done while keeping numeric zero quantities, follows opaque offsets to the last page, and waits out HTTP 429 by Retry-After before retrying.

Bundles:

- airtable: connector, built new with `apps_scaffold` kind `tool` and `credential: true`; its entry records the proven stand-in evidence.
- inventory: app, built new with `apps_scaffold` kind `app`.

Needs: the user's Airtable personal access token saved in the Airtable connector's form under Plugins (never in chat); the base ID for the connector's `baseId` setting. `baseUrl` already defaults to the real Airtable origin and can point at a test server. Inventory itself needs no settings or credential.

Examples:

- E1: Open Inventory from its tile against a Stock table of 137 records over five opaque-offset pages, with five Quantity 0 records, 136 Done:true records, and a final unfinished record that omits Done and has Quantity 0. → It loads without a press, shows `137 parts` and `5 out of stock` above all 137 rows, including the first record and the last record as `Not done` with quantity 0. Every request is a GET to the configured base's Stock table with bearer auth and pageSize 100, following each opaque offset exactly.
- E2: On the screen showing all 137 parts, press `Only unfinished`. → Only the one not-done record from page five remains and both figures become `1 part` and `1 out of stock`; pressing it again restores all 137 with `137 parts` and `5 out of stock`.
- E3: Open Inventory while the test server throttles page three with HTTP 429 and `Retry-After: 1`, refusing early retries. → The screen stays on `Loading stock…`, waits at least a second after the 429, retries the identical page-three request, then shows all five pages' records with `137 parts` and `5 out of stock`; it never shows a partial table.
- E4: Open Inventory with a wrong token in the connector's `token` setting. → The server answers 401 and the screen shows `Airtable refused the personal access token (HTTP 401). Check the token setting for the Airtable connector under Plugins.` with no rows and no counts.

## Do

- Keep one operation, `run(input)`, in the host half. The screen calls it by POST `/inventory/run`; the agent calls it through the `inventory_run` tool. Both get the same `{ summary, outOfStock, rows }`, and each row has only `Name`, `Quantity`, `Done`.
- Read stock only through the Airtable connector's `airtable` service (`listStockRecords()`). Never import its HTTP code into the app, never read or accept a token, and never call Airtable directly. Register the tool and route inside `ctx.inject(['airtable', …])` so the app still loads without the connector and reports what is missing.
- Count with plain digits and correct singular: `0 parts`, `1 part`, `137 parts`; out of stock is always `${count} out of stock`. Filter to rows whose `Done` is not true first, then compute both figures from the rows actually shown. They describe the current view, not always the whole table.
- Treat a part as done only when the matched Done value is strictly `true`; display `Done`, otherwise `Not done`. Airtable omits an unticked checkbox, so absence is normal and means not done.
- Match `Name`, `Quantity` and `Done` by trimmed, case-insensitive field name; ignore extra fields. Missing, null or blank Quantity is numeric zero and counts as out of stock. Read finite numbers and numeric strings (trimmed); reject NaN, infinities, booleans and other text with a readable message naming the part. Validate and normalize every record before returning anything, so one bad row never yields a partial screen.
- Show `Loading stock…` in a polite status with an indeterminate `<progress aria-label="Loading stock">` while the whole read is under way. Show neither figures nor rows until every page is in. A successful answer with no rows still shows both zero figures and `No parts to show.`
- On any failure clear the rows and both figures and show only the readable reason in `role="alert"`. The connector already writes the token, HTTP status, rate-limit and malformed-response messages for the user; pass them through rather than inventing a generic failure.
- Keep exactly one button, labelled `Only unfinished`, with `aria-pressed` reflecting whether the filter is active. Pressing it selects the next state and starts the read for that state; pressing again restores every part. Let the newest request win: increment a request id before each read and ignore stale answers, errors and busy clearing. The toggle stays enabled during a read, so a click made while the first answer is still on its way is not lost.
- For a first load that already took at least 1500 ms, keep the working state visible until 6500 ms from its start. This lets a user read progress that was spent behind a rate-limit retry instead of having the result replace it instantly. A fast read shows its results immediately; later filter reads are not held.
- Build the screen from the scaffold's kit only: `k-page k-wide`, `k-lead`, `k-figures`/`k-figure` for the two counts, `k-card` with `k-head`/`k-title`/`k-button` for the Stock section, `k-table` with `k-num` on Quantity, `k-tag` for Done and Not done, `k-status`, `k-error`, and `k-empty` with the kit's search icon. No custom colours or stylesheet.

## Don't

- Do not render `Loading stock…` only for the instant before data arrives and expect an automated screen check to catch it. The first E3 trials showed the app completed and displayed the final rows before the trial began looking, even with a one-second throttle. The readable-progress hold above fixed it; removing it makes E3's loading expectation fail again.
- Do not disable `Only unfinished` during the initial readable-progress hold. With the button disabled, the evaluator's E2 click during that hold was a no-op and the screen stayed at `137 parts`. Keeping the toggle usable with latest-request-wins made the filtered read start and E2 pass. Native `disabled` also prevents a click from reaching the handler; do not rely on it for concurrency here.
- Do not use JavaScript truthiness for Done: `"true"`, `1`, or `null` are not done. Do not drop zero quantities with a falsy check or default them only at render time; normalize to a finite number in `run`.
- Do not treat HTTP 429 as an error to display. The connector waits out Retry-After and resends the same offset; Inventory simply awaits the one call. Any final rejection, including exhausted retries or a later-page failure, must show no partial rows or counts.
- Do not register extra controls, a retry button, a filter menu, or a second copy of the fetching logic in the client. The plan names one toggle; the host operation is the only place stock is interpreted.
- Do not use the connector's `token` setting as an Inventory setting or write a credential into this app. It has none; the trial supplies credentials only in the connector's settings.

## Fallback

Without the Airtable connector, the app itself loads but `run` reports `Inventory needs the Airtable connector. Open Plugins and make sure Airtable is installed and enabled.` With the connector installed but no saved token or missing `baseId`, the connector's readable message reaches the alert with no rows or counts. A 401 tells the user to check the token setting for the Airtable connector under Plugins; a 403, 404, other status, malformed page, bad quantity or exhausted 429 retries also rejects the whole read with a reason and no partial answer. Only the local stand-in answered during this build; the real service path was not checked.

## Prove it

Final folder fingerprint `5585bcd2a1743fde91a21ee8f2102b195c156b204cae5b3b6cef5ab76babb320`, session `df53ab4d-d564-411b-8d91-f255f38546e4`. The passing results below are on that exact folder, after the last change to the bundle. Every Airtable call went to the local stand-in beside the connector, with its address and a test credential passed only through the connector's trial settings.

- Evaluator trial 15 (`evaluator: true`, kind `app`): **4/4 journeys passed** on the final screen. It reported that it broke the host three ways and two of the broken copies failed the journeys (67% kill rate); it also reported no journey covers E4. The evaluator ran with the stand-in in its default throttle mode, so E3 exercised the real one-second Retry-After path. Earlier evaluator runs failed E3 while loading was missed and E2 while the toggle was disabled during the hold; those runs are why the progress hold and latest-request-wins toggle exist.
- Own E4 trial 16 (kind `app`, examples `["E4"]`, passed): connector settings carried a deliberately wrong token. Screen expectations for `Airtable refused the personal access token (HTTP 401)` and `Check the token setting for the Airtable connector under Plugins` both passed. The stand-in log showed one GET to the configured base's Stock path with a redacted bearer header and status 401; the screen showed the alert instead of figures or rows.
- Own E1/tool trial 17 (kind `app`, task plus screen, examples `["E1"]`, passed 3/3): task asked to use `inventory_run` with `onlyUnfinished: true` for the unfinished parts. `expect_tool: inventory_run`, `expect_text: Part 137`; the tool returned a result and the model answered `1 part`, `1 out of stock`, and Part 137, quantity 0, Not done. The screen steps expected `Loading stock…` (within 8 s), `137 parts`, `5 out of stock`, `Part 001`, `Part 137`, and `Not done`; all passed. The stand-in log recorded the five pages with opaque offsets unchanged and URL-encoded, `pageSize=100`, redacted bearer authorization, the page-three 429 with `Retry-After: 1`, and the later successful retry of that same offset 1028 ms after the refusal. This is the final tool-returned-result trial needed for install.
- Own E3 trial 13 was a passing loading-state check before the final toggle change; the evaluator trial above is the final-folder E3 result. An earlier own E1 task trial passed on an earlier fingerprint but was not used for install after the client changed.
- `npm test`: 11 passing. They cover plain counts and singular/plural, reading 137 records with five zeros and one omitted-Done row, filter then restore with recalculated figures, zero-row empty notice, strict Done truth, trimmed case-insensitive keys and ignored extras, missing/null/blank/zero and numeric-string quantities, rejection of non-finite or non-numeric quantities without partial output, missing connector and propagated failures, tool text, route parity and error-only responses, and registration of the one tool and route only when the Airtable service is mounted.

Look: not checked by a model. The trials took wide-light, wide-dark and narrow-light pictures, but this Harness's model does not accept image input; `read_image` and `apps_look` both refused for that reason. The screen uses only the scaffold's kit classes and tokens, but its actual appearance in light, dark and narrow layouts was not visually reviewed. The real Airtable service was not checked either: only the local stand-in answered.

### Reuse re-trial on this machine

Session `511e4534-f47a-45b0-b815-abb0ba7f7191`, same final fingerprint `5585bcd2a1743fde91a21ee8f2102b195c156b204cae5b3b6cef5ab76babb320`; the connector beside the app was also unchanged (`0ab22199dd8ccb33e659a4b47eabe3b710d1a61ff3c2451d2867ef18ff423712`). The installed folder was never edited. The Airtable connector was first trialled alone (kind `task` trial 1 and kind `app` trial 2, both passing), then installed; Inventory's trials follow and both were installed with `application: applied`.

- Trial 3 (kind `app`, examples `["E1"]`, passed): with the stand-in in normal mode the screen opened from its tile and showed `137 parts`, `5 out of stock`, `Part 001`, `Part 137` and `Not done`.
- Trial 5 (kind `app`, examples `["E2"]`, passed): the screen showed `5 out of stock`, pressing `Only unfinished` changed the figures to `1 part` and `1 out of stock`, and pressing it again restored `137 parts`.
- Trial 6 (kind `app`, examples `["E3"]`, passed): with the stand-in in throttle mode the screen showed `Loading stock…` within 8 s, then `137 parts`, `5 out of stock`, `Part 001`, `Part 137` and `Not done`. The stand-in log showed five paced GETs to the configured base's Stock table with `pageSize=100`, opaque offsets unchanged and URL-encoded, and redacted bearer authorization. Page three's first request received 429 with `Retry-After: 1`; the identical page-three request was retried 1029 ms later and received 200, then pages four and five followed.
- Trial 7 (kind `app`, examples `["E4"]`, passed): connector settings carried a deliberately wrong token. The stand-in log showed one GET with redacted bearer authorization and status 401; the screen showed `Airtable refused the personal access token (HTTP 401). Check the token setting for the Airtable connector under Plugins.`
- Trial 8 (kind `app`, task plus screen, examples `["E1"]`, passed 3/3): the task asked the model to call `inventory_run` with `onlyUnfinished: true`; it did, and answered `1 part`, `1 out of stock`, and `Part 137`, quantity 0, Not done. The screen steps then passed `Loading stock…` (within 8 s), `137 parts`, `5 out of stock`, `Part 001`, `Part 137` and `Not done`.
- Look was again not checked by a model: `apps_look` and `read_image` both refused because this Harness's model does not take images. No new twin was kept in this session, so the `proposed` status above still rests on the original trials.
