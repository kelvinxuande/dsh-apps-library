# Task Tracker

Task Tracker shows every active task in a Notion task data source, newest first. It installs its screen as a tile on the Apps page and asks the Notion connector for the tasks; it never reads the Notion token itself.

## Before you open it

In this Harness, enable the Notion connector and fill in its settings under Plugins: `token` (your Notion integration token), `dataSourceId` (the task data source) and, only for a test server, `baseUrl`. The task database must be shared with the integration. If the connector is missing or not configured, Task Tracker loads but its screen reports the connector's error instead of showing an empty list.

## Screen

Opening Task Tracker reads all pages from Notion and shows the count above the table at once. The table has five columns: **Title**, **Status**, **Owner**, **Due date** and **Link**. Each Link cell is an **Open in Notion** link to that task's own Notion page, opened in a new tab. Rows are newest `created_time` first. Archived and trashed pages are not shown.

The controls are:

- **Status**: type a status name to narrow the rows.
- **Apply**: reads the tasks from Notion again and shows only active tasks whose Status matches the typed name exactly, ignoring letter case and surrounding whitespace. A blank Status shows every active task. The count above the table always matches the rows shown, for example `130 tasks`, `7 tasks`, `1 task` or `0 tasks`. When no task matches, the table is replaced by the message "No tasks match this status."

The count is the number of rows currently shown. Filtering is done inside the app on the complete list returned by the connector; no tasks are written or changed, and filters are not saved between visits. A failed Notion read is shown as an error and never as `0 tasks`.

## Tools

- `task_tracker_run`: lists the rows the screen would show. Its optional `status` narrows them the same way as the Status field and returns `{ summary, rows }`, where `summary` is the count sentence such as `7 tasks` and each row has `Title`, `Status`, `Owner`, `Due date` and `Link` (the Notion page URL). It calls the same operation as the screen and uses the same Notion connector service.

To get just the number of active tasks with a status, the Notion connector's `notion_count_tasks` tool answers with a sentence such as `7 tasks with status "In progress"`, using the same complete read.
