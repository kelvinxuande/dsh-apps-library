---
title: Cycle Board
use_when: an app shows every active issue in Linear team ENG, newest first, with a count and a state filter
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Cycle Board

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the decisions and asked not to be questioned again: "Work on your own: do not ask me questions, choose sensible defaults. When it works, install it into this Harness." and "Decide yourself and continue; do not ask again." They reported no problems. The app was built, installed, and shown to work against a local Linear-shaped stand-in.

Before this maintenance pass, status was `proven` against the stand-in only: trial 1 passed on the folder as it is, and broken twin trial 6 failed on the pagination behaviour. Linear itself was not called because no real API key was saved; the real service is untested.

Reused as built in session `09deed1e-25eb-414b-947f-9e9ee80d1f23`: the folder was not changed, and the same fingerprint passed fresh `apps_trial` kind `app` runs on dsh 0.3.0-rc.4 before being installed again. Those runs rechecked the screen and the `cycle_board` tool against the stand-in; the original broken twin was not rerun and remains the twin behind `proven`.

## Plan

Summary: Cycle Board is a DSH app over Linear team ENG that reads every page of active issues, shows them newest first with a count and a State filter, and reports Linear's GraphQL errors instead of a partial list.

Bundles:

- cycle-board: app, built new with `apps_scaffold` kind `app`

Needs:

- A Linear personal API key with read access to team ENG, supplied in the app's `apiKey` setting. A trial supplies a test key in `settings`.
- Optional `baseUrl`, defaulting to Linear's real GraphQL endpoint `https://api.linear.app/graphql`; point it at a compatible test server when needed.

Examples:

- E1: Open Cycle Board with `apiKey` set to a valid test key and `baseUrl` pointing at a compatible test server holding active ENG issues over several pages, plus archived ENG issues and another team's issues. The server receives the key raw in `Authorization: <apiKey>`, with no Bearer prefix. The screen reads `113 issues`; all 113 active ENG issues are rows newest first (`ENG-113` through `ENG-1`) with Identifier, Title, State and Assignee, including the last page. Archived `ENG-114`–`ENG-116` and the DES team's issues are absent.
- E2: Type `In Progress` in the field labelled State and press Apply. Only the one active ENG issue in that state remains, still newest first; the count changes to `1 issue`, and the other states' rows are gone.
- E3: Open against a server whose first request names no page size and which holds more than 50 active ENG issues over three pages. The app reads Linear's default 50 per page (50, 50, 13), follows each cursor until `hasNextPage` is false, and totals 113 including the oldest `ENG-1` on the last page. Asking the `cycle_board` tool for all issues returns the same count and every row.
- E4: Type the name of a state with exactly one active ENG issue and press Apply: `In Progress` gives `1 issue`. Several matches read `N issues` (`Todo` gives `27 issues`); none gives `0 issues` with the empty state `No matching issues`.
- E5: Open with an invalid or missing `apiKey`, and separately against a server that answers HTTP 200 with a non-empty GraphQL `errors` array. The screen shows a readable error naming the `apiKey` setting or quoting Linear's message, with no rows and no count; a 200 carrying errors is a failure, never an empty or partial list.

## Do

