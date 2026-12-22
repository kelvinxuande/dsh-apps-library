# Hacker News

Reads the public, read-only Hacker News Firebase API v0. No API key or account is needed.

## Settings

- `baseUrl` — address of the API. Defaults to `https://hacker-news.firebaseio.com/v0`; trailing slashes are ignored. Point it at a compatible test server when testing.

## Tools

- `hacker_news_show_stories` — reads `showstories.json`, then each listed item from `item/<id>.json` with at most 8 requests in flight, keeping Hacker News's newest-first order. An optional `limit` (1–200) reads only that many of the newest listed ids. Items answered with `null` are left out; dead and deleted items stay in the list with their flags so callers can decide. Each row gives id, title, points (`score`), comments (`descendants`), link (`url`, absent on text-only posts), and flags.
- `hacker_news_get_item` — looks up one item by numeric id. Reports when Hacker News answers `null`.

## Service

The plugin provides `hackerNews` to apps:

- `ctx.hackerNews.showStories({ limit }?)` — resolves to an array of normalized items.
- `ctx.hackerNews.getItem(id)` — resolves to one normalized item or `null`.

Both tools and the service call the same functions and read `baseUrl` at each call.

## Failures

A non-2xx status, an unreachable address, a body that is not JSON, or an unexpected shape throws a clear error and returns nothing; it is never reported as an empty list. One failed item read fails the whole list read.
