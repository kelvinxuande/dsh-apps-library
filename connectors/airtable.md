---
title: Airtable Stock records
use_when: an app needs Airtable Web API list records, read-only
status: proven
evidence:
  - session: df53ab4d-d564-411b-8d91-f255f38546e4
    trial: 1
    fingerprint: 0ab22199dd8ccb33e659a4b47eabe3b710d1a61ff3c2451d2867ef18ff423712
    twin:
      trial: 18
      fingerprint: c8c9ec88b89153f1d751eaba74dc04672d28dc02644c1571ee38eb3419255115
      broke: pagination stops after the first page; the second page is never fetched
      failed_on: 'expected text in the answer: NO (answered 30 records and one page, Part 030 instead of Part 137)'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-21
---

Verdict: kept. The user delegated the choices: "Decide yourself and continue; do not ask again." The Airtable connector and Inventory were built, passed their stand-in trials and are installed in this Harness. No real Airtable account or personal access token was available, so every passing trial used the local stand-in and the real service was not checked. Status is `proven` against the stand-in only: kind `task` trial 1 passed on the final connector folder, fingerprint `0ab22199dd8ccb33e659a4b47eabe3b710d1a61ff3c2451d2867ef18ff423712`, and broken-twin trial 18 failed the same task on the copy that stops after the first page. Kind `app` trial 3 also passed on the same connector fingerprint, saving a test token through the connector's own form under Plugins.

Reused for Inventory on 2026-12-21 and re-proved on this Harness in session `511e4534-f47a-45b0-b815-abb0ba7f7191` against the same stand-in. The folder and fingerprint were unchanged. Only the stand-in answered; the real service was again not checked.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** Airtable Web API list records, read-only. One operation: GET {baseUrl}/v0/{baseId}/{tableIdOrName}, with the connector's baseUrl setting defaulting to Airtable's real API origin https://api.airtable.com, the baseId setting as {baseId}, and table name Stock. It returns JSON {records:[{id, createdTime, fields}], offset?}. pageSize may be 1 to 100 and defaults to 100; ask for 100. Each reply may carry an opaque offset string; when present send it back unchanged as the offset query parameter to read the next page and continue until a reply has no offset. Never treat the offset as a page number or stop just because a page is shorter than requested. Airtable omits fields with empty values from a record's fields object, including false, so an unticked Done checkbox is absent and means not done, while Quantity 0 is present as the number 0. Unknown extra fields are allowed. No writes are made.
- **Auth:** Airtable personal access token taken from the connector's token setting (a trial may supply it there; in use the user saves it in the connector's own form under Plugins and the Harness credential store). Every request sends the header Authorization: Bearer <token>. The user creates the token in Airtable with read access to the base's records (the data.records:read scope). A missing or blank token is refused before any request with a message naming token and Plugins. A wrong, expired or revoked token gets HTTP 401, which the connector reports in readable words naming the token setting and never echoing the token.
- **Limits:** One base allows five requests per second. The connector serializes reads per instance and spaces request starts by about 205 ms to stay within that rate. A call may still be refused with HTTP 429; its Retry-After header (delta-seconds or an HTTP-date) says how long to wait. On 429 the connector waits at least the full Retry-After duration, plus a few milliseconds of timer slack, then resends the identical request for the same page. If Retry-After is absent or unreadable it waits one second. Each call may be retried this way at most 20 times; if still refused, or on any other failure, the entire read rejects with a readable reason and no partial records are returned or shown. Pages are requested with pageSize=100; short pages do not end the read while an offset is present, and a repeated offset is rejected as malformed rather than looped.
- **Stand-in:** A local HTTP server kept beside the connector, never inside it, reached only through trial settings.baseUrl, baseId and token. It logs each request's method, path, query string, redacted Authorization header, status and any Retry-After to the temporary folder at $TMPDIR/airtable.stand-in.log. It accepts only GET /v0/{baseId}/Stock for its one test base ID and requires exactly one test token in Authorization: Bearer <token>; a missing or different token, or a wrong scheme, is answered HTTP 401 like Airtable. A wrong base or table is answered HTTP 404. Its deterministic fixture is 137 Stock records served over five short pages of 30, 30, 30, 30 and 17 records, linked only by opaque offset strings; a numeric page number or unknown offset is refused with HTTP 422. Records have id, createdTime and fields with Name and numeric Quantity; done records include Done: true while the one unfinished record omits Done altogether, never false. Quantity 0 is present as the number 0. Totals: 137 parts, 5 with quantity 0 spread across pages, exactly 1 unfinished part (the last record, on page five, with quantity 0). In throttle mode the first request for page three is answered HTTP 429 with Retry-After: 1 and an Airtable-shaped JSON error; retries that arrive before that second has passed are also refused with 429, and a retry after the wait receives page three normally, so a client that gives up or retries immediately cannot complete the read.
- **Sources:**
  - https://airtable.com/developers/web/api/list-records (service, limits, stand_in)
  - request (auth)
  - request (service)
  - request (limits, stand_in)
