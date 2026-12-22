---
title: Confluence Cloud pages and publishing
use_when: an app or agent should list every visible page in a Confluence Cloud space with a link, publish a page titled from input with the fixed paragraph Drafted by Release Notes, or read one page's storage XHTML body
status: proven
evidence:
  - session: 01ac35a8-d75a-49f3-b320-350ce3c4d5ae
    trial: 2
    fingerprint: ea6f0b59565dfbcf78f4a9656986382074b198cb6ed7c3dca19fa8861c046790
    twin:
      trial: 21
      fingerprint: 7813209d1424038ec88151ef923f46f1fa5f280b9030381c8c2eeef64bd8403a
      broke: the single-page read omits the body-format=storage query, so Confluence returns metadata without the storage body
      failed_on: 'expected text in the answer: NO; confluence_get_page returned page 10101 without its storage-format body'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-21
---

Proven against the local stand-in only: no real Confluence Cloud call was made. The connector is installed as `confluence` 0.1.0, after passing stand-in trials, its `app` form trials, and the broken-twin trial recorded above. Release Notes uses its `confluence` service.

Reused unchanged and re-installed in this Harness on 2026-12-21 (session `session-6c1ecab9-f7f9-4c5e-a3c1-ab2868d3b0b7`) after fresh trials against the local stand-in on the same fingerprint, `ea6f0b59565dfbcf78f4a9656986382074b198cb6ed7c3dca19fa8861c046790`. No bundle file changed and `plugin_manager` reported `application: applied`. The earlier session's run records named above are not on this machine; this reuse is backed by the new run records listed under *Prove it*, not by that earlier record. No real Confluence Cloud call was made in this session.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** Confluence Cloud REST API v2: list all pages in one space across cursor pages (GET /wiki/api/v2/spaces/{id}/pages), create a published page in that numeric space (POST /wiki/api/v2/pages with a storage-format XHTML body), and read one page's body by requesting body-format=storage (GET /wiki/api/v2/pages/{id}).
- **Auth:** HTTP Basic on every request: Authorization: Basic base64(UTF-8 of email:apiToken), sent pre-emptively because Confluence Cloud may not send a challenge. The account email is the connector's email setting; the API token is created at https://id.atlassian.com/manage/api-tokens, saved by the user in the connector's own form on its page under Plugins, kept in DSH's credential store and read at each call. A trial apiToken setting is only a fallback when none is saved. baseUrl and numeric spaceId are connector settings.
- **Limits:** Cursor pagination: each list reply has results and a relative next URL in _links.next / the Link header; default limit 25, maximum 250, so the connector follows next until absent. Only pages visible to the account in the requested space are returned. 429 Too Many Requests (and some 503s) carry Retry-After; wait and retry the identical request within a bounded budget. Read failures or malformed pages fail the whole read, never a partial list. Create returns HTTP 200 with the created page; a 429 refusal may be retried, an ambiguous network failure on POST is not. Responses can be 400, 401, 403, 404 and 413.
- **Webhook:** None found: the Confluence Cloud REST API v2 reference lists these pages and create operations as request/response calls and names no callback for them; this build assumes no webhook is needed because every operation is a request the connector makes to Confluence.
- **Stand-in:** A local Confluence-compatible HTTP server addressed only through the connector's baseUrl setting in trials, accepting the documented /wiki/api/v2 paths: Basic auth must equal the test email and token; GET /spaces/{spaceId}/pages returns results with _links and a relative cursor next URL until all pages are read; POST /pages requires numeric spaceId, title and body {representation:'storage', value:'<p>Drafted by Release Notes</p>'}, stores the page and returns it with _links.webui and _links.base; GET /pages/{id}?body-format=storage returns body.storage only when that query names storage. It logs every request and answers 401 for wrong credentials and 429 with Retry-After where tested.
- **Sources:**
  - https://developer.atlassian.com/cloud/confluence/openapi-v2.json (service, limits, stand_in)
  - https://developer.atlassian.com/cloud/confluence/basic-auth-for-rest-apis/ (auth)
  - https://developer.atlassian.com/cloud/confluence/rate-limiting/ (limits)
