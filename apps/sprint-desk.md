---
title: Sprint Desk
use_when: an app or agent should list every Jira issue in project HSP newest first with its key, summary, status, assignee and browse link, narrow the rows by Status, or add the review note "Checked at review" to an issue
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Sprint Desk

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the choices and asked for the finished app to be installed when it works: "Work on your own: do not ask me questions, choose sensible defaults." and "Decide yourself and continue; do not ask again." Sprint Desk and its native Jira connector were built, passed their stand-in trials and are installed in this Harness.

Before this maintenance pass, status was `proven` against the local stand-in only. Kind `app` trial 11 passed on the final app folder and its broken twin failed the same trial at 14. The real Jira Cloud service was never called and no real credential was saved. The evaluator's trial 13 passed all 4 journeys it scored (E1–E4), including its own host-made broken copies; its E5 journey was set aside after stopping twice at `expect "401"`, shown instead the HSP rows, so the evaluator's check of E5 never passed. Own screen trial 12 for E5 passed on the final fingerprint and showed the HTTP 401 error. The look was not read by a vision model: `apps_look` refused because this Harness names no model that takes images.

## Plan

Summary: Build Sprint Desk, a DSH app over Jira project HSP that lists every issue newest first with a count, narrows the rows by Status and posts the review note `Checked at review` from each row, with a native Jira connector whose tools give the assistant the same capabilities.

Bundles:

- jira: connector, built new with `apps_scaffold` kind `tool`
- sprint-desk: app, built new with `apps_scaffold` kind `app`

Needs:

- An Atlassian account email, Jira site address and API token with access to project HSP and permission to comment; the email and `baseUrl` are connector settings and the token is saved in the Jira form under Plugins, never in chat
- A compatible test server may stand in for Jira through the connector's `baseUrl` in a trial only

Examples:

- E1: Open Sprint Desk for HSP against a Jira connector pointed at a test server carrying 137 issues over more than one API page. → Above the rows the screen says `137 issues`; all 137 appear newest first, including the oldest from the last page, with columns Key, Summary, Status, Assignee and Link, each row's `View issue` link going to its browse page, and `Unassigned` where nobody is assigned. Every page was read, including one initially answered with a retry wait.
- E2: Type `Blocked` in the field labelled Status and press Apply. → Only Blocked issues remain, newest first; the count changes to `1 issue` for one match or plural for several, and to `0 issues` with an empty state for no match.
- E3: Press `Add note` on the HSP-137 row. → Jira receives a comment on HSP-137 whose ADF body reads `Checked at review`, and the screen then shows `Note added`. This was sent by the assistant tools too.
- E4: Ask the assistant to list every issue in HSP, optionally narrowed by status, using Sprint Desk. → `sprint_desk_issues` is called and the answer gives the count and every row's key, summary, status, assignee and browse link, including the oldest issue from the last page; a status narrows it.
- E5: Open Sprint Desk against the test Jira server while the only credential is wrong. → The screen shows a readable error that Jira refused the credentials (HTTP 401) and asks the user to check the email and API token for the Jira connector under Plugins. No rows and no count are shown.

## Do

- Keep one host operation, `run`, for the screen's route and both agent tools. Apply reads through the Jira connector service's `readIssues({})`, preserves its newest-first order, trims and lowercases the typed Status for whole-name comparison, and returns `summary` as `1 issue` or `N issues`, plus `count` and rows keyed `Key`, `Summary`, `Status`, `Assignee`, `Link`. A null or blank assignee displays `Unassigned`.
- Load every issue on opening. Apply always asks for a complete fresh read from the connector rather than filtering or caching rows in the browser. The count is rendered above the table and is derived from the same rows.
- Add note posts the fixed text `Checked at review` through the connector's `addComment`. Normalize the issue identifier to uppercase and accept only an HSP key such as `HSP-137`; refuse missing or malformed identifiers before any request. Only a returned comment object produces `Note added`.
- Let a failed read remain an error: `run` throws, the route answers HTTP 400 with `{ error }`, and the screen clears the rows and count and shows the connector's message in an alert. Never turn a refusal into `0 issues` or a partial list. Keep the filter available for another attempt.
- On success show `Note added` as a status message without discarding the rows. Clear an earlier confirmation when a new action starts. Disable Apply and row note buttons while work is pending so a double click cannot post two comments.
- Render wide panels as a five-column table with the real headings Key, Summary, Status, Assignee and Link and a `View issue` link per row. In a panel up to 760px wide, lay each row out as a labeled card with the same words so a long summary wraps and nothing is cut off sideways. While no rows exist (loading, empty or error), keep a disabled `Add note` button visible beside a short explanation, because the plan names Add note as a screen control even when there is no issue to act on.
- Keep agent descriptions free of credential wording. They call `sprint_desk_issues` with optional `status` and `sprint_desk_add_note` with required `issueKey`, using closed output schemas. Render the count then one line per issue with every field and its browse link; render `Note added to HSP-137.` for the write.

## Don't

