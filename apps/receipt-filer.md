---
title: Receipt Filer
use_when: an app or agent should list the unread Gmail messages that carry attachments, newest first, with sender, subject and arrival time, or show the count and empty state
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Receipt Filer

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` field was removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the choices and asked not to be questioned again: "Decide yourself and continue; do not ask again." Receipt Filer 0.1.0 was reused as it stands in the library, trialled again against a local Gmail-shaped stand-in, and installed with `plugin_manager` (`application: applied`). The user was not asked again at hand-over.

Before this maintenance pass, status was `proven` against the local stand-in: the folder passed its own kind `app` trials for E1–E5, and its named broken twin (trial 7) loaded and failed the same E1 trial because it returned only the first page. No real Gmail call was made because no real OAuth token was available. The rendered look was not visually checked because this Harness's model takes no images.

## Plan

Summary: Reuse the existing Receipt Filer app bundle from the library (`receipt-filer` 0.1.0) as it is. On open it lists every unread Gmail message with an attachment using `messages.list` with `q=is:unread has:attachment` across all pages, then fetches each id with `messages.get` using `format=metadata` requesting only From and Subject headers. It reads arrival time from `internalDate`, shows the sender's email address, subject and arrival in newest-first rows under an `N receipts` count (`1 receipt` singular), and exposes the same operation as the `receipt_filer` tool. Settings are `token` (secret OAuth access token sent as `Authorization: Bearer`) and `baseUrl` (default `https://gmail.googleapis.com/gmail/v1`).

Bundles:

- receipt-filer: app, reused as built, version 0.1.0.

Needs:

- A current Gmail OAuth 2.0 access token with the `gmail.readonly` scope, saved in the `token` setting under Plugins (select Receipt Filer), never in chat.
- Optional: `baseUrl` changed from its real Gmail default only for a compatible test server.

Screen controls: none. The app loads automatically when opened; the user does not press anything.

Screen wording: Receipt Filer; Unread Gmail messages with attachments, newest first.; Loading receipts…; Sender; Subject; Arrived; receipts; receipt; No unread receipts with attachments. An error replaces the count and table.

Examples:

- E1: Open Receipt Filer against a mailbox with 12 matching messages across more than one list page, returned out of arrival order, mixed with read messages and unread messages without attachments. → The screen shows `12 receipts` above exactly 12 rows, newest first by arrival time, each with the sender's address (not the display name), subject and readable arrival date and time. All pages are present; excluded messages are absent. The server receives authenticated list GETs with `q=is:unread has:attachment`, its `nextPageToken` is followed, and every id is fetched with `format=metadata` and only From and Subject as `metadataHeaders`; no request uses full, raw or html.
- E2: Open Receipt Filer against a mailbox with exactly one unread message carrying an attachment. → The screen shows `1 receipt` above that one row with sender address, subject and arrival time.
- E3: Open Receipt Filer against two matching messages whose metadata responses also carry Date, Cc and Message-ID, with bodies forbidden by the server. → The screen shows `2 receipts` and both rows. Every get asks for metadata with only From and Subject; no format=full, raw or html, body or attachment request is made, and the extra headers are neither requested nor shown as columns.
- E4: Open Receipt Filer with a wrong token. → The server receives `Authorization: Bearer` that wrong value and refuses it with HTTP 401. The screen shows no receipt count and no rows, only `Gmail refused the access token (HTTP 401). Check that the \`token\` setting under Plugins holds a current OAuth access token with the gmail.readonly scope, then try again.`
- E5: Open Receipt Filer against a mailbox with no unread messages carrying attachments. → The screen shows `0 receipts` above `No unread receipts with attachments.` and no rows. Only the list request is made; no per-message fetch is sent.

## Do

