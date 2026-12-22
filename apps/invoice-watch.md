---
title: Invoice Watch
use_when: an app lists every invoice in one Xero organisation with number, contact and status, a count and a status filter
status: proven
evidence:
  - session: f7bba744-d66d-494b-b101-878418d31a2d
    trial: 1
    fingerprint: 093aaaa7a12a79274d1a7a58aa4c147f794f4011da894298159103f415deb90a
    twin:
      trial: 4
      fingerprint: 659f3e4d3556b1d9a57fc3376d6432c4cd5cbaf2f2db42dd38df30f07a608557
      broke: the invoice_watch_run tool reports "0 invoices" and drops every row
      failed_on: 'expected text in the answer: NO'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
target: baseline-widely
---

# Invoice Watch

Verdict: kept. Invoice Watch was first built new as one app bundle and installed into this Harness; in the later reuse verification below the user again delegated every choice and asked not to be questioned again: "Decide yourself and continue; do not ask again." They reported no problems. The unchanged bundle was reused as built, passed fresh trials in that session and was installed into this Harness. Its tile is on the Apps page below Plugins; its chat tool is `invoice_watch_run`.

Status is `proven` against the local Xero stand-in only: trial 1 below passed on the folder as it is, and broken twin trial 4 failed on the tool's result. The final folder also passed the evaluator's five journeys and fresh own app trials during reuse verification. Real Xero was not called and its responses are untested. The rendered look was not checked, because this model reads no images and both `read_image` and `apps_look` refused for that reason.

## Plan

Summary: Build Invoice Watch as one new DSH app bundle (no Xero connector or fitting app existed in the library) that reads every invoice of one Xero organisation through the Accounting API and shows the number, contact name and status as rows, with a count above them and a Status + Apply filter. Xero OAuth is handled in the app: it gets an access token by redeeming the `refreshToken` setting with `clientId` and `clientSecret` at `identityBaseUrl`, refreshes on any 401 and keeps the rotated refresh token for later refreshes, fetches the organisation's tenant id from the connections endpoint and sends it as `Xero-Tenant-Id` on every accounting call, asks for JSON with `Accept`, takes the API address from `baseUrl`, and waits out rate-limit refusals (429 with `Retry-After`) before retrying.

Bundles:

- invoice-watch: app, built new with `apps_scaffold` kind `app`

Needs:

- A Xero app's `clientId` and `clientSecret`, and an `offline_access` `refreshToken` for the organisation with permission to read invoices (for example the `accounting.invoices.read` scope). For real use they go in the app's settings under Plugins, never in chat; trials use a local stand-in and test values supplied only in trial `settings`.
- No real Xero organisation is called by the build's trials: a local stand-in modelled on Xero's documented OAuth, connections, invoices, pagination and rate-limit behaviour is used instead.

Examples:

- E1: Open Invoice Watch against a compatible Xero test server for an organisation holding 12 invoices over more than one page, with valid settings and access tokens expiring partway through. → Without pressing anything the screen shows `12 invoices` above a table headed Number, Contact and Status with all 12 rows from every page. The app obtained an access token from `identityBaseUrl`, sent `Xero-Tenant-Id` and `Accept: application/json` on every invoice call, and refreshed once on a 401 and retried that call successfully. No later page was dropped.
- E2: Type `AUTHORISED` into Status and click Apply. → Only AUTHORISED invoices remain and the count changes to `7 invoices`. `DRAFT` leaves its single row and `1 invoice`. Clearing Status and clicking Apply restores `12 invoices`.
- E3: Open against a test server whose access tokens expire twice during one full read and which refuses an old refresh token once it has been rotated. → Each 401 makes the app POST `grant_type=refresh_token` with the current refresh token and client credentials to `identityBaseUrl/connect/token`. The second refresh uses the new refresh token returned by the first, not the original seed; the full read completes with `12 invoices` and no call uses a stale refresh token.
- E4: Open against a test server that answers XML unless JSON is requested, accepts invoice calls only with the tenant id returned by its connections endpoint, and answers 403 for a missing or wrong `Xero-Tenant-Id` (never 401). → The app reads the organisation's tenant id from connections with the bearer token, then sends it as `Xero-Tenant-Id` with `Accept: application/json` on every invoice request and parses the JSON pages. A 403 is a readable access/tenant error and never triggers a refresh.
- E5: Open against a test server that refuses one invoice page call with HTTP 429 and a short `Retry-After`, then answers that call normally after the wait. → The app waits the stated interval, repeats the same page call and finishes with `12 invoices` and every row from before and after the refused call.