<!-- /brief -->

## Do

- Keep the credential in the connector's own form under Plugins: `token` is a secret setting kept in the Harness credential store and read at each call; a trial may pass it in settings. `baseUrl` defaults to the real `https://api.airtable.com`, and `baseId` has no default. A missing token is refused before any request with a message naming Plugins; a missing base ID is refused with a message naming `baseId`.
- Send `Authorization: Bearer <token>` and `Accept: application/json` on every GET. Encode `baseId` and the table name as path segments, tolerate a trailing `/v0` on `baseUrl`, and keep the bearer token out of every error and log line.
- Run one request at a time through the shared pacer, spacing request starts by at least 205 ms (five per second for one base). Follow each response's opaque `offset` unchanged through `URLSearchParams`, with `pageSize=100`; stop only when `offset` is absent. Short pages are normal, a repeated offset is malformed, and any failed page rejects the whole read without returning earlier pages.
- On HTTP 429, before reading the body as a page, wait at least the full `Retry-After` (whole or decimal seconds, or an HTTP-date) plus 25 ms slack, falling back to one second when it is absent or unreadable. Retry the identical request for the same offset, at most 20 times; a refusal beyond that is a readable error and still yields no partial result.
- Treat only the exact fields the connector returns as data: `records` is an array and each record has a plain `fields` object. Leave absent fields absent so the caller can apply Airtable's omission rules (`Done` absent means not done; `Quantity: 0` is real zero). Format the tool result as a count line followed by one `id | JSON` line per record.
- Keep the tool `airtable_list_stock_records` read-only, with no parameters, and provide the same reader as the `airtable` service for apps. The Inventory app consumes that service and never reads the token or calls Airtable itself.
- Confirm against Airtable's own list-records reference before changing fields: the API allows other tables and returns extra fields, while this connector's service is deliberately one Stock table per configured base.

## Don't

- Do not interpret an offset as a page number, count short pages, or ask for a numeric page query; the stand-in refuses those with 422 just as the opaque contract requires.
- Do not decide stock or completion inside the connector or coerce a malformed numeric quantity there. It returns raw fields; Inventory validates `Quantity` as a finite number and treats only `Done === true` as done.
- Do not retry a 401 or echo the bearer token in an error. HTTP 401 reads `Airtable refused the personal access token (HTTP 401). Check the token setting for the Airtable connector under Plugins.`

## Fallback

Without a saved credential, tell the user to open Plugins and save their Airtable personal access token in the Airtable connector's form; a missing token never reaches the network. If the real service refuses or is unreachable, the connector reports the status or transport failure in words and returns no records. At handover only the local stand-in had answered: point `baseUrl` at the real service, set `baseId`, save a real token with `data.records:read`, and run the least expensive read once.

## Prove it

- Connector task (kind `task`, trial 1, passing 3/3): "Use the Airtable connector's tool to read all records in the connected base's Stock table. Then answer with the total number of Stock records read, the number of pages read, and the exact Name of the very last record in the returned list." `expect_tool: airtable_list_stock_records`, `expect_text: Part 137`; settings use the stand-in `baseUrl`, its test base `baseId`, and a test token. The model called the tool and answered 137 records, 5 pages, Part 137. The stand-in log showed five paced GETs with `pageSize=100`, the four returned offsets unchanged and URL-encoded, and the redacted bearer header.
- Broken twin (trial 18, failed 0/3): the same task, settings and expectations on a copy with an unconditional `break` after the first page. The plugin loaded and the tool ran, but the answer was 30 records on one page ending at Part 030, so `expect_text: Part 137` failed. Delete twins after their trial; never ship one in a bundle.
- Credential form (kind `app`, trial 3, passed 3/3): click Plugins, choose Airtable, type a test token into `Personal access token`, click `Save token`, expect `A personal access token is saved`; then the same task and expectations passed. This exercises the generated form and credential route kept from the scaffold.
- `npm test`: 24 tests passing. They cover registration and rendering, trial-token precedence and the saved credential, missing token, endpoint validation and encoding, opaque offsets, short pages, omitted Done and zero quantities, Retry-After forms and fallback, bounded retries with no partial result, status redaction, malformed and repeated-offset failures, pacing and serialization, the service, and the credential route.
- Reuse re-trial on this machine (session `511e4534-f47a-45b0-b815-abb0ba7f7191`, same fingerprint): kind `task` trial 1 passed 3/3, the model called `airtable_list_stock_records` and answered `137 parts in 5 pages of Stock`, last record `Part 137`. Kind `app` trial 2 passed 3/3: in the real Plugins page the steps clicked Plugins, chose Airtable, typed the stand-in's test token into `Personal access token`, clicked `Save token` and saw `A personal access token is saved`; a following task then called the tool and returned the same count. No token value is kept in this entry. Both trials ran against the local stand-in; Inventory's own throttle trial is recorded in its entry.