- Keep one app bundle exporting Schemastery `Config`: `token` (`Schema.string().role('secret').default('')`) and `baseUrl` (default `https://gmail.googleapis.com/gmail/v1`). DSH passes them to `apply(ctx, config)`; the screen's route `/receipt-filer/run` and the `receipt_filer` tool both call one async `run(input, config, deps)`. Direct Gmail calls fit one app and one API, as with the other list apps.
- Validate the trimmed token and then `baseUrl` before any request. Blank or unusable tokens name the `token` setting under Plugins and make no call. Accept a bare origin and a trailing slash as well as the full `/gmail/v1` base; refuse non-http(s) schemes, userinfo, query or fragment. Never log or return the token.
- List with `GET {endpoint}?q=is:unread has:attachment&maxResults=500`, then add `pageToken` for each next page. Send `Authorization: Bearer <token>` and `Accept: application/json`. Follow every page, dedupe ids and guard against repeated page tokens. Read only the ids from the list; never infer a count from `resultSizeEstimate`.
- Fetch each listed id with `GET {endpoint}/{encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`. The reply carries `internalDate`, label metadata and the requested headers, and the stand-in also returns extra headers; use only From, Subject and arrival. Never request the body, attachments, raw content or whole message.
- Retry HTTP 429, HTTP 5xx and rate-limit-shaped 403 up to three times, honoring `Retry-After` or bounded exponential backoff. Report a wait too long as a readable error. Never retry a permanent 401 or the all-or-nothing failure as a partial result.
- Extract the address from `Display Name <address>` or a bare address; decode RFC 2047 words in the subject and fall back to `(No subject)` when empty. Format arrival from `internalDate` as UTC `en-US`, for example `Dec 19, 2026, 6:45:00 PM UTC`. Sort descending by arrival time, not by list position.
- Render the count as `1 receipt` only for exactly one row, otherwise `<n> receipts`, including `0 receipts`. The three columns are Sender, Subject and Arrived. Zero rows is a success with `No unread receipts with attachments.`, not an error.
- On mount the client automatically POSTs to the route. While waiting show `Loading receipts…`. A failure shows the error alone in a `role=alert` paragraph with no count, table or rows. A success shows the count line and either the three-column table or the empty message.
- The `receipt_filer` tool returns `{ summary, rows }`, each row keyed Sender, Subject and Arrived. Render the summary first, then every row and the empty message when there are none, so chat can answer from the same data the screen shows.

## Don't

- Do not use list order or `resultSizeEstimate` as the count or for sorting. The stand-in returns matching ids scrambled across three pages and inflates the estimate by 1000; only fetching metadata for every id and sorting by `internalDate` gives the right order and count.
- Do not request `format=full`, `format=raw`, `format=minimal`, `alt=media`, `raw`, `fields` or any metadata header other than From and Subject. Do not display Date, Cc or Message-ID as columns.
- Do not show the display name in place of the sender's address, and do not turn zero receipts into an error.
- Do not show a count or any row when a page or per-message fetch fails. Do not return partial rows from the tool either.
- Do not add a search field, refresh button or other control: the agreed screen only loads on open. Do not change its count, heading or empty-state wording.
- Never put a test credential, the stand-in's address or its evaluator schedule in the bundle. The default `baseUrl` stays real Gmail, and the evaluator mode exists only in the stand-in beside the folder.

## Fallback

- Blank `token`: no request is made; the screen shows a readable error saying no Gmail access token is set, naming the `token` setting under Plugins and Receipt Filer, with no count or rows. A token containing whitespace or control characters is likewise refused as unusable.
- Refused or expired token (HTTP 401): the screen shows the exact E4 explanation naming `token`, Gmail help and `gmail.readonly`, with no count or rows. Other 403 permission/API, 400 address, 404 endpoint/message and unreachable-host failures each give a readable reason and guidance, still with no partial rows.
- Zero matching messages: `0 receipts` and `No unread receipts with attachments.` after the single list call.
- No real Gmail call was made in this build. For real use, save a current OAuth access token with `gmail.readonly` in the `token` setting under Plugins, leave `baseUrl` at its default, then open Receipt Filer from its tile on the Apps page. Only that real use can confirm the live service, the account's mail and token lifetime.

## Prove it

Final folder fingerprint `23160adc19ec9287df49d0bf99433b4a93bd5580e5c8cd8ade0a8d9c4677ee5f`, session `session-e6ca4570-f118-484c-bf48-596f3934227a`. `apps_check` passed on the folder, including all 18 unit tests. All trials below ran on that fingerprint as it is now; no bundle file changed after them. Test settings and credentials were supplied only to trials, never written into the bundle.

