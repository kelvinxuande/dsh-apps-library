---
title: Inbox Triage
use_when: an app shows the unread messages in an Outlook Inbox newest first, with an unread count and a Mark read button on each row, and a tool that reads or marks them
status: proven
evidence:
  - session: 7fbfde50-6a60-43ae-a0d4-c8bdaa07ea1a
    trial: 23
    fingerprint: 3bfb83ebd1a28a8f6934a3794184b10d0d14dbd040f92e2303bc705d1418bdae
    twin:
      trial: 33
      fingerprint: 490d7e5ecd424f58108bc5ebb3b42a72eff986f48205ee57e8a87d9699b0036d
      broke: next-page links are accepted but the second page is never fetched
      failed_on: 'screen: expect "12 unread": not shown within 10 s; task: expected text in the answer: NO (answered 10 unread)'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
target: baseline-widely
---

# Inbox Triage

Verdict: kept. The user delegated every choice: "Decide yourself and continue; do not ask again." They reported no problems. Inbox Triage was built as one app bundle in the library, passed its trials and was installed into this Harness. Its chat tool is `inbox_triage`; its screen is the Inbox Triage tile on the Apps page.

Status is `proven` against the local stand-in only: the final folder passed kind `app` trial 23 with the tool and its screen, and its broken copy failed the same trial at 33. The final folder also passed the evaluator's run at 32, 5/5 journeys. No call reached real Microsoft Graph, because no delegated credential was available here. The rendered look was not checked: this model reads no images and `apps_look` refused for the same reason.

Re-trialled unchanged on this machine in session `2a9db5e9-0717-42ca-ba76-3c3175433151`: against fresh local stand-ins the folder passed the app trials covering all five examples, including the single-message mailbox, a second opening after a mark-read, the throttled reads and writes, the wrong token and the blank token. The user again delegated the verdict and the app was installed here. No broken twin was run in that session; the `evidence` above is still the original build's, so the folder and entry remain proven only as recorded there. Still no call reached real Microsoft Graph.

## Plan

Summary: Build Inbox Triage, a DSH app that reads the signed-in user's Outlook inbox through Microsoft Graph using its own `token` (sent as `Authorization: Bearer <token>`) and `baseUrl` settings, lists every unread inbox message newest first with its sender name, subject and arrival time and an "N unread" count, and lets the user press "Mark read" on a row to set isRead in Outlook, remove the row and lower the count. It follows every page from the default page size of 10, sorts defensively on receivedDateTime rather than relying on restricted `$orderby` combinations, and waits out 429 Retry-After bursts. The same operation is exposed to chat through the app's tool.

Bundles:

- inbox-triage: app, built new with `apps_scaffold` kind `app`

Needs:

- A delegated Microsoft Graph access token with Mail.ReadWrite permission for the signed-in Outlook mailbox, saved in the app's `token` setting at use time (the build and trials use a local test server and test credential).
- Optional `baseUrl` setting, defaulting to `https://graph.microsoft.com/v1.0`, pointing at the Microsoft Graph root or a local test server.

Examples:

- E1: Open Inbox Triage with `token` set to the test token and `baseUrl` pointing at the test server, whose Inbox holds 12 unread messages spread over more pages than Graph's default page of 10, mixed with read messages and unread messages outside the Inbox. → The screen shows "12 unread" above the rows and exactly the 12 unread Inbox messages as rows, newest first, each with the sender's name, subject and arrival time; read messages and messages outside the Inbox are absent, and messages from every page are present.
- E2: Open Inbox Triage against a test mailbox whose Inbox has exactly one unread message. → The screen shows "1 unread" above the single row for that message.
- E3: With 12 unread messages shown, press "Mark read" on the newest row, then reopen the app. → The app sends Microsoft Graph a PATCH for that message setting isRead to true; the row disappears and the count changes from "12 unread" to "11 unread" while the other 11 rows remain newest first; reopening shows "11 unread" without the marked message. Pressing "Mark read" on the last remaining unread message leaves "0 unread" and no rows.
- E4: Open Inbox Triage against a test server that answers a burst of requests with HTTP 429 and a `Retry-After` header before answering normally, and press "Mark read" on a row while the server is throttling writes. → The app waits the Retry-After time and repeats the same request instead of failing or showing a partial list: it still shows all 12 unread messages newest first, and the throttled mark-read completes so its row is removed and the count becomes "11 unread".
- E5: Open Inbox Triage with `token` set to a wrong credential, and separately with `token` empty. → Every Graph request carries `Authorization: Bearer <token>` from the `token` setting; the wrong token is refused with HTTP 401 and the screen shows a clear message naming the `token` setting and no message rows or count; an empty token is refused locally in words before any request is sent.

## Do

