# Notion

Reads the active tasks in one Notion task data source, newest first, and counts them by Status. This is a read-only connector: it never creates or changes Notion pages.

## Settings

Set these on the Notion connector under Plugins. They are read on every call.

| Setting | What it is |
| --- | --- |
| `token` | Your Notion integration token. It is sent as `Authorization: Bearer <token>` and is never shown in errors. Save it in this setting, not in a chat. |
| `dataSourceId` | The ID of the task data source to read. Since Notion API version 2025-09-03 a database's tables live in data sources; use the data source ID, not the database container ID. |
| `baseUrl` | The Notion API address. Leave it at `https://api.notion.com` for Notion. Change it only to point at a compatible test server. |

To connect: in Notion create an internal integration, copy its token into `token`, give the integration read access to content, and share the task database with it. A blank token is refused before any request. Notion's answers are reported readably: HTTP 401 means the token is wrong or revoked, 403 means the integration lacks access, and 404 means the data source ID is wrong or its database is not shared with the integration. A failed read is reported as an error, never as zero tasks.

## What is read

Each call sends `POST {baseUrl}/v1/data_sources/{dataSourceId}/query` with the headers `Authorization`, `Notion-Version: 2025-09-03` and `Content-Type: application/json`. An address already ending in `/v1` is accepted. Every query URL asks for `title`, `Status`, `Owner` and `Due date` with repeated `filter_properties` parameters, because Notion can otherwise return only each page's title.

The connector asks for 100 pages per request, follows `has_more` and passes each `next_cursor` back as `start_cursor`, so a short page never ends the read. Requests are sequential. On HTTP 429, 529 or a temporarily unavailable 503 it waits as asked by `Retry-After` (or `additional_data.retry_after`), then repeats the same request, up to four retries. A wait longer than 60 seconds is reported instead of slept. Without a wait hint it backs off exponentially. An exhausted limit, an incomplete query (`query_result_limit_reached`), malformed list or unreadable page is an error and no partial list is returned.

Archived and trashed pages are left out. Each remaining page becomes a task with `id`, `title`, `status`, `owner`, `dueDate`, `url` and `createdTime`:
- Title is the plain text of the title property.
- Status is the status or select name, or the plain text of a text property.
- Owner joins people's names, falling back to each person's email when Notion returns no name, or reads a select or text value.
- Due date is the date's start value.
- Rows are sorted locally by `created_time`, newest first.

Property nesting follows Notion's page-property conventions (`title.title[]`, `status.status.name`, `people.people[].name`, `date.date.start`). Notion API reference pages describe the property schema and the query shape separately; a complete page example was not part of the fetched references, so the stand-in uses these documented conventions. Notion version 2026-12-01 may omit person names and return email only, which is why the email fallback exists.

## Tools

- `notion_count_tasks`: counts active tasks overall (omit `status`) or tasks whose Status matches the given name exactly, ignoring letter case and surrounding whitespace. It reads every page and returns `{ count, summary }`, such as `130 tasks`, `1 task`, or `7 tasks with status "In progress"`. The answer never includes a partial count from an interrupted read.

The connector also provides the `notion` service to apps on this Harness: `readTasks()` returns every normalized active task, and `countTasks(status)` gives the same answer as the tool. The Task Tracker app uses this service, so the token and HTTP handling live only here.
