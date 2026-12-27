---
title: Hacker News
use_when: an app or agent needs the latest Show HN stories or one Hacker News item through the public Firebase API v0
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
---

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` so normalized items expose the two relationship fields a caller needs to read top-level comments safely. `kids` is present as an array only when the raw official item has a `kids` array: positive whole ids, official order, no repeats, an empty array preserved, malformed entries dropped. `parent` is present only when the raw item has a positive whole parent id. Both tools' renderers and descriptions name the fields. No new requests, settings, credentials or failure semantics were added. The trial records below were for version `0.1.0` at an older fingerprint; they are history only and do not prove this version. The brief is unchanged. This maintenance pass ran only the folder's own unit tests (11 passing); it ran no `apps_trial`, no broken twin, no real-service check, no install, no profile change and no commit. Status remains `proposed` and the frontmatter carries no new evidence.

Proposed: the connector passed its stand-in trials and its broken twin failed, but the entry was written without a broken-twin fingerprint to put under `evidence`. A later read-only trial did reach the real service at the default `baseUrl`, but no broken twin was run on this folder for that check. Promote it to `proven` only after a passing trial of this folder and its twin are recorded together. Keep the agreed brief below.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** Hacker News Firebase API v0 (public, read-only), base address https://hacker-news.firebaseio.com/v0. Two operations are used: GET {baseUrl}/showstories.json returns a JSON array of up to 200 numeric ids of the latest Show HN stories; GET {baseUrl}/item/<id>.json returns one item object with id, type ('story', 'comment', 'job', 'poll', 'pollopt'), by, time (Unix seconds), title, url (absent for text-only stories), score (points), descendants (total comment count) and optional text (HTML). Deleted or dead items carry deleted/dead true and unknown ids may answer null. The connector fetches the Show HN ids, then each listed item, and also offers a single-item lookup by numeric id. Trailing slashes on baseUrl are ignored before /showstories.json or /item/<id>.json is appended; the default baseUrl is https://hacker-news.firebaseio.com/v0.
- **Auth:** None. The Hacker News API is public and read-only: no key, token, cookie or Authorization header is sent. Every call is an unauthenticated GET, and the user has to create and save nothing.
- **Limits:** The API documents no rate limit ('There is currently no rate limit'). The Show HN list holds at most 200 ids and each item is a separate request; the connector fetches them with bounded concurrency so a 200-item read does not open 200 sockets at once. Only removal of a non-optional field is an incompatible change and clients ignore unknown fields, so replies are read defensively. A non-2xx status, an unreachable baseUrl or a body that is not JSON is reported as a failure, never as an empty list.
- **Stand-in:** A local HTTP server kept beside the connector, addressed only through the trial's baseUrl setting (for example http://127.0.0.1:<port>/v0) and logging every request's method and address to a file under $TMPDIR. GET /v0/showstories.json answers a JSON array of numeric ids, newest first; GET /v0/item/<id>.json answers an HN-shaped item object, or null for an unknown id. Other paths answer 404 and other methods 405. It takes no credential because the real API takes none. Its fixture holds 26 live Show HN stories created today, with distinct scores in scrambled order so the top 20 by points are not the first 20 ids, plus older Show HN stories from yesterday and the day before (some with very high scores), one dead and one deleted story in the list, and a text-only story with no url. It also serves item 424242 as a known story for the single-item tool, and answers items deterministically relative to the local day on which the server started.
- **Sources:**
  - https://raw.githubusercontent.com/HackerNews/API/master/README.md (service, auth, limits, stand_in)
<!-- /brief -->

## Do

- Register the `hackerNews` service with `showStories(options)` (all listed stories, or the first `limit`) and `getItem(id)`. Expose `hacker_news_show_stories` with an optional integer `limit` (omit it for every listed story; one to 200 when given) and `hacker_news_get_item` with a required integer `id`.
- Keep `baseUrl` as the only setting, defaulting to `https://hacker-news.firebaseio.com/v0`. Trim trailing slashes and append `/showstories.json` or `/item/<id>.json`. Validate the address when called, not only when configured.
- Read with plain unauthenticated GET requests. Fetch items with bounded concurrency (eight at a time). Report a non-2xx status, network failure, non-JSON body or wrongly shaped reply as an error naming the operation.
- Normalize each item to `id`, `type`, `title`, `url`, `text`, `by`, `time`, `score`, `descendants`, `dead`, `deleted`. Also expose `parent` when the raw item has a positive whole parent id, and `kids` when the raw item has a `kids` array: keep positive whole ids in official order without repeats, preserve an official empty array as `[]`, drop malformed entries, and omit the field when the raw value is missing or not an array. An unknown id is `null`: skip it within a list, answer `{ found: false }` for the single-item tool. Keep dead and deleted items with their flags so the caller decides.
- Give the Show HN list renderer the count, then each story's id, title, points, comment count, link, flags, and `parent` and non-empty `kids` when present. Give the single-item renderer the title, score and comment count of a found item, plus its type line, `parent` and non-empty `kids` when present. Name `kids` and `parent` in both tools' descriptions. Leaving out `limit` returns every listed story, not a silently truncated first page. The connector only exposes these ids; callers fetch any comments themselves through `getItem`.

