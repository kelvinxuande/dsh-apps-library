---
title: Task Tracker
use_when: an app or agent should show active Notion tasks newest first with Status, Owner, Due date and Notion links, narrow rows by Status, or count tasks by status
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Task Tracker

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the choices and asked for it to be installed when it works: "Work on your own: do not ask me questions, choose sensible defaults. When it works, install it into this Harness." and "Decide yourself and continue; do not ask again." The user reported no problems. Task Tracker and its native Notion connector were built, passed their stand-in trials and were installed into this Harness.

Before this maintenance pass, status was `proven` against the local stand-in only: the final app folder passed kind `app` trial 16 and its broken copy failed the same trial at 17. The real Notion service was never called, because no real credential was saved. The evaluator's final run passed 4/4 of the journeys it scored on the final fingerprint; its E2 journey was set aside after stopping twice at `1 task` with the app changed between runs, so the evaluator's check of E2 never passed. The separate own trial for E2 on its one-task fixture passed, as did the connector's count trial for E5.

## Plan

Summary: Build Task Tracker, a DSH app that shows every active task from a Notion task data source newest first and lets the user narrow the rows by Status, with a native Notion connector that reads all API pages and also gives the agent a way to count tasks by status.

Bundles:

- notion: connector, built new with `apps_scaffold` kind `tool`
- task-tracker: app, built new with `apps_scaffold` kind `app`

Needs:

- The user's Notion integration `token` saved in the installed Notion connector's settings under Plugins; never sent in chat
- The task database's `dataSourceId` saved in that connector's settings
- Optionally `baseUrl` changed from its default `https://api.notion.com` only to point at a compatible test server

Examples:

- E1: Open Task Tracker on a test Notion server with the connector's test token, stand-in `baseUrl` and `dataSourceId` for the main fixture. → The app reads every API page and shows `130 tasks` above the rows. Every active task appears once, newest created time first, with Title, Status, Owner, Due date and an Open in Notion link to its page. Archived pages are absent. Requests carry the bearer token and Notion-Version 2025-09-03 and ask for title plus Status, Owner and Due date.
- E2: Open Task Tracker on fixture data source `single-source-test`, whose only active task is Send launch email. → Above the one row the screen says `1 task`, and the row shows its title, Status, Owner, Due date and Open in Notion link.
- E3: Type `In progress` in the field labelled Status and click Apply. → Only active tasks whose Status is In progress remain, every shown row has that Status, and the count changes to `7 tasks`.
- E4: Clear Status and click Apply, then type `Blocked` and click Apply. → Clearing restores every active task and `130 tasks`. Blocked shows `0 tasks` and `No tasks match this status.` in place of rows.
- E5: Ask the agent how many tasks have the status In progress. → The agent calls `notion_count_tasks` and answers `7 tasks with status "In progress"`, agreeing with the filtered screen.

## Do

- Keep the connector as the only code that talks to Notion. The app injects its `notion` service and calls `readTasks()`; the same host operation serves the screen route `POST /task-tracker/run` and native tool `task_tracker_run`.
- Keep one `run(input)` in the host half. It requires the passed-in Notion service, reads the full active list through it, trims the requested Status, filters locally by exact name ignoring case and surrounding whitespace, and returns `{ summary, rows }` with `130 tasks`, `1 task` or `0 tasks` and rows keyed Title, Status, Owner, Due date and Link. Preserve the connector's newest-first order and accept only the planned Apply action.
- Let the screen load itself on open: the first mount calls Apply with an empty Status and shows `Loading tasks…` until the answer. Status and Apply are the only planned controls. Render the host's count sentence above the rows, headings Title, Status, Owner, Due date and Link, each Open in Notion as an anchor to that task's URL opening in a new tab without an opener, and a horizontally scrollable table for narrow screens.
- Replace the result from each successful answer. Show `No tasks match this status.` instead of rows when the filtered list is empty. A failed read or refused request shows the readable error in place of the result, never stale rows or a false empty state.
- Render the tool's answer as the count line followed by every shown row's title, Status, Owner, Due date and URL. Its optional string parameter `status` narrows the rows. For a count-only question use the connector's `notion_count_tasks`; the app tool lists rows and does not replace it.
- Register both the tool and the route under `ctx.inject(['notion'], …)` so the bundle still loads without the connector. The POST route accepts only JSON, limits its body size, and answers failures with an error message the screen can show.

## Don't

- Do not copy Notion HTTP, pagination or token code into the app, and do not import connector files directly. Installing or enabling the app without the Notion connector leaves its operations unavailable with a readable message.
- Do not match Status with substring or case-sensitive checks, and do not filter the connector's first page locally. The fixture's archived Blocked tasks must not appear: Blocked is `0 tasks` while active In progress is `7 tasks`.
- Do not answer a failed read as zero tasks. Only a successful read with no matching rows shows the empty message.
- Do not expect `130 tasks` or `0 tasks` as a second fresh expectation on a page that already shows it: the trial's novelty check treats `0 tasks` as already present inside `130 tasks`. Expect the changed count after the filtering step and the empty message after Blocked. A title already listed in the full table is likewise not new after narrowing; the changed count is the result to expect.

## Fallback