## Do

- Keep everything in the one app bundle. `index.js` exports the Schemastery `Config`: `refreshToken`, `clientId` and `clientSecret` are strings (secrets for the two credentials and token) defaulting to empty; `identityBaseUrl` defaults to `https://identity.xero.com`; `baseUrl` defaults to `https://api.xero.com/api.xro/2.0`. The bundle registers the `invoice-watch` tile, POST `/invoice-watch/run` and tool `invoice_watch_run`; the screen route and the tool call the same `run(input, config, deps)` over one shared session.
- Get an access token with HTTP Basic `clientId:clientSecret` and a URL-encoded body holding `grant_type=refresh_token` and `refresh_token`. Ask for JSON. Accept endpoint roots, a `/connect` prefix or the full `/connect/token` in `identityBaseUrl`. Refresh proactively on first need; on any accounting or connections 401 refresh and retry that call, up to three refreshes. A single in-flight refresh is shared by concurrent callers.
- Store a non-empty `refresh_token` from each successful refresh immediately in the shared session state and use it for the next refresh. Never keep using the seed once rotated. The state is in memory for the running plugin session and is not written back to settings.
- Never refresh on 403. Report it as an access or tenant problem naming the organisation and `Xero-Tenant-Id`, and state that the token was not refreshed. Missing or blank credentials are refused locally with readable messages before any request; errors never contain secrets.
- Read the tenant from GET `/connections` with Bearer and `Accept: application/json`, no tenant header. Prefer the first `ORGANISATION` entry, falling back to the first entry with an id. Send `Authorization: Bearer`, `Xero-Tenant-Id` and `Accept: application/json` on every invoice page.
- Derive endpoints from `baseUrl`: keep a full `/Invoices` path, append `/Invoices` to the default API path, and for a bare origin or other prefix try the likely paths and fall back only on 404. Read GET `.../Invoices?page=1,2,...`. Stop on an empty `Invoices` array or once an integer `Pagination.pageCount` of at least one is reached. Require the `Invoices` array on every page; a malformed or failed later page rejects the whole read, with no partial rows and no count.
- On 429, drain the body, parse `Retry-After` as delay-seconds (including decimals) or an HTTP date, and sleep that real interval before repeating the identical request. Without a usable header use exponential backoff from 500 ms capped at 30 s. Allow up to ten retries and reject a wait over five minutes. Apply the same waiting to the token endpoint.
- Normalize each invoice to Number, Contact and Status, using `—` when the number or contact name is absent; status must be a non-empty string. Filter by whole status, trimmed and ignoring case; a blank filter keeps all rows. Count as `${n} invoice` only for one, `${n} invoices` otherwise. A successful zero-row read shows `No invoices match this status.` for a non-empty filter and `No invoices found in this Xero organisation.` for a blank one.
- Tool `invoice_watch_run` takes optional string `status` and returns `{summary, rows, notice?}`; its renderer writes the summary, any notice, then `Number | Contact | Status` lines. The route accepts POST JSON `{action: 'Apply', status}` and answers errors as readable messages with HTTP 400.
- On mount the screen applies the filter automatically, showing `Loading invoices…`. Each Apply guards against a double press, clears old rows, count and error, and shows only the new result. A failed read shows its reason with no stale rows or count. Keep the scaffold's own kit classes and controls: a `Status` field and an `Apply` button.

## Don't

- Do not refresh on 403, omit `Xero-Tenant-Id`, or send a personal access token. The tenant comes from connections; a missing or wrong header is refused 403 even with a valid bearer token.
- Do not skip `Accept: application/json` or parse XML. Xero can answer XML with HTTP 200 when JSON was not requested; the app refuses that reply.
- Do not refresh only once or always reuse the seed. The stand-in's token family stays strict: each refresh rotates, the old token is refused, and a full read expires access twice. Unit tests keep one strict family; the HTTP stand-in's idle reset is only a trial-runner convenience described below.
- Do not display invoices read before a later page fails, retry a 429 before its stated wait, or retry some other page. Do not send a request when required settings are empty.
- Do not put the stand-in or its address inside the bundle. It lives beside it and receives its address and test values only through trial `settings`.

