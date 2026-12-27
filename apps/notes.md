---
title: Notes
use_when: a panel in the sidebar to add notes and see them listed with a count, and a list_notes tool so chat reads the same saved notes
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Notes

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the frontmatter carries no `evidence`. Status remains `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the decisions and said "Decide yourself and continue; do not ask again.", and asked that it be installed when it works. The user reported no problems. A small Notes panel was built at the foot of the sidebar, with a read-only `list_notes` tool over the same durable notes, passed its trials and the evaluator's journeys, and was installed into this Harness.

Before this maintenance pass, status was `proposed`: the app trials passed on the final folder, and the evaluator's broken copies all failed its journeys, but no named broken twin was kept and trialled for this entry.

## Plan

Summary: Notes is a DSH app with a sidebar panel where the user adds notes, sees them listed with a live count, and a `list_notes` agent tool that reads the very same saved notes for questions asked in chat.

Bundles:

- notes: app, built new with `apps_scaffold` kind `app`

Needs: none — no outside service, account or credential.

Examples:

- E1: Open the Notes panel, type Buy milk in New note, then click Add note. → Buy milk appears in the list under the form and the panel shows 1 note.
- E2: Open the Notes panel, add Buy milk and then Call the dentist, each through New note and Add note. → The list shows Buy milk first and Call the dentist under it, and the panel shows 2 notes.
- E3: Open the Notes panel with no notes added and click Add note while New note is empty. → The panel shows Type a note first, then press Add note., adds nothing, and still shows 0 notes with No notes yet. Type a note above, then press Add note.
- E4: Add Buy milk and Call the dentist in the Notes panel, then ask in chat what my notes are. → The `list_notes` tool is called and returns both notes in the order they were added, with the count 2 notes, matching the panel.

## Do

- Keep the request's sidebar placement: register the compact `NotesPanel` in the root-scoped list slot `sidebar.footer.action` with id `notes`, under `package.json` `dsh.client.inject` `@deepseek-ai/dsh-client-ui-sidebar`. It renders at the foot of the sidebar, under Settings.
- Also register a tile in `dsh-apps.apps` with id `notes`, label `Notes` and `NotesApp.app = { description, icon }`, opening the same panel in a wider surface. This build planned the bundle as role `app`; `apps_trial` kind `app` refused a sidebar-only registration for a planned app, and accepted the bundle once the tile was there too. The tile was not in the first draft of the screen: say so plainly when reporting to the user.
- Keep one panel on screen when the tile is open. The tile view mounts with its own state; a tiny subscriber count lets the sidebar instance return `null` while a tile view is mounted, keeping its draft and saved list for when the tile closes. Without it, both `New note` fields are in the DOM at once. Return `null` from the sidebar instance when `wide === false` (the collapsed rail) without unmounting it or losing its state.
- Own the data in a storage domain: `defineDomain({ name: 'notes', version: 1, tables: { notes: domainTable(z.object({ notes: z.array(z.object({ id: z.string(), text: z.string(), addedAt: z.string() })) })) } })`. Open it through `ctx.inject(['storageDomain'], …)`, keep the handle and close it in the `scoped.effect` disposer. Declare `@deepseek-ai/dsh-storage-domain` and `zod` as direct dependencies; scaffold kind `app` does not include them.
- Store the whole list oldest-first in one keyed row (`saved`) with `table.put`, which resolves only once durable. Serialize writes through one promise chain, and read the current list inside each queued write, so two notes submitted together both survive in call order. Present only `text` and `addedAt` to callers; keep the generated `id` internal.
- Make `run(input)` the one async operation. `{ action: 'Add note', newNote }` trims with `String.trim()`, refuses an empty or whitespace-only result before touching storage with a `NoteInputError` whose message is exactly `Type a note first, then press Add note.`, appends, and returns `{ summary, count, notes }` for the whole new list. `{ action: 'List notes' }` only reads and returns the same shape. The panel POSTs the first; its opening GET, the tool's `execute`, and `render` all list.
- Format the count with `Intl.NumberFormat('en')`: `0 notes`, `1 note`, `2 notes`, `1,001 notes`. The summary and the panel's count both come from the host's answer, never from local adding on the client. Duplicate text is a separate note; insertion order is preserved.
- Make the agent tool read-only: `name: 'list_notes'`, no parameters, description saying it lists the user's saved sidebar notes oldest-first and never changes them. Output schema has `summary`, `count`, `notes[{ text, addedAt }]`; render is the count line followed by `1. text`, `2. text`, …, so the model can answer with the count and every note. Do not register a write tool; only the user adds notes through the panel.
- Bind the real `<label for>` `New note` to a single-line text input, `autoComplete="off"`, inside a `<form>` whose submit button says `Add note`. Enter submits too, guarded by `savingRef` against double submits and skipping while composing (`isComposing`).
- Keep the state honest on the client. Show `Loading notes…` until the opening GET answers. On a successful POST replace the whole list and summary from the response, clear the field and keep focus on it. On failure keep the draft and saved list, show the server's words in the same polite `role="status"` region as the count, set `aria-invalid` and `aria-describedby` only for a 400 validation error, and refocus the field. Guard the opening read with a revision counter so a slow GET cannot overwrite a newer successful add.
- Use the Harness tokens and `--dsh-content-font-size` for all styling: 36 px input and button, 44 px under `pointer: coarse`, primary for the count and button, a bordered quiet surface per note, error token plus words for the error, `overflow-wrap: anywhere` and `pre-wrap` on note text for long unbroken input. Keep only the two planned controls; no delete, edit, clear or retry buttons.

## Don't

- Do not plan a role `app` with a sidebar-only client for this dsh: the trial's preflight refuses it as "not on the Apps page" before running a step. The playbook's sidebar-panel rule and the `word-count` precedent describe a pure-client plugin; when the agreed plan is already an app, add the tile and keep the sidebar registration, then verify both.
- Do not put two live copies of the form in the DOM while the tile is open. They share static element ids and the same label, and a user or a trial finds two `New note` fields.
- Do not make the tool or its renderer write. Storage is host-side and invisible to the model except through `list_notes`.
- Do not render tone through `run` for the empty state or invent a different punctuation in the error. The screen shows exactly `No notes yet. Type a note above, then press Add note.` when the saved list is empty, and the server's `Type a note first, then press Add note.` on an empty submit.
- Do not expect already-visible text again as proof a failed submit changed nothing. `apps_trial` refused a second `expect "0 notes"` after the validation error because `0 notes` was on the page before the click. The E3 trial below ends by adding a valid note and expecting `1 note`, which shows the refused empty submit left no ghost note; the evaluator covers the unchanged empty state itself.

## Fallback

Storage is local; there is no outside service or credential to be missing. Without the `storageDomain` rows the bundle still loads (storage is opened under `ctx.inject`), and both the panel and `list_notes` report in words that notes are not available right now and to check the app's storage. Writes never resolve before durability, so a failed or absent backend cannot show a note as saved. The schema-validated JSON store survives plugin reloads and Harness restarts in the same profile; it is not shared between machines.

## Prove it

Final folder fingerprint `2c2d6c9e94d8a183042697fc9a42e6f51e0bb2239f24c4010cc700a3c9ae5c73`, session `15f4de41-dc5c-475b-9cbe-5a1f8c0be096`. Passing results below are on that fingerprint, after the last change to the bundle.

- `apps_trial` kind `app`, trial 5, examples `["E3"]`: on the fresh empty panel click `Add note`, expect `Type a note first, then press Add note.`, type `Buy milk` into `New note`, click `Add note`, expect `1 note`, then expect `Buy milk`. All nine screen checks passed (including opening the app from its tile and the planned controls). This proves empty submission is refused in words and the next valid submission produces exactly one note.
- `apps_trial` kind `app`, trial 6, examples `["E1","E2","E4"]`, `screen_first: true`: type `Buy milk` into `New note`, click `Add note`, expect `Buy milk` and `1 note`; type `Call the dentist` into `New note`, click `Add note`, expect `Call the dentist` and `2 notes`. Then task: "Use the list_notes tool to find out what my saved notes are. In your final answer, report the count and every note exactly as the tool returns them." with `expect_tool: list_notes`, `expect_text: Call the dentist`. Passed 3/3: the tool was called and returned a result, the answer contained the expected text, and its final answer was "You have **2 saved notes**: 1. Buy milk 2. Call the dentist". The task ran after the screen writes in the same trial and read those notes, so the panel and tool share one saved list, oldest first, with count `2 notes`.
- Evaluator, trial 7 (`evaluator: true`), on the same fingerprint: 4/4 journeys passed on the screen; three broken copies failed the journeys (3/3, kill rate 100%). It reports that no journey covers E4, the chat/tool example, which the task trial above covers.
- Reused as built in session `07e40359-80cb-4086-886f-f394a26356d3`, same fingerprint `2c2d6c9e94d8a183042697fc9a42e6f51e0bb2239f24c4010cc700a3c9ae5c73`, nothing changed in the bundle. `apps_check` passed all checks and 14 package tests. `apps_trial` kind `app`, trial 1, examples `["E3"]`: click `Add note` on the empty panel, expect `Type a note first, then press Add note.`, type `Buy milk` into `New note`, click `Add note`, expect `1 note` and `Buy milk` — passed in 7s. `apps_trial` kind `app`, trial 2, examples `["E1","E2","E4"]`, `screen_first: true`: type `Buy milk`, click `Add note`, expect `Buy milk` and `1 note`; type `Call the dentist`, click `Add note`, expect `Call the dentist` and `2 notes`; then the same `list_notes` task with `expect_tool: list_notes`, `expect_text: Call the dentist` — passed 3/3 in 9s, tool called and returned a result, final answer "There are **2** saved notes: 1. Buy milk 2. Call the dentist". Installed into this Harness with `plugin_manager` `install_bundle`; the result reported `application: "applied"`. Look was again not checked by a model: `apps_look` refused because this Harness's model takes no images.
- Bundle tests `npm test`: 14 passing. They cover `0 notes`/`1 note`/`2 notes`/`1,001 notes`, agent rendering, refusal of empty, whitespace-only and non-string input, the tool name and no-argument parameters, registration of one read-only tool and the route, trim and singular count, empty submit changing nothing, second note order and `2 notes`, duplicate text as separate notes, malformed JSON and wrong method, notes surviving close and reopen over the same backing rows, two concurrent adds serialized in order, and reads after disposal saying notes are unavailable without changing saved rows. These use an in-process storage stand-in for the host API; the real Harness storage backend was exercised by the passing app trials.

Look: not checked by a model. The trials took wide-light, wide-dark and narrow-light pictures, but this Harness's model does not accept image input: `read_image` and `apps_look` both refused for that reason. A desktop check through the computer-use tool also failed at its native helper (`NATIVE_IO: Writing a helper request failed`). The styling was written to Harness tokens only; its actual appearance, including dark mode, was not visually reviewed.