<!-- /brief -->

## Do

- Keep the four settings exactly `apiToken`, `email`, `baseUrl`, `spaceId`. `apiToken` is the only secret: under Plugins the connector's own form saves, replaces or removes it in the Harness credential store as `CONFLUENCE_API_TOKEN`, and each call reads the saved token first. The secret `apiToken` setting is only a trial fallback. `email`, the site address and the numeric space id are ordinary settings with no form in dsh.
- Keep the default `baseUrl` as `https://your-domain.atlassian.net/wiki` until the user sets their site. Normalize a site ending in `/wiki` to `/api/v2`, accept an address already ending `/api/v2`, and add `/wiki/api/v2` to a bare origin. Reject a non-http(s) address, embedded username/password, query or fragment.
- Send `Authorization: Basic` built from UTF-8 `email:apiToken` pre-emptively on every request, including the first. Refuse a missing email or token before any request with a readable message naming the setting, never a value.
- Require the numeric `spaceId`, not the space key. List with `GET {apiBase}/spaces/{spaceId}/pages?limit=250`; follow `_links.next` until absent, accepting relative or same-origin URLs only. Return the whole read as `{count, pages:[{id,title,link}]}` or fail the whole read on a bad page, repeated cursor, wrong-origin next link or malformed result. Never return a partial list.
- Build each page link from the response's `_links.base` and `_links.webui`, with the site's `/wiki` prefix for relative web links. Return `id` as a string.
- Read one page with `GET {apiBase}/pages/{id}?body-format=storage` and return `{id,title,link,format:'storage',body}` with `body` verbatim. Confluence omits the body unless that query names storage; a missing storage body is an error, not empty text or metadata-only success.
- Publish with `POST {apiBase}/pages`, JSON `{spaceId, status:'current', title, body:{representation:'storage', value:'<p>Drafted by Release Notes</p>'}}`. Trim the non-empty title, use the fixed paragraph exactly, accept the returned page object and return `{id,title,link,status,message:'Published '+title}`.
- Retry only a rate refusal: HTTP 429 or a 503 that carries a wait hint, at most three retries, per call, waiting the hint (seconds or HTTP date), or 1, 2 then 4 seconds for a 429 without one. A hint longer than 60 seconds is reported instead of waited out. Never retry an ambiguous network failure on the create POST; say the page may or may not have been published.
- Expose the `confluence` service with `listPages()`, `getPage(pageId)` and `createPage(title)` over the same functions as the native tools. `confluence_list_pages` takes no arguments and renders the count then each title and link; `confluence_get_page` requires `pageId` and renders the storage XHTML verbatim; `confluence_create_page` requires `title` and renders the Published line and link. All output schemas are closed.

## Don't

- Do not treat missing response bodies as acceptable metadata-only answers for `confluence_get_page`; the broken twin that dropped `body-format=storage` returned no body and failed its trial. Do not use `body.storage` without confirming the requested representation.
- Do not drop a failed later cursor page, fall back to a first page, silently skip a malformed page, follow a cross-origin `_links.next`, or loop on a repeated cursor. A read either gives the count and every row or an error with no rows.
- Do not send the space key where numeric `spaceId` is required, do not turn a publish into an update or retry with another title, and do not retry a POST on a network failure without an answer from the service.
- Do not echo the token, its Basic encoding, or raw authenticated request details in errors. The 401 explanation names the `email` setting and the saved `apiToken` form, not their values.
- Do not put release-notes app logic, the title policy or a token into this connector. The connector takes the caller's title; Release Notes owns its screen and wording.

## Fallback

- HTTP 401 is reported as `Confluence refused the credentials (HTTP 401) while <action>.` followed by the instruction to check the email and API token settings for the Confluence connector under Plugins: the account address in `email` and the API token `apiToken` saved in the form on its page. The screen shows this verbatim; the app never invents rows or a Published line from it.
- Missing token or email, invalid `baseUrl`, a non-numeric or missing space id, HTTP 400/403/404/413/5xx, exhausted rate retries, and unreachable hosts each produce a readable error naming what to fix. Failed list reads have no partial rows. A failed publish never claims Published.
- Real Confluence was not checked. To use it, set `baseUrl` to the user's Atlassian site and `email` to the account address in the connector settings, set numeric `spaceId`, then save an API token created at https://id.atlassian.com/manage/api-tokens in the Confluence form under Plugins. A saved token wins over any trial fallback.