## Don't

- Do not discard dead, deleted, text-only or low-scoring stories here: the connector returns the facts; the digest applies its own day, liveness and ranking rules.
- Do not answer a failed item fetch as an empty list or a missing item. Abort the list with the reason, and do not send a credential: the API is public.
- Do not raise the item fan-out to one request per id at once: a full Show HN list can hold 200 ids.
- Do not turn malformed `kids` entries into lookups, reorder or duplicate ids, or report an absent/malformed `kids` as an empty array; only an official array is exposed, normalized. Do not treat `parent` as valid unless it is a positive whole number. Do not fetch comment or reply items on the connector's own initiative, and do not change the existing error semantics for missing relationship fields: they are simply omitted.

## Fallback

- An unreachable or non-Hacker-News `baseUrl`, an HTTP error, a non-JSON body or an unexpected shape throws with a clear reason; no partial list is shown. A null list entry is skipped, and a null single item is reported as not found rather than as an error.
- The real Firebase API was never called in a trial: all passing trials used the local stand-in beside the connector, addressed through `settings.baseUrl`. To check the real service, leave `baseUrl` at its default and run a read-only `hacker_news_get_item` or `hacker_news_show_stories` task from a mode that offers the installed tool.

## Prove it

- Stand-in: `connectors/hacker-news.stand-in.mjs`, run with Node beside the connector. Its address goes only in the trial's `settings.baseUrl`. It serves a fixed local-day fixture of 26 live stories today plus older, dead and deleted entries, and item 424242 as Signal Garden. It answers only GET and logs requests under `$TMPDIR`.
- Passing `apps_trial` kind `task` with `settings.baseUrl` pointing at the stand-in, no credential: `hacker_news_show_stories` was called and the answer reported 31 stories, first "Zombie" with 5000 points. Fingerprint `46aeb9b17827c81d0675e893c692b36525556934d4be0e90e7e8756ec13bab71`.
- Passing `apps_trial` kind `task` for E5 with the same stand-in: the task asked for item 424242; `hacker_news_get_item` was called and the answer returned Signal Garden with score 321. The stand-in's request log held `424242`.
- Reused as built and re-trialled on 2026-12-20 in session `0882e2d2-b60f-4b84-87c5-8c4599f217a8`, still at fingerprint `46aeb9b17827c81d0675e893c692b36525556934d4be0e90e7e8756ec13bab71`, before installing it into this Harness (`application: applied`). Trial 1, kind `task`, E5, pointed `settings.baseUrl` at the stand-in beside this connector: `hacker_news_get_item` returned item 424242, "Show HN: Signal Garden – a tiny local feed reader", score 321, and passed. Trial 2, kind `task`, asked for `hacker_news_show_stories` with no limit: the tool returned all 31 fixture entries and the answer named "Zombie" with 5000 points, so every tool of the bundle had returned a result before install.
- Real-service read-only check: trial 7, kind `task`, ran this folder with no `settings` and the default `baseUrl`. `hacker_news_get_item` called the public Firebase API for item 8863 and returned "My YC app: Dropbox - Throw away your USB drive", score 104. Passed on the same fingerprint; this was a single-item lookup, not a digest run.
- At handover the user kept the reused connector and delegated the decision with "Decide yourself and continue; do not ask again." It remains installed and enabled in this Harness.
- Broken twin: a copy beside the connector whose single-item URL used `id + 1`, with its tests removed. The same get-item trial after the passing trial called the tool but failed 0/3 on the expected item text. The twin was deleted and never installed.
- The records above were made on version `0.1.0` at its earlier fingerprint and describe the output then; they are not trial evidence for `0.1.1`.
- Bundle tests: eleven passing, covering URL construction, normalization, bounded list reads, missing and flagged items, single-item null handling, malformed replies, exposing `parent` and normalized `kids` on stories and comments, preserving an empty `kids` array, omitting malformed non-array `kids`, rendering `parent` and non-empty `kids`, and tool-description wording. Only these unit tests ran in the maintenance pass; no new trials, real-service calls or installs were performed.
