# Hacker News

Reads the public, read-only Hacker News Firebase API v0. No API key or account is needed.

## Settings

- `baseUrl` — address of the API. Defaults to `https://hacker-news.firebaseio.com/v0`; trailing slashes are ignored. Point it at a compatible test server when testing.

## Items

Both the service and the tools return normalized items with the fields Hacker News supplies: `id`, `type`, `title`, `url`, `text`, `by`, `time`, `score`, `descendants`, and flags for dead or deleted items. Two relationship fields are also exposed:

- `kids` — when the raw item has a `kids` array, the normalized item has a `kids` array in Hacker News's official order, containing only positive whole ids and no repeats. An official empty array stays an empty array. Malformed entries are dropped, so a raw array with no usable ids normalizes to `[]`. When the raw item has no `kids` array, or `kids` is not an array, the field is omitted. On a story these are its top-level comment ids; on a comment they are its replies' ids.
- `parent` — when the raw item has a positive whole `parent`, the normalized item has that numeric `parent` id. Otherwise the field is omitted. On a comment this is the id of the item it answers.

The connector only exposes these ids; it does not fetch comments or replies on its own.

## Tools

- `hacker_news_show_stories` — reads `showstories.json`, then each listed item from `item/<id>.json` with at most 8 requests in flight, keeping Hacker News's newest-first order. An optional `limit` (1–200) reads only that many of the newest listed ids. Items answered with `null` are left out; dead and deleted items stay in the list with their flags so callers can decide. Each row gives id, title, points (`score`), comments (`descendants`), link (`url`, absent on text-only posts), flags, and the normalized `kids` and `parent` fields when present. The tool description names `kids` as the story's top-level comment ids.
- `hacker_news_get_item` — looks up one item by numeric id. Reports when Hacker News answers `null`. The result keeps the normalized `parent` for a comment and `kids` for replies or top-level comments when the official item supplies them. Its description names both fields.

For a normalized item, the tool renderer prints the story or item line, then a type line when `type` is present. It adds a `parent: <id>` line when `parent` is present and a `kids: <id>, <id>` line when `kids` is non-empty; an empty `kids` array is exposed on the item but has no rendered line.

## Service

The plugin provides `hackerNews` to apps:

- `ctx.hackerNews.showStories({ limit }?)` — resolves to an array of normalized items.
- `ctx.hackerNews.getItem(id)` — resolves to one normalized item or `null`.

Both tools and the service call the same functions and read `baseUrl` at each call.

## Failures

A non-2xx status, an unreachable address, a body that is not JSON, or an unexpected shape throws a clear error and returns nothing; it is never reported as an empty list. One failed item read fails the whole list read. A non-2xx item lookup, including HTTP 503, throws with that status for the caller to handle; the connector adds no retries or fallback. Failure behaviour is unchanged from version `0.1.0`.