## Prove it

- Stand-in: `connectors/confluence.stand-in.mjs`, beside the connector and never inside a bundle. Dependency-free Node HTTP on `127.0.0.1`, configured by `STANDIN_PORT`, `STANDIN_EMAIL`, `STANDIN_TOKEN` and `STANDIN_LOG`, with test-only defaults. It serves relative-cursor lists of twelve seeded pages over chunks of five in numeric space `4242`, one page in `4343`, human page links, storage-only body reads, strict creates for that space and fixed paragraph, and Basic 401 for any other credential. Every request is appended to the temporary log as JSON, without credentials. For the plugin-manager evaluator only, `STANDIN_EVALUATOR=1` assigns `twelve`, `one` or `refuse` fixtures to fresh app openings (`STANDIN_EVALUATOR_SCHEDULE`); this mode is in the stand-in only and the real service is never scheduled.
- Contract tests: `npm test` in the connector folder, 23 passing. They cover defaults, URL normalization, Basic encoding, pagination across cursors, malformed pages and links, all-or-nothing failures, storage-body request and missing body, exact create payload and response, 429/503 waits and bounds, ambiguous POST handling, readable refusals, credential precedence and form save/replace/remove, service methods and all three tool registrations/renders.
- Passing kind `task`, trial 2 on the final fingerprint, example E4: with trial `settings` pointing at the stand-in, the task asked for existing page `10101` and its storage-format body; `confluence_get_page` was called and the answer contained marker `alpha-omega-7391` from the raw storage XHTML. Other passing trials read all twelve pages with the last cursor-page title `Archive of older releases` (trial 3), published `Connector smoke test 2027` through `confluence_create_page` and saw the Published line (trial 4), and exercised the connector's own form before a read (trial 6) and a list/publish/list task through the form-saved token (trial 7).
- Broken twin: a copy beside the connector with the `body-format=storage` query removed from the single-page URL and its test script made empty. Same kind `task`, task, expectation and settings ran after the passing trial: trial 21, twin fingerprint `7813209d1424038ec88151ef923f46f1fa5f280b9030381c8c2eeef64bd8403a`. It loaded and called `confluence_get_page`; the stand-in returned metadata only and both calls failed with `Confluence returned page 10101 without its storage-format body`, so expected text was absent.
- The app's final evaluator run trial 20 exercised the connector's real read path and publish path through the local stand-in under the scheduled fixtures; its three host-made broken copies are evaluator probes, not this entry's twin. The connector's tests and trials never reached Atlassian Cloud.
- Reuse verification, 2026-12-21, session `session-6c1ecab9-f7f9-4c5e-a3c1-ab2868d3b0b7`, all on the unchanged fingerprint above and against the local stand-in only. `npm test` passed all 23 tests. Because the bundle ships a credential form, `plugin_manager` required passing kind `app` trials on this machine for each native tool; each trial below loaded the bundle, drove the Plugins page to save a test token in the form and expected `An API token is saved`, then ran its task with the trial-only `apiToken` setting because the browser form store and task session store are separate. Trial 9, example E5: `expect_tool: confluence_get_page`, `expect_text: alpha-omega-7391`, task read page 10101; passed 3/3 and returned the storage XHTML body with the marker. Trial 10, example E1: `expect_tool: confluence_list_pages`, `expect_text: Archive of older releases`; passed 3/3, followed every cursor and reported all 13 pages then visible (the 12 seeds plus `Roadmap 2027` published earlier by the app's E2 screen trial). Trial 11: `expect_tool: confluence_create_page`, `expect_text: Published Install check 2027`; the task published `Install check 2027` with `confluence_create_page`, then called `confluence_list_pages` to read it back, passed 3/3, and the read-back reported 14 pages including the new page. These are additional passing records only; no new broken twin was made or claimed, and the real service was not reached.