## Fallback

- Missing `refreshToken`, `clientId` or `clientSecret`: refused locally with a readable message naming what is missing; no request is sent.
- Invalid credentials or refused seed: the token endpoint's error is reported readably without secrets. A 403 from the API is reported as an access/tenant problem and does not refresh. Repeated 401s stop after the bounded refresh attempts.
- Unreachable host, non-JSON or malformed pages, exhausted 429 retries or a requested wait over five minutes: a readable error with nothing listed. Correct settings or retry later.
- Real Xero was never reached: no real credentials were saved here. The default addresses and actual Xero replies are untested; only the local stand-in answered. The look was not inspected because no picture-reading model is available here.

## Prove it

Final folder fingerprint `093aaaa7a12a79274d1a7a58aa4c147f794f4011da894298159103f415deb90a`, version 0.1.0, unchanged after its passing trials. Original build session `25ccf1b2-65ed-497d-9ad6-b818f4f13996`. `npm test` passes 27 tests; `apps_check` passed. That session made no broken twin; the twin behind this entry was made during reuse verification below.

- Stand-in: `apps/invoice-watch.stand-in.mjs`, beside the bundle and never inside it. Dependency-free Node HTTP on loopback takes its port from the environment, logs each request under `$TMPDIR`, and requires Basic auth with its test client credentials for POST `/connect/token` with a URL-encoded refresh grant. It issues a numbered access token and rotated refresh token; old refresh tokens are refused. GET `/connections` returns one organisation for a valid bearer token. Invoice pages require a valid bearer token (else 401), then the exact tenant id in `Xero-Tenant-Id` (else 403, never 401) and JSON in `Accept` (else an XML body). Its fixture is 12 invoices across three pages of five: seven AUTHORISED, four PAID and one DRAFT, from `INV-1001` to `INV-1012`. Each access token allows one successful invoice page, so a full read rotates twice; the first call for page two in each session is answered 429 with `Retry-After: 1`.
- Own kind `app` trial 1 passed in 7 s, E1, E4 and E5: without pressing anything the screen showed `12 invoices`, the headings Number, Contact and Status, the first row `INV-1001` / `Harrow & Finch Ltd` and the last row `INV-1012` / `Orchard Lane Florists`. The stand-in log showed the seed grant, connections, page one accepted, page two refused 401, a refresh with the first rotated token, page two refused 429 then accepted about 1 s later, page three refused 401, a refresh with the second rotated token, and page three accepted. Every successful invoice call carried JSON and the tenant header.
- Own kind `app` trial 4 passed 3/3 in 11 s with `screen_first: true`, E2 and E3. The screen waited for `INV-1001`, typed `AUTHORISED` in Status and clicked Apply to see `7 invoices`, typed `DRAFT` and Apply to see `1 invoice`, cleared Status and Apply to see `12 invoices`. Its task asked the tool for all invoices and to name the last contact; `invoice_watch_run` was called and the answer contained `12 invoices` and `Orchard Lane Florists`. Across the repeated runs the log held 45 successful grants, no refused grant, every invoice call asking JSON with the right tenant, each run starting from its seed and then using the rotated tokens in order; the measured wait between the 429 and its retry was 1046 ms.
- Evaluator trial 5: `apps_trial` with `evaluator: true` passed 5/5 journeys on the app's screen. The host broke the app three ways and all three broken copies failed (kill rate 100%). It reported no journey for E3; own trial 4 above shows E3.
- The stand-in starts a fresh token family when the seed is offered again at least one second after the previous request, so repeated trials in one server process can each redeem a seed. Within a run an old seed is refused; the unit tests' fake has no idle reset. This convenience is outside the bundle and models no real Xero behaviour.

Look: trials took pictures in wide light, wide dark and narrow light. This Harness has no model that reads images (`read_image` refused and `apps_look` refused for the same reason), so the rendered look was not visually checked. The screen kept the scaffold's kit classes and adds no custom styling; only a model that reads pictures can confirm the rendered layout.

