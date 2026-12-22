# Jira

Reads Jira Cloud issues through enhanced search and adds review comments as Atlassian Document Format (ADF) documents, using REST API v3.

## Setup

1. Create an Atlassian API token for your account.
2. Open Plugins, choose **Jira**, paste the token into the **API token** field on its page, and press **Save token**. It is kept in this Harness's credential store under `JIRA_API_TOKEN` and never shown again.
3. Set the connector's `email` setting to the address of the Atlassian account that owns the token.
4. Set `baseUrl` to your Jira Cloud site address, such as `https://example.atlassian.net`. The default is a placeholder and will not reach a real site. Trailing slashes are ignored; a path prefix is kept.

Every request sends HTTP basic authentication: `Authorization: Basic` followed by the base64 encoding of `email:apiToken`. A missing email or token is reported before any request is made. A 401 is reported as refused credentials with a reminder to check `email` and the saved API token; the token is never included in an error.

Each call resolves the credential afresh. A token saved or replaced in the form on the Jira page wins, so changing it there takes effect at once. The connector's secret `apiToken` setting is a trial fallback used only while no token is saved; leave it empty in ordinary use.

The connector `jira` service exposes `readIssues({ jql })` and `addComment(issueKey, text)`. The native tools below call the same functions.

## Tools

- `jira_search_issues` (`jql` optional): sends `POST /rest/api/3/search/jql` with an explicit `fields` list (`summary`, `status`, `assignee`, `created`), `maxResults: 100`, and the JQL (default `project = HSP ORDER BY created DESC`). It follows the opaque `nextPageToken` until it is absent, never treating a short page as the last one. A repeated or malformed token stops the read with an error. Results are returned as a complete list, newest creation date first. Each issue has `key`, `summary`, `status`, `assignee` (`Unassigned` when null), `created` and a `link` to its browse page. The old `/rest/api/3/search` endpoint is not used.
- `jira_add_comment` (`issueKey`, `text`): sends `POST /rest/api/3/issue/{issueIdOrKey}/comment` with the comment as an ADF document (`version: 1`, `type: "doc"`, one `paragraph` of `text` nodes), never as a plain string. Returns the created comment's `id`, `issueKey`, `text` and a short confirmation `message`.

## Rate limits and failures

Requests are sent one at a time. A 429 or a 503 naming a wait is retried on the same request after `Retry-After` (seconds or an HTTP date), at most 3 times per request; the page token or comment body is not changed. A 429 without a wait backs off 1, 2, then 4 seconds. A wait longer than 60 seconds, or retries that are used up, stops with a readable error instead of waiting further. A 503 with no wait hint is not retried.

Any page that fails or is malformed fails the whole read, and no partial list is returned. An ambiguous network failure while posting a comment is not retried automatically, because Jira may already have recorded it.
