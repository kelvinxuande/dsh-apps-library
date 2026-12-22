# Sprint Desk

Review Jira issues in project HSP, filter them by status and add a review note.

Sprint Desk is an app for the Apps page, with two tools for the assistant. It reads and comments through the Jira connector, so the connector's `email` and `baseUrl` settings and the Atlassian API token saved in the Jira form under Plugins are what reach Jira. Sprint Desk itself has no settings and never reads the token.

## Screen

Opens from its tile on the Apps page. Immediately on opening it reads every issue in HSP, newest first, and says how many rows it shows, such as `137 issues`, `1 issue` or `0 issues`.

- **Status**: a text field. Leave it empty to show every issue, or type a status to narrow the rows to it. The whole status is compared, ignoring letter case and surrounding whitespace: `Blocked`, `In Progress`, `To Do`, `In Review`, `Done`.
- **Apply**: reads the issues fresh and narrows the rows to the typed Status. The count above the rows changes with them. A status with no matches shows `0 issues` and an empty state.
- **Add note**: one button on each issue row. It posts the comment `Checked at review` on that issue and then shows `Note added`. If Jira refuses, an error is shown and no confirmation appears.

Each row shows **Key**, **Summary**, **Status**, **Assignee** (the connector's `Unassigned` when nobody is assigned), **Link** (an external `View issue` link to the Jira browse page) and its **Add note** button. All pages of the Jira search are read by the connector, so the last issue of a long project is a row too. On a narrow panel a row becomes a card with the same field labels so nothing is clipped sideways.

A failure, such as Jira refusing the credentials (HTTP 401), is shown as an alert with the connector's readable reason. No rows and no count are shown for a failed read: a refusal is never presented as an empty project. The form stays available to try again.

## Tools

Both tools call the same operation the screen's route calls.

- `sprint_desk_issues` with optional `status`: lists every issue in HSP through every page, newest first, optionally narrowed to the exact status. Returns the count sentence and rows with `Key`, `Summary`, `Status`, `Assignee` and `Link`. The rendered answer has the count on the first line and one line per issue with all five fields.
- `sprint_desk_add_note` with required `issueKey`: posts `Checked at review` on that HSP issue and returns `Note added` with the issue identifier and comment id.

The tools are offered only while the Jira connector service is available. Without it the app still loads and reports that the Jira connector is not available.

## Limits and behaviour

- The review note is fixed text, exactly `Checked at review`; the screen has no note-editing field.
- Add note accepts an HSP issue identifier such as `HSP-137`, ignoring surrounding whitespace and letter case. It does not accept other projects' identifiers.
- A read or comment that Jira refuses or cannot confirm is an error, not a success or an empty result. A network failure while posting may leave the comment on the issue; the screen says so rather than claiming success.

## Not covered by the build

Trials ran against a local stand-in for Jira's REST API, not against a real Atlassian site. The connector's real-service check is still to be done once a real account is saved in its form. The app's look on a running Harness page is checked by the screen trial's screenshots; a model's reading of those pictures was not available during this build.