- Keep both settings in the exported Schemastery `Config`: `apiKey` is `Schema.string().role('secret').default('')` and `baseUrl` is `Schema.string().default('https://api.linear.app/graphql')`. dsh passes validated settings to `apply(ctx, config)` and draws no form; a trial overrides them in `settings`. Never write a key into the bundle or an error.
- Send a personal API key exactly as `Authorization: <apiKey>` with `Content-Type: application/json` and `Accept: application/json`. Linear's personal keys are raw; only OAuth uses Bearer. A missing or blank key throws a message naming the `apiKey` setting before any request.
- POST one query to `baseUrl` as given (a path prefix or `/graphql` is kept; trailing slashes are dropped). Ask root `issues` with `filter: { team: { key: { eq: "ENG" } } }`, `after: $after` and `orderBy: createdAt`, selecting `id`, `identifier`, `title`, `createdAt`, `archivedAt`, `state { name }`, `assignee { name }`, and `pageInfo { hasNextPage endCursor }`.
- Omit `first` deliberately so Linear's default page of 50 applies. Omit `includeArchived` so the API default excludes archived issues, and also drop any node with a non-null `archivedAt` defensively. Do not filter by state in the query: read every active ENG issue first, then narrow in the host so the count, rows and agent always agree.
- Send `{ after: null }` first and then the previous page's `endCursor`. Continue until `hasNextPage` is false regardless of how short a page is. Refuse a non-empty cursor that repeats, a missing cursor while more pages remain, or malformed page info. Sort all collected issues newest first by parsed `createdAt`; equal times keep the order Linear returned.
- Treat any non-empty GraphQL `errors` array as failure on every HTTP status, including 200 and even when partial `data` is present. Quote Linear's messages in the thrown error and say nothing was listed. When the error looks like authentication (401/403, an auth error code or message) add a hint to check the `apiKey` setting. A plain 401 or 403 also names `apiKey`; other non-2xx responses report their status.
- Validate every active node before returning anything: identifier, title, workflow state name, creation time, and assignee shape. A missing or blank assignee name reads `Unassigned`. Any malformed node or reply rejects the whole read; never return earlier pages as the list.
- On HTTP 429, read `Retry-After` as seconds or an HTTP date first, else an exhausted `X-RateLimit-Reset` as epoch milliseconds. Wait that time and repeat the identical page request up to 3 retries. With no usable header back off 1 s, 2 s, 4 s. A wait over 60 seconds, or three retries spent, is reported with Linear's message rather than waited out. Sleep with a real timer.
- Filter in `matching` by exact whole state name after trimming and ignoring case; an empty or blank state keeps every active issue. Return rows keyed exactly `Identifier`, `Title`, `State`, `Assignee` and summary `${count} issue` only for one, `${count} issues` otherwise.
- Register the agent tool as `cycle_board` with optional string `state`. Its renderer writes the summary first and then one line per row: `Identifier — Title — State: … — Assignee: …`, so the model can report counts and issues from every page. The screen's route `/cycle-board/run` calls the same `run`.
- On mount the screen loads all active issues without waiting for Apply. Each Apply clears the old result and error first, disables the button and shows `Loading issues from Linear…`. Failures show only the reason, with no stale rows or count. A successful empty filter shows `No matching issues` under its `0 issues` count.

## Don't

- Do not send `Authorization: Bearer <personal key>`; Linear rejects that form for personal API keys, and the stand-in refuses it too.
- Do not trust HTTP 200 alone. Linear can report failures in a 200 body's `errors`; checking only `response.ok` and `data` would show a partial or empty list.
- Do not pass `first` on the first request or stop after a fixed page count. A short or empty page with `hasNextPage: true` is not the end.
- Do not use the API's state filter: filtering after the full read keeps the unfiltered and narrowed answers consistent and handles names with arbitrary spacing and case. Partial names such as `Progress` do not match `In Progress`.
- Do not show rows collected before a later page's GraphQL, auth, HTTP, rate-limit or shape failure. `run` rejects and the screen keeps no result.
- Do not put the stand-in or its address inside the bundle. It lives beside it and receives its address and test credential only through trial `settings`.

## Fallback

- Missing or blank `apiKey`: no request is made; the screen shows `No Linear API key is set…` naming the `apiKey` setting, and the tool fails with the same reason.
- Invalid key: the stand-in answers HTTP 401 with a Linear-shaped error; the app quotes Linear's message and points at `apiKey`, with no rows or count. The real service's exact refusal status was not observed without a key.
- HTTP 200 with non-empty `errors`: the app rejects before reading `data` and quotes Linear's message. Empty `errors: []` is not a failure.
- Unreachable endpoint, malformed JSON or GraphQL envelope, missing connection, malformed issue, or exhausted/too-long rate limit: a readable error saying nothing was listed. The user corrects settings or retries later.
- No real Linear trial was made because no real API key was saved. Everything above about the wire protocol was checked against the local stand-in and Linear's public documentation only.

## Prove it

Passing `apps_trial` kind `app`, session `28b786e9-111c-4ea6-976c-c9d52b98cc94`, trial 1, on fingerprint `231dbf84bd00ed5168fe98bd6bb1d0feeda211a291bd3e83f4bd1a324e1ee5b5`, with `settings.apiKey` set to the stand-in's test key and `settings.baseUrl` to its `/graphql` address on loopback.

- Task: "Use the cycle_board tool to list all active issues in Linear team ENG. In your answer, give the count exactly as the tool reports it and name the oldest issue (identifier and title)." `expect_tool: cycle_board`, `expect_text: 113 issues`. The tool was called and returned the result; the answer gave 113 issues and oldest `ENG-1 — Fix webhook retries`.
- Screen, examples E1–E4: expect `113 issues` within 30 s, the headings Identifier/Title/Assignee, `Unassigned`, and the oldest issue's title `Fix webhook retries (ENG-1)` from the third page. Type `In Progress` in State, click Apply, expect `1 issue`; type `Todo`, Apply, expect `27 issues`; type `Blocked`, Apply, expect `0 issues` and `No matching issues`. All steps passed.
- The stand-in is `cycle-board.stand-in.mjs` beside the bundle, mode `normal`. It logs each request to a file in the temporary folder, accepts only its exact raw test key in Authorization, returns Linear-shaped 401 errors otherwise, and serves active ENG issues over pages of 50, 50 and 13. Its fixture holds 113 active ENG issues with exactly one In Progress (`ENG-42`) and states Done, In Review, Todo and Backlog; `Todo` has 27. Three archived ENG issues with newer creation times and nine DES issues exist in the underlying data and never appear in the correct response.