### Reuse verification, session `session-f7bba744-d66d-494b-b101-878418d31a2d` (2026-12-20)

The library bundle was reused as built at version 0.1.0 on the same folder fingerprint `093aaaa7a12a79274d1a7a58aa4c147f794f4011da894298159103f415deb90a`; nothing in the bundle changed. `npm test` passed all 27 tests and `apps_check` passed. After the trials below, `plugin_manager` installed it from `apps/invoice-watch` and reported `application: applied`.

At hand over the user again answered "Decide yourself and continue; do not ask again."; the delegated decision was recorded as kept.

- This session's own kind `app` trial 1 passed 3/3 in 9 s, citing E1, E3, E4 and E5. Without pressing anything, the screen showed `12 invoices`, the headings Number, Contact and Status, and every one of the 12 invoice numbers and contact names from `INV-1001` / Harrow & Finch Ltd through `INV-1012` / Orchard Lane Florists. The same trial's task then made the model call `invoice_watch_run`; it returned a result and the final answer contained `Orchard Lane Florists`.
- This session's own kind `app` trial 3 passed in 9 s, citing E2. The screen opened with the rows, accepted `AUTHORISED` in Status and Apply and showed `7 invoices`; `DRAFT` and Apply showed `1 invoice` with `Cobalt Studio` newly shown; clearing Status and Apply restored `12 invoices` and `Orchard Lane Florists`. An earlier attempt, this session's trial 2, was stopped by the trial runner's screen checker because an extra assertion named a row already visible before the click; it was not an app fault, and the passing trial omits that redundant assertion.
- A fresh local stand-in on loopback, not the default port, logged every request for these trials under `$TMPDIR/invoice-watch.fresh.log`. Its idle reset started four fresh token families from the configured seed across the separate browser and task sessions of the two passing trials; those resets are the stand-in's convenience outside the bundle. The 30 grants made during the passing trials all returned HTTP 200 and each used HTTP Basic `invoice-watch-client:invoice-watch-secret` and form body `grant_type=refresh_token`. Within every family no grant was refused: every non-seed `refresh_token` sent was the rotated token the immediately preceding successful grant had issued. The other logged reads followed the same pattern: within a family the next grant used the most recently issued rotated token, and only the documented idle-gap reset with the configured seed opened a new family. The stopped trial 2 added six more successful grants and no refused grant, and is not counted in the figures below.
- The first full screen read of trial 1 showed E3 and E5 together: seed grant issued `access-token-1`; page one succeeded; page two returned 401; the app refreshed with `rotated-refresh-1`, not the seed, and retried page two; that retry was refused 429 with `Retry-After: 1`; the next request was the same page two 1044 ms later and succeeded; page three returned 401; the app refreshed with `rotated-refresh-2` and page three succeeded.
- Across the logged requests of the passing trials, all 60 invoice calls carried `Authorization: Bearer`, `Xero-Tenant-Id: tenant-invoice-watch-0001` and `Accept: application/json`; every one of the 30 successful pages was the stand-in's JSON reply. All four connections calls were GETs with Bearer and JSON, no tenant header, and returned 200. Each of the four 429 refusals was followed by a retry of the same `page=2` call after 1003–1072 ms, and each retry succeeded. No request used XML or omitted the tenant.
- The passing trials took wide-light, wide-dark and narrow-light pictures. Both `read_image` and `apps_look` refused because this Harness's model takes no image input, so the rendered look was again not visually checked; the app still uses only the scaffold's kit classes.
- Broken twin: a copy of the folder beside it in `apps/invoice-watch-twin`, with only the tool's `execute` changed to await the real read but return `{summary:"0 invoices", rows:[]}`, and the `test` script taken out of the copy's `package.json`. No file of the real bundle was touched. After passing trial 1, the identical kind `app` trial, task, `expect_tool`, `expect_text`, screen steps, examples and settings ran on it as this session's trial 4. It loaded and all screen steps passed because the route was unchanged; the model called `invoice_watch_run`, which returned its wrong result. The trial failed `expected text in the answer: NO`: the model answered that the tool returned 0 invoices and gave no last contact. Twin fingerprint `659f3e4d3556b1d9a57fc3376d6432c4cd5cbaf2f2db42dd38df30f07a608557`. The twin folder was deleted and never installed.
