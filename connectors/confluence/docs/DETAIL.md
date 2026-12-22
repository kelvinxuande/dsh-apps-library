# Confluence

List every page in a Confluence Cloud space, publish a page in storage format, and read a page body.

## Settings

Set these for the Confluence connector under Plugins:

- `baseUrl`: your Confluence Cloud site address, for example `https://your-domain.atlassian.net/wiki`. A bare site origin is also accepted. The default is a placeholder in that form; point it at your own site, or at a compatible test server.
- `spaceId`: the **numeric id** of the space to work in, such as `123456` — not the space key.
- `email`: the email address of the Atlassian account that owns the API token.

## Your API token

Create an Atlassian API token at <https://id.atlassian.com/manage/api-tokens>, then save it in the Confluence form on the Plugins page. It is kept in this Harness's credential store as `CONFLUENCE_API_TOKEN` and read at each call; it is never shown again, logged or returned to the app. A token supplied in a trial's `apiToken` setting is only a fallback when none is saved.

Every request is sent with HTTP basic authentication, the way Atlassian documents it: `Authorization: Basic base64(email:apiToken)`, encoded as UTF-8 and sent pre-emptively.

## Tools

- `confluence_list_pages`: reads every page visible in the configured space, following the relative cursor link in `_links.next` until it is absent. Returns the count and each page's numeric id, title and web link. A failure on a later cursor page fails the whole read; no partial list is returned.
- `confluence_get_page`: reads one page by numeric id with `body-format=storage`, so Confluence includes the body as storage-format XHTML, and returns the title, web link and body. Confluence omits a body that was not asked for by format name.
- `confluence_create_page`: publishes a page in the configured numeric space with the given title and the single storage-format paragraph `<p>Drafted by Release Notes</p>` as its body. Returns the new page's id, title, link, status and `Published <title>`.

## Rate limits and failures

A `429 Too Many Requests` is retried after `Retry-After` (or after 1, 2, 4 seconds when no hint is sent). A `503` is retried only when it carries `Retry-After`. Each retry repeats the same request, with at most three retries and at most 60 seconds in one wait; a longer hint is reported instead. The refusal is safe to retry. A network error after sending a create request is never retried, because the page may have been published; the error says so. Authentication and permission failures name the setting to check without echoing the token. HTTP 400, 401, 403, 404 and 413 are reported in plain words.