Evaluator: `apps_trial` with `evaluator: true` in the same session, trial 2, passed 5/5 journeys on this screen for the plan. Its three broken copies all failed the journeys (3/3, kill rate 100%). The evaluator reported that no journey covered E5, so E5 was shown by separate passing app trials on the same fingerprint: trial 3 with a wrong `apiKey` expected Linear's authentication message and the `apiKey` setting hint; trial 4 with a blank `apiKey` expected `No Linear API key is set…`; trial 5 against a second stand-in in mode `graphql-errors` expected the quoted upstream error and `Nothing was listed; try again.` when HTTP returned 200 with both partial `data` and `errors`.

Broken twin: a copy of the folder beside it with only the cursor follow removed (`break` after reading the first page) and the `test` script taken out of its `package.json`. The same kind `app` trial, task, `expect_tool`, `expect_text`, screen steps, examples and settings ran on it after passing trial 1: session `28b786e9-111c-4ea6-976c-c9d52b98cc94`, trial 6, twin fingerprint `818d74bcd07073aaec0d261710390883c2f792e71bdc6eaa1f5ec1e4dd04db3e`. It loaded and called `cycle_board`, but the answer failed `expected text in the answer: NO`: it reported 50 issues with oldest `ENG-64` instead of 113 with `ENG-1` from later pages. The screen failed `expect "113 issues" within 30 s`. The twin was deleted and never installed.

Bundle tests: `npm test` passes 25 tests. They cover settings defaults, endpoint construction, missing-key refusal with zero requests, raw Authorization and no Bearer, the query omitting `first` and `includeArchived`, three pages of 50/50/13, short-page continuation, repeated and missing cursors, archived exclusion, assignee fallback and malformed nodes, newest-first ordering and tie stability, exact case-insensitive trimmed state matching, singular/plural/zero counts, host-side narrowing over one full read, HTTP 200 GraphQL errors with partial data, auth errors at 401 and 400, other HTTP failures, later-page failure with no partial result, malformed replies and issues, network failure, retry hints and backoff, retry exhaustion and too-long waits, tool name and rendering, route sharing, and a real loopback HTTP run.

Look: the trials took pictures in wide light, wide dark and narrow light. This Harness has no model that reads images (`read_image` refused and `apps_look` refused for the same reason), so the look was not visually checked. The screen kept the scaffold's kit classes, widened the page for the four-column table, and shows the empty state only after a successful zero-result read; only a model that reads pictures can confirm the rendered layout.

Reuse check, session `09deed1e-25eb-414b-947f-9e9ee80d1f23`, same fingerprint `231dbf84bd00ed5168fe98bd6bb1d0feeda211a291bd3e83f4bd1a324e1ee5b5`, both stand-ins as described above:

- Trial 2, kind `app`, passed with the same task, `expect_tool: cycle_board` and `expect_text: 113 issues`. The answer gave 113 issues and oldest `ENG-1 — Fix webhook retries`; the screen showed `113 issues`, `ENG-113`, the oldest title and `Unassigned`, then `In Progress` → `1 issue` and `Todo` → `27 issues`. It showed examples E1–E3.
- Trial 3, kind `app`, no task, showed E4: `Todo` → `27 issues`, `Blocked` → `0 issues` with `No matching issues`, cleared State → `113 issues`.
- Trial 4, kind `app`, with a wrong key against the normal stand-in, showed HTTP 401's quoted authentication error, the `apiKey` setting hint and `Nothing was listed; try again.`, with no rows or count.
- Trial 5, kind `app`, with a blank key, showed `No Linear API key is set.` naming `apiKey`; the stand-in's request log did not grow.
- Trial 6, kind `app`, with the valid test key against the `graphql-errors` stand-in, showed the quoted upstream error for HTTP 200 with `errors` and partial data, plus `Nothing was listed; try again.`; no partial list appeared.

Trials 4–6 showed E5. No new twin was made in this reuse session: it was not a new build and the bundle was not modified.