- Stand-in: `apps/receipt-filer.stand-in.mjs` beside this bundle, never inside it. It is dependency-free Node HTTP on 127.0.0.1, accepts only its configured trial bearer credential and answers any other or missing credential 401, and serves GET only. Each request is appended to a temporary JSON-line log under `$TMPDIR`. It filters a mixed mailbox by the `q` predicates and pages matching ids in scrambled order. Metadata replies always include extra Date, Cc and Message-ID headers; any request other than metadata for exactly From and Subject is refused 403. Static `STANDIN_SCENARIO` values are `twelve` (12 matching across three pages of five, with excluded read and attachment-free mail), `one`, `two` (listed older first, so the app must sort), and `empty` (only excluded mail).
- Passing kind `app` trial 2, E1, with the twelve-message mailbox, a task and `expect_tool: receipt_filer`, `expect_text: Quarterly filing receipt Q4`: passed 3/3 for tool call, expected text and screen. The screen steps confirmed `12 receipts`, the three headings Sender, Subject and Arrived, the newest row `Invoice NW-1042: December stationery` from `billing@northwind-office.example` arriving `Dec 19, 2026, 6:45:00 PM UTC`, the row from page three (`Delivery receipt 88412`), and the oldest row `Quarterly filing receipt Q4` arriving `Dec 19, 2026, 10:06:43 AM UTC`. The log held 30 authenticated GETs: two full reads (tool and screen), each three list pages followed by 12 metadata gets, with the exact query and only From and Subject. The first E1 attempt called the tool and passed every screen check but failed `expect_text: 12 receipts` because the model wrote "12 unread Gmail receipts with attachments"; the trial was then made to expect a subject found only on the third page, which the tool must return for the model to answer.
- Passing kind `app` trial 3, E2, with the one-message mailbox and `baseUrl` given as the bare stand-in origin: the screen showed `1 receipt` and the one row from `billing@acme-office.example`, subject `Receipt for order 55120`, arrived `Dec 18, 2026, 12:34:56 PM UTC`. Log: one list and one metadata get.
- Passing kind `app` trial 4, E3, with the two-message mailbox and a trailing slash on `baseUrl`: the screen showed `2 receipts` and both rows — `invoices@cedar-pine.example` / `December bookkeeping receipt` / `Dec 15, 2026, 9:12:30 AM UTC`, and `payments@cloud-harbor.example` / `Payment received for cloud plan` / `Dec 14, 2026, 4:05:45 PM UTC`. Log: one list, then `two-older` and `two-newer`, each with `format=metadata` and metadataHeaders exactly From and Subject; the extra reply headers were neither requested nor shown as columns.
- Passing kind `app` trial 5, E4, with a wrong trial token: the screen showed the exact 401 refusal in `[role="alert"]` naming the `token` setting under Plugins and `gmail.readonly`, with no count or rows. Log: exactly one list GET carrying that wrong bearer credential, refused 401; no retry and no get.
- Passing kind `app` trial 6, E5, with the empty mailbox: the screen showed `0 receipts` and `No unread receipts with attachments.` Log: exactly one list GET with the valid credential and exact query, and zero gets.
- Broken twin, trial 7: a copy of the folder beside it, never installed, with its `test` script removed and one change in `listReceipts`: `const nextToken = null` ignores `page.nextPageToken`, so only the first list page is read. It ran after passing trial 2 with the same kind `app`, task, `expect_tool: receipt_filer`, `expect_text: Quarterly filing receipt Q4`, settings and twelve-message stand-in. The plugin loaded and the tool was called and returned a result, but only 5 rows were shown. It failed on the behaviour the trial checks: the answer did not contain the third-page subject (`expected text in the answer: NO`), and the screen failed `expect "12 receipts"` (shown five rows). The copy was then deleted.
- Not checked: real Gmail, a real OAuth token, and the rendered appearance in wide light, wide dark and narrow light panels. The screenshots were taken but not visually reviewed because the Harness model reads no images.