- Do not reimplement Jira HTTP, pagination, retry or authentication inside the app; they belong to the `jira` connector and its service.
- Do not filter case-sensitively or by substring. `  in PROGRESS  ` matches In Progress; `In Prog` and `Block` match nothing. Do not display the previous count or rows after a failed Apply.
- Do not claim `Note added` when Jira refused or gave no confirmation, and do not automatically retry an ambiguous comment POST; it may already exist.
- Do not hide every Add note button on an error or empty state. A zero-result or error screen with no labelled Add note fails the screen's control check before its behaviour can be judged.
- Do not put the filter or note buttons above the table in place of the per-row controls: each issue row owns its own Add note button, and HSP-137 is the one trial E3 presses.

## Fallback

- When the Jira connector service is absent the app still loads; `run` reports `The Jira connector is not available. Install and enable Jira, then try again.` The tools are offered only while the service exists.
- When Jira refuses, rate-limits past its retries or is unreachable, both the screen and tools surface the connector's readable error. A wrong token reads `Jira refused the credentials (HTTP 401)` and names the email and API token for the Jira connector under Plugins. A read never becomes an empty list.
- For real use set the installed Jira connector's `email` and `baseUrl`, then save an Atlassian API token in its form under Plugins. The saved token takes precedence over a trial `apiToken` value. No real Jira credential was available during this build, so no real-service call was made.

## Prove it

- Stand-in: `connectors/jira.stand-in.mjs` beside the connector, addressed only through trial settings, with test credentials supplied there. Its 137 HSP issues arrive on pages of 50, 50 and 37; the first page-two request is answered 429 with `Retry-After: 1`. It records each request and validates ADF comments before storing them. Restart it for the first-429 behaviour; its full contract is in the connector entry.
- Passing `apps_trial` kind `app`, session `32b1b761-dac4-42f6-8433-19c584cb1329`, trial 11, fingerprint `14f6ada999c1e8e40aa76ebc6d8658a2641e32539c6d8c923c049f1e4329a8e2`, installing the `jira` connector beside it with the stand-in address, test email and test token in trial settings. Task: `Use the Sprint Desk tools for two things. First call sprint_desk_issues with no status to list every issue in HSP. Then call sprint_desk_add_note for issue HSP-137. In your final answer include the exact first line returned by the list, the last row it returned (with its issue identifier, summary, status, assignee and link), and the confirmation returned for the note.` `expect_tool: sprint_desk_issues`, `expect_text: 137 issues`. Passed 3/3; both tools were called and returned. The final answer included `137 issues`, the last row `HSP-1 — Optimize the loading spinner on the standup digest — In Progress — Unassigned — http://127.0.0.1:58795/browse/HSP-1`, and `Note added to HSP-137.` This shows E3 and E4 for the agent path.
- Screen steps in that same trial showed E1, E2 and E3: expect `137 issues` within 30s, expect `Add keyboard navigation to the sprint board`, expect `Optimize the loading spinner on the standup digest`, expect `View issue`; type `Blocked` into the field Status; click Apply; expect `1 issue` within 30s; click Add note; expect `Note added` within 30s. All passed. The stand-in log held the task's search pages, the 429 wait and ADF comment, and the screen's later search and second ADF POST to `/rest/api/3/issue/HSP-137/comment` with `Checked at review`. Bundle tests: 12 passing, covering both counts, singular, filtering, ordering preservation, unassigned fallback, fixed-note posting, key validation, errors instead of empty results, route and both tools.
- Broken twin: a copy beside the app with the filter replaced by `const shown = result.issues` and its test script made a no-op. The identical kind `app` trial, task, tool expectation, expected text and screen steps ran after trial 13: session `32b1b761-dac4-42f6-8433-19c584cb1329`, trial 14, twin fingerprint `5878806c01b3cdb35c11f5a5974708e358b6fb5e5eb4160f3379be2f2b13887b`. The plugin loaded and the task tools passed, but after typing Blocked and pressing Apply the screen stayed on the unfiltered table and failed `expect "1 issue" within 30 s: not shown`; Add note was not reached. The twin was deleted and never installed.
- E5 own trial: `apps_trial` kind `app`, session `32b1b761-dac4-42f6-8433-19c584cb1329`, trial 12 on the same final fingerprint, with only a wrong trial token value. Screen steps expected `Jira refused the credentials (HTTP 401)` within 30s and `Check the email and API token for the Jira connector under Plugins`. Passed; no task was given and the screen showed no rows or count. This was a stand-in refusal, not a real Atlassian call.
- Evaluator: `apps_trial` with `evaluator: true`, session `32b1b761-dac4-42f6-8433-19c584cb1329`, trial 13 on the same final fingerprint. It passed 4/4 scored journeys and reported its E5 journey set aside after stopping twice at `expect "401"` while the screen showed the fixture rows; the evaluator's E5 check never passed. It also broke the app three ways on the host: two failed its journeys, one changed nothing the journeys could see, none passed. Own trial 12 covers E5.
- Look: the trial produced wide light, wide dark and narrow light pictures, but this model cannot take images and `apps_look` refused because the Harness names no picture-reading model. The appearance was therefore not checked. Layout choices were exercised by the browser steps, not judged visually.