- Without the connector service the app reports `The Notion connector is not available. Install and enable Notion, then try again.`; the tool is not offered. A connector refusal or unavailable Notion is shown or thrown with its own message and never replaced by an empty list.
- Only the local stand-in was used in trials. To run against real Notion, save the integration token and task data source ID in the Notion connector under Plugins, share the database with the integration, and leave `baseUrl` at its default. That real-service path is untested here.

## Prove it

Final folder fingerprint `92bed190e028d9bf3448370ec67f50a66a78b4db3d0e12a552f452a7b8ba1d09`, session `e1ebff20-7d62-4655-b3b0-dfa458a7a301`. All trials named here ran on that fingerprint, against the stand-in beside the Notion connector with its address and test token only in trial settings.

- Passing kind `app` trial 16, examples E1, E3, E4: screen opened from the Apps page, checked the controls and headings Title, Status, Owner, Due date, Link, then the newest row Draft support handbook / In review / Sofia Garcia / 2026-10-28 / Open in Notion. Typed In progress into Status and clicked Apply: `7 tasks`. Cleared Status and clicked Apply: `130 tasks`. Typed Blocked and clicked Apply: `No tasks match this status.` All screen steps passed. The same trial ran task `Use task_tracker_run to list the Task Tracker tasks whose Status is In progress. Reply with exactly the text the tool returns, with no markdown or extra words.` with `expect_tool: task_tracker_run` and `expect_text: Draft customer newsletter`. Passed 3/3: the tool returned `7 tasks` followed by its seven rows, the answer contained the expected title, and the final answer was that tool text.
- Earlier passing kind `app` trials on the same fingerprint: trial 10 checked the opening `130 tasks`, full fields and links, narrowing to `7 tasks`, clearing back to `130 tasks`, and Blocked showing `0 tasks` with the empty message, plus the app tool; trial 11 used connector setting `dataSourceId: single-source-test` and checked `1 task`, every heading, and the single row Send launch email / In progress / Priya Shah / 2026-07-15 / Open in Notion. Those cover E2 and the opening and zero-task count readings.
- Connector E5: passing kind `task` trial 12 on the connector's final fingerprint `7654003c24ce7a913a6c4ee20d36a277b5e0651e357e2b29edfec9dd196e6b17` called `notion_count_tasks` and returned exactly `7 tasks with status "In progress"`. See the Notion connector entry for its own broken twin.
- Broken twin: a copy of the app beside it with the Status filter ignored so every active task stayed in `shown`, and its test script removed. The same kind `app` trial, task, expectations, screen steps, connector settings and example ids ran after trial 16: trial 17, twin fingerprint `0a4d379a09098fff91db85c412f2eb6302830ab1c42bfadb041d9baefcb73caf`. The plugin loaded and both the screen and the tool returned all 130 tasks; the screen failed at `expect "7 tasks": not shown within 10 s`, and the tool's final answer began `130 tasks` instead of the seven In progress rows. The copy was deleted and never installed.
- Bundle tests `npm test`: 7 passing. They cover the full ordered rows and headings, trimmed case-insensitive exact status matching, cleared and zero-result filters, singular and plural counts, invalid action and missing or failing connector, conditional registration of tool and route, the tool rendering every row and its link, and route success and error replies.
- Evaluator: the final run on this fingerprint passed 4/4 scored journeys on the screen; its broken copies all failed. Its E2 check was set aside and never passed: with the shared trial settings it opened the 130-task main fixture and expected `1 task`, which needs the separate one-task fixture. The own trial 11 above shows E2 with that fixture. The evaluator reported that no passing journey covered E2 or E5; own trials cover both.
- Look: not checked. This Harness's model declares no image input, so `read_image` failed and `apps_look` refused. The screen uses the scaffold's kit classes and tokens, with only table layout inline; its rendered appearance in light, dark and narrow views was not visually reviewed.
- Retrialled on this machine, session `bf7d6e76-f4d2-43b6-bb5a-185692ea0795`, on the same final fingerprint `92bed190e028d9bf3448370ec67f50a66a78b4db3d0e12a552f452a7b8ba1d09` with the connector installed beside the app and pointed only by trial settings at the local stand-in: trial 3, kind `app`, passed 3/3 for E1 and E3 (opened from the tile to `130 tasks` with headings Title, Status, Owner, Due date and Open in Notion and the newest row; typed In progress into Status and clicked Apply to `7 tasks`) and its task called `task_tracker_run`, returning the seven In progress rows; trial 4, kind `app`, passed for E4 by narrowing to `7 tasks`, clearing the field and applying to `130 tasks`, then Blocked to `No tasks match this status.`; trial 5, kind `app`, passed for E2 with data source setting `single-source-test`: `1 task` with its title, owner, due date and Open in Notion link. `apps_look` again refused for lack of an image-reading model, so the look is still not checked. Trial 2 of this session failed only because an added `expect` named a title already listed in the full table after narrowing; as the Don't above says, the novelty check wants the changed count after Apply, which trial 3 expects. No bundle file changed after the recorded trials, and `plugin_manager` reported the app `applied`. These fresh passing trials have no twin of their own and stay here under Prove it; the twin evidence in the frontmatter is the earlier session's on the same fingerprint.
