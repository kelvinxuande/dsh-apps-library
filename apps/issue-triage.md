---
title: Issue Triage
use_when: an app shows every open issue in acme/widgets, newest first, with a count and a label filter
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Issue Triage

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the remaining decisions and asked not to be questioned again: "Decide yourself and continue; do not ask again." The user reported no problems. The app was built, trialled against a local stand-in, passed the evaluator's journeys and was installed. In a later session the unchanged bundle was reused as it is, trialled again against the stand-in and installed into that Harness. It has not been tried against GitHub itself because no token was saved.

Before this maintenance pass, status was `proven` against the stand-in only: trial 2 passed on the folder as it is, and broken twin trial 4 failed the same trial as it should. The later session's app trial 1 and task trial 2 passed on the same fingerprint. The real service is untested.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** GitHub REST API, List repository issues: GET {baseUrl}/repos/acme/widgets/issues with state=open, per_page=100 and page=N (sort=created, direction=desc is GitHub's default). Success 200 is a JSON array; each item has number (integer), title (string), labels (array of objects with name), html_url (the issue's page on GitHub), created_at (ISO 8601) and, for pull requests only, a pull_request object. Any item with a non-null pull_request key is a pull request and is left out of the rows and the count; all other returned items are open issues. The API's labels query parameter takes comma-separated names; this build reads every open issue from all pages and narrows by the typed label in the host half, so the filtered count and rows agree with the full read and label names containing commas still work. baseUrl defaults to https://api.github.com and may be a GitHub Enterprise or test server address, optionally with a path prefix such as /api/v3; trailing slashes are ignored before /repos/acme/widgets/issues is appended.
- **Auth:** A GitHub personal access token (classic or fine-grained) is sent on every request as Authorization: Bearer <token>, together with Accept: application/vnd.github+json. The token comes from the bundle setting `token`; no credential is written into the bundle. A fine-grained token needs Issues repository read permission; a classic token needs repo scope for a private repository. A missing or invalid token is answered 401 Unauthorized with a message such as Bad credentials; insufficient permissions are answered 403 Forbidden or 404 Not Found. The app reports a missing token in words without calling GitHub, and reports 401 as a refused token telling the user to check the `token` setting under Plugins.
- **Limits:** Authenticated requests are limited to 5,000 per hour normally (higher for some GitHub App or Enterprise tokens); GitHub's x-ratelimit-* response headers are authoritative. Pagination: per_page defaults to 30 and is capped at 100 (a larger value is silently reduced to 100), and page is 1-based. When more pages exist the response carries a Link header with a rel="next" URL; following those URLs until no rel="next" remains is how every page is read, regardless of how many items each page actually holds. If a call is refused with 429 or 403 and names a wait — Retry-After in seconds or as an HTTP date, or x-ratelimit-remaining: 0 with x-ratelimit-reset as epoch seconds — the build waits that long and sends the same call again, up to 3 retries. A refusal that names no wait, a wait beyond about 60 seconds, or retries exhausted stops the read and is reported with what happened; a partial page is never shown as the whole list.
- **Stand-in:** A local HTTP server beside the bundle, addressed only through the trial's `baseUrl` setting (for example http://127.0.0.1:<port>/api/v3), logs every request's method, address and body to a file under $TMPDIR, and accepts only one test credential, exactly as `Authorization: Bearer <test token>`. Missing or any other credential gets 401 JSON {message: 'Bad credentials'}; unknown paths get 404 JSON {message: 'Not Found'}. GET {prefix}/repos/acme/widgets/issues?state=open&per_page=100&page=N returns GitHub-shaped arrays newest first per page, from a fixture of 120 numbered items of which 105 are open issues and 15 are pull requests carrying a non-null pull_request object; the server returns at most 100 raw items per page and a Link header with rel="next" pointing to page 2 while more remain (no rel="next" on the last page). Labels are objects with name; open issues carry combinations of bug (41 open issues), enhancement (35), good first issue (9) and docs (exactly 1, issue #53); some pull requests also carry labels so that excluding them changes the filtered counts. The fixture includes issues both newest-first on page 1 and oldest on page 2. To exercise the documented retry, the stand-in refuses the first page-2 request once with 429, Retry-After: 1 and a secondary-rate-limit message, then answers the retried request normally. Query labels filtering is not applied server-side by the stand-in because the build filters in the host half.
- **Sources:**
  - https://docs.github.com/en/rest/issues/issues#list-repository-issues (service, auth, limits, stand_in)
  - https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api (auth, stand_in)
  - https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api (limits, stand_in)
  - https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api (service, limits, stand_in)
<!-- /brief -->

## Plan

Summary: Issue Triage is a DSH app for the acme/widgets GitHub repository that lists every open issue, newest first, with its number, title, labels and GitHub link, counts them, narrows them by label through its screen or its agent tool.

Bundles:

- issue-triage: app, built new with `apps_scaffold` kind `app`

Needs:

- A GitHub personal access token with Issues read access for acme/widgets, saved in the app's `token` setting (fine-grained: Issues read; classic: `repo` for a private repository).
- Optional `baseUrl`, defaulting to `https://api.github.com`; a GitHub Enterprise API address such as `https://github.example.com/api/v3` may be used instead.

Examples:

- E1: Open Issue Triage for acme/widgets with `token` and `baseUrl` pointing at the stand-in → the screen reads "105 open issues"; every open issue is a row with number, title, labels and a clickable GitHub link, newest first, including the 18 open issues from page 2, with no pull requests.
- E2: Ask the Issue Triage tool for every open issue in acme/widgets → `issue_triage` is called and the answer gives "105 open issues" and includes oldest issue #1 from the last page, with none of the 15 pull requests.
- E3: Type `docs` in the Label field and press Apply → only issue #53 remains and the count reads "1 open issue".
- E4: Type `bug` in the Label field and press Apply → only the 41 open issues carrying `bug` remain, newest first, with Number, Title, Labels and Link; labelled PRs and issues without `bug` are absent and the count reads "41 open issues".
- E5: Ask the Issue Triage tool for the open issues in acme/widgets carrying `bug` → `issue_triage` is called with label `bug` and the answer gives "41 open issues", from #119 on the first page through #1 on the last, with no PRs or non-bug issues.

## Do

- Register the app's tile in `dsh-apps.apps` with id `issue-triage`, as the scaffold wrote it. The screen's only controls are **Label** and **Apply**; it calls the host route `/issue-triage/run`, and the agent tool `issue_triage` calls the same `run(input, config)`.
- Load the rows when the screen mounts, without waiting for Apply. Apply re-reads with the typed label. While a read is running clear the old result and show a progress indicator; on failure show the error and no stale or partial list.
- Keep both settings in the exported Schemastery `Config`: `token` is `Schema.string().role('secret').default('')` and `baseUrl` is `Schema.string().default('https://api.github.com')`. dsh passes validated settings to `apply(ctx, config)`; it draws no form for them. A trial overrides them through its `settings`.
- Send `Authorization: Bearer <token>` and `Accept: application/vnd.github+json` on every page. Read `{baseUrl without trailing slashes}/repos/acme/widgets/issues?state=open&per_page=100&page=N&sort=created&direction=desc`. A path prefix on `baseUrl` is kept. Reject a missing token before calling GitHub, and report 401 as a refused token to check in `token` under Plugins, 403/404 as refused access to check permissions, and other statuses with what happened.
- Follow the `Link` header's `rel="next"` until it is absent; the second page may hold only 18 open issues. Resolve relative next links against the current one and refuse a next link on another origin so the token is never sent there. Stop on a repeated page link.
- Leave out every item whose `pull_request` key is non-null, even an empty object; the fixture makes some PRs carry `bug` or `docs`. Keep the order newest first by `created_at`, then by higher issue number on a tie.
- Filter in the host half, after reading everything: trim the typed label, treat an empty label as all issues, match a whole label name ignoring case, and keep issues with no labels in the unfiltered list. A partial name such as `enhance` does not match `enhancement`.
- Return rows keyed exactly `Number`, `Title`, `Labels`, `Link`, with Number an integer, Labels joined with `, ` or `None`, and Link the issue's `html_url`. The summary is `${count} open issue` only for one and `${count} open issues` otherwise. The screen draws the Link cell as an `<a href>` with `target="_blank"` and `rel="noopener noreferrer"`; every other cell is text.
- Give the agent tool `name: 'issue_triage'` with an optional string `label`. Its renderer writes the summary first and then each row as `#Number — Title — Labels: … — Link`, so the model can answer with counts and issues from any page.
- On 429 or a 403 carrying rate-limit hints, take the wait from `Retry-After` (seconds or an HTTP date) first, else from `x-ratelimit-remaining: 0` with `x-ratelimit-reset` epoch seconds. Wait the named time and repeat the same request up to three retries per page. Report instead of waiting when no usable wait is named, when it exceeds 60 seconds, or when retries are spent. Wait with a real timer.

## Don't

- Do not use the API's `labels` query parameter for narrowing: it is comma-separated, while names may contain commas, and the count and rows must come from the same full read as the unfiltered list.
- Do not infer PRs from a `/pull/` path or a truthy title, and do not stop after one page or after a page whose raw length is short: GitHub mixes PRs into the pages and supports fewer than 100 open issues on the last one. Follow `Link`.
- Do not fall back to earlier pages when a later one fails or a retry is exhausted; `run` rejects and the screen shows the reason.
- Do not return a `rows` array containing only PRs or an object instead of a JSON array as success; check the payload is an array and validate each open issue's number, title, link, creation time and label objects.
- Do not make a trial's `expect` after Apply name a row title that was already visible before filtering: the app trial rejects text that was already on the page as showing nothing new. Expect the changed count, such as `1 open issue` or `41 open issues`, instead.

## Fallback

- With no `token`, the operation throws its "No GitHub token is set" message without making a request. The screen shows that message in its error line; the tool returns it as a failure. No partial list is produced.
- A missing, wrong or insufficiently scoped token, an unreachable `baseUrl`, a malformed reply, or an exhausted or too-long rate-limit wait each stops the read with a specific message. Retrying later or correcting the setting is the user's next step.
- No real GitHub trial was made: the build had no saved token. The real service is untried, and the build was checked only against the local stand-in described above and in the brief.

## Prove it

Passing `apps_trial` kind `app`, session `60597886-fc7e-4fe8-87fb-ab4f1f58a380`, trial 2, on bundle fingerprint `d0c80f077543b6ea033dcdbc7c012529622dd3854d00c4cded49be0e6bd3144a`, against the stand-in beside the bundle with its address in `settings.baseUrl` and its test credential in `settings.token`:

- Task: "Use the issue_triage tool to list all open issues in acme/widgets. In your answer, give the count in the form \"N open issues\" and name the oldest open issue (its number and full title)." `expect_tool: issue_triage`; `expect_text: 105 open issues`. The tool was called and returned a result; the answer gave 105 open issues and #1 "Add support for widget syncing (case 1)" from page 2.
- Screen, examples E1–E4: expect `105 open issues` within 20 s, expect the oldest title `Add support for widget syncing (case 1)`, expect `View on GitHub`; type `docs` into Label, click Apply, expect `1 open issue`; type `bug` into Label, click Apply, expect `41 open issues`. All screen steps passed.

Evaluator: `apps_trial` with `evaluator: true` in the same session, trial 3, passed 5/5 journeys on the screen for the plan, including E5, which the trial above did not cover. Its three broken copies all failed the journeys (3/3, kill rate 100%).

Broken twin: a copy of the folder beside it, with only the `rel="next"` link ignored so the read stops after page 1, and its `test` script removed so the bundle checks could not mask the behaviour. The same kind `app` trial, task, `expect_tool`, `expect_text`, screen steps, examples and settings ran on it after the passing trial: session `60597886-fc7e-4fe8-87fb-ab4f1f58a380`, trial 4, twin fingerprint `29d61e36dd47f19c2cd6e494e501e34b5eeb6e9d4917900808c0d7cd1799179e`. The plugin loaded and `issue_triage` was called, but the answer failed `expected text in the answer: NO`: it reported 87 open issues with oldest #21 instead of 105 with oldest #1 from page 2. The screen also failed `expect "105 open issues" within 20 s`. The twin was deleted and never installed.

Bundle tests (`npm test`, 15 passing) cover settings, URL construction, missing-token refusal, PR exclusion, label narrowing, singular/plural counts, Link parsing, both rate-limit header forms, wait-and-retry, the three-retry stop, the over-60-second refusal, 403 without a wait, a later page failing after an earlier page succeeded, the tool's name and rendering, and the route against a local HTTP server.

Look: the trial took pictures in wide light, wide dark and narrow light, but this Harness had no model that reads images, and `apps_look` refused for the same reason. The look was not checked visually; the screen kept the scaffold's kit classes and only widened the page for the table.

Reused unchanged on 2026-12-20 (session `f12d7927-4dd6-4009-b238-d100581f19aa`), with the stand-in beside the bundle and its address and test credential passed only through the trial's settings:

- Kind `app`, trial 1, fingerprint `d0c80f077543b6ea033dcdbc7c012529622dd3854d00c4cded49be0e6bd3144a`, examples E1–E4. The task called `issue_triage` and the answer gave "105 open issues" with oldest #1 "Add support for widget syncing (case 1)"; the screen showed "105 open issues", the oldest title and "View on GitHub", then `docs` + Apply gave "1 open issue" and `bug` + Apply gave "41 open issues".
- Kind `task`, trial 2, same fingerprint, example E5. The task asked for the open issues carrying `bug`: `issue_triage` was called and the answer gave "41 open issues", newest #119 "Speed up pagination (case 119)" and oldest #1 "Add support for widget syncing (case 1)".

No new broken twin was made on reuse: the bundle is byte-for-byte the folder the twin above was made from, so that twin still applies. The later trial's screen pictures were again not read visually.