- Keep everything in the one app bundle. It exports a Schemastery `Config`: `token` is `Schema.string().role('secret').default('')`, `baseUrl` is `Schema.string().default('https://graph.microsoft.com/v1.0')`. No connector is required and no Microsoft Graph OAuth or connector code is copied into it. The user supplies the delegated token in the app's `token` setting under Plugins.
- Register the `inbox-triage` tile in `dsh-apps.apps`, its POST route `/inbox-triage/run`, and the agent tool `inbox_triage`. Both the screen and tool call the one exported `run(input, config)`. The tool renders the count first, then one line per row with From, Subject, Arrived and Message id, and can mark a message read when passed `messageId`.
- Return tool failures as readable text. The tool awaits `run` in a try/catch and returns `{summary: error.message, rows: [], markedId: ''}` when it rejects, so the model reads the refusal or fault instead of seeing an unreadable failed call. `agentText` then prints only that summary. The route still answers a failure with HTTP 400 `{error}` for the screen, and `run` itself still rejects for direct callers.
- Validate the trimmed token before any network call; reject whitespace or control characters inside it and never echo it. Accept an http or https base URL with or without a `/v1.0` path, strip trailing slashes, and refuse credentials, query or hash in it. A bare origin is tried as given, then under `/v1.0` only when the first lookup is 404.
- List with `GET {root}/me/mailFolders/inbox/messages?$filter=isRead eq false&$select=id,subject,receivedDateTime,isRead,sender,from&$top=100`, building the literal `$` names. Send `Authorization: Bearer <token>` on every call. Read every page through `@odata.nextLink`, resolving ordinary relative links against the current page, refusing another origin or a repeated link. Use no `$orderby` and no `$skip`; sort the complete result in the host by `receivedDateTime` descending, then id, with unusable dates last.
- On 429 wait the `Retry-After` delay: delay-seconds including fractions, or an HTTP date measured against the current time. Absent or unusable values fall back to exponential backoff starting at 500 ms, capped at 30 s. Send the identical request again, up to 12 retries per call, and only then report that Microsoft Graph is still throttling. A partial list is never returned.
- Map only `isRead !== true` messages with an id. Sender name comes from `sender.emailAddress.name`, then `from.emailAddress.name`, then either address, then `Unknown sender`; blank subjects become `(No subject)`. Return the raw ISO `receivedDateTime` as `Arrived`. The summary is exactly `${n} unread` for every n including 0 and 1.
- On mount the screen lists automatically with `{action:'list'}`. The live count sits above a From / Subject / Arrived table; arrival is formatted in the browser from the raw ISO time, or `Unknown time` when absent. Each row has its own quiet Mark read button. The row and count stay while the PATCH is pending; on success the row is removed locally, the count lowered, and `Marked read in Outlook.` shown. Pressing a button when `0 unread` shows that count and `No unread messages in your Inbox.` Reopening re-fetches Outlook state.
- Mark read with `PATCH {root}/me/messages/{encodeURIComponent(id)}`, `Content-Type: application/json`, body `{"isRead":true}`. Treat the same id echoed in a JSON reply with `isRead:false` as unconfirmed; otherwise an ok response succeeds even when its body cannot be parsed. A 404 says the message may have moved or been deleted. Missing ids are refused locally.

## Don't

- Do not rely on the first page alone or on the `$top` value: Graph can return fewer messages than asked for and this stand-in caps a page at 10. Do not use `$skip` to paginate; follow the next link. All pages, including read messages on later pages, are read before local filtering and sorting so page order never leaks into the display. The broken twin that drops the next link showed only `10 unread` and lost the last page; trial 33 caught it.
- Do not send `$orderby=receivedDateTime` alongside this filter: Graph restricts both the properties and their order relative to the filter. Sorting is local.
- Do not display stale rows or a previous count after a listing failure, and do not turn a failure into `0 unread`.
- Do not make a button's behaviour depend on its position. Every row's button carries only `Mark read`; the first in page order is the newest row.
- Do not expect the harness app trial to show the error screen through its per-row control contract: with no rows there is no `Mark read` control, so that fixed check fails before an error-text step. The screen's error branch and its wording are unit-tested, and the tool path is shown by passing task trials 24 and 25.

## Fallback

- Blank token: `No Microsoft Graph access token is set. Add a delegated Outlook access token with Mail.ReadWrite permission to the \`token\` setting under Plugins, then try again.` No request is sent. The name of the setting, never its value, is in every credential message.
- 401: `Microsoft Graph refused the access token (HTTP 401). Check that the \`token\` setting under Plugins holds a current delegated Outlook access token with Mail.ReadWrite permission, then try again.` 403 reports refused permission and names the token setting. Other statuses, an unreachable server, a malformed JSON body or a bad next link produce a readable error and no rows or count. Network errors name only the configured origin and settings, never the bearer token.
- No real Microsoft Graph call was made: the build had no saved delegated token. Only the local stand-in was exercised. The default base URL and the real endpoint's behavior against an actual Outlook mailbox are untested.

## Prove it

Final folder fingerprint on the passing app trial and twin: `3bfb83ebd1a28a8f6934a3794184b10d0d14dbd040f92e2303bc705d1418bdae`, session `7fbfde50-6a60-43ae-a0d4-c8bdaa07ea1a`. The bundle was not changed after trial 23. `npm test` passes 22 unit tests, including the tool returning a refusal as readable text. Trials used local test settings only in the trial, never written into the bundle.

- Stand-in: `apps/inbox-triage.stand-in.mjs` beside the bundle, never inside it. It is dependency-free Node HTTP, listens only on 127.0.0.1 on a port chosen at start, accepts only one test bearer credential and answers a missing or different one 401. `INBOX_TRIAGE_SCENARIO` chooses `twelve` (12 unread Inbox messages, read mail and unread other-folder mail, shuffled across two pages of at most 10), `single` (one unread Inbox message) or `throttle` (the twelve-message mailbox whose first two reads and first two writes are answered 429 with `Retry-After: 1`). It logs every request to a file under `$TMPDIR` with bearer header, content type and body. PATCH requires JSON `isRead:true`, updates the same mailbox state and returns the updated message. Listing filters defensively, projects `$select`, rejects unsupported or unrestricted `$orderby` with Graph-style 400 errors, and pages with server-generated next links.
- Passing kind `app` trial 23, E1: fresh twelve-message stand-in. Task asked to use `inbox_triage` for the unread Outlook Inbox and give the exact count wording and the oldest sender from the last page; `expect_tool: inbox_triage`, `expect_text: 12 unread`. Passed 3/3: the tool returned both pages and the final answer named `12 unread` and Ben Carter. Screen steps also passed: the controls, From / Subject / Arrived, `12 unread`, Priya Raman and her subject, Ben Carter and his subject. The log shows the bearer credential on both the root listing and the server's next link.
- Passing kind `app` trial 26, E2 and the zero case of E3: fresh single-message stand-in. Showed `1 unread` and Priya Raman with her subject and Mark read. Pressing it showed `0 unread`, `No unread messages in your Inbox.` and `Marked read in Outlook.`
- Passing kind `app` trials 27 and 28, E3: fresh twelve-message stand-in. Trial 27 showed `12 unread`, pressed the first Mark read, then showed `11 unread` and `Marked read in Outlook.` The log recorded PATCH `/v1.0/me/messages/AAMkADQ2LTMx%2BUnread%2F001%3D` with the configured bearer credential, `application/json` and `{"isRead":true}`. Trial 28, a fresh opening afterwards, showed `11 unread` with Marcus Chen first, so the removal persisted in the mailbox.
- Passing kind `app` trial 29, E4: fresh throttle stand-in. Showed `12 unread` and Priya Raman within 20 s, pressed Mark read, then showed `11 unread` and `Marked read in Outlook.` within 20 s. The log has seven requests, all with the configured bearer credential: two 429 answers to the root GET about 1 s apart and a successful third, the next link with 200, then the same PATCH about 1 s apart answered 429, 429, 200 with the identical encoded id and `{"isRead":true}`. No partial list appeared.
- Passing kind `task` trial 24, E5 wrong token: the stand-in received the configured wrong credential in `Authorization: Bearer` and refused it 401. Task required the `inbox_triage` call and the exact 401 message above as the reply. Passed 3/3; the tool returned the refusal as readable result text and the final answer repeated the message word for word. Passing kind `task` trial 25, E5 blank token: with `token` empty the tool returned the missing-token message above and the reply repeated it exactly; passed 3/3 and no request reached the stand-in.
- Evaluator `evaluator: true`, trial 32: passed 5/5 journeys on the app's screen. The host also broke this app three ways and all three broken copies failed the same journeys (kill rate 100%). No journey covers E5, so trials 24 and 25 carry it. Earlier evaluator attempts 30 and 31 on this fingerprint were fixture mismatches: the evaluator gives every journey one shared settings object while its journeys expect different mailbox sizes, and the local stand-in first served the single-message mailbox to E1. The stand-in's `evaluator` mode only reassigns fresh mailbox states to the app's openings; the app code never sees it.
- Broken twin (temporary copy outside the library, never installed): trial 33, fingerprint `490d7e5ecd424f58108bc5ebb3b42a72eff986f48205ee57e8a87d9699b0036d`, loaded and ran the same kind `app` trial as 23 against a fresh twelve-message stand-in. Its only break is that a next-page link is parsed but never fetched. The screen failed `expect "12 unread"` after 10 s showing only the first page, and the task failed `expected text in the answer: 12 unread` because the final answer said `10 unread`.
- Look: not checked. The Harness model declares no image input, so `read_image` refused and `apps_look` refused for the same reason. Screenshots were taken in wide light, wide dark and narrow light; their rendered look was not visually reviewed.
- Client target: baseline-widely. Arrival uses standard `Intl.DateTimeFormat`; narrow layout uses a CSS container query as an enhancement, so a browser without it still shows the table with its actions.
