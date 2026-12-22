# Release Notes

Every page in your Confluence space, with a link to open it — and a quick way to publish a new release page.

Open **Release Notes** from its tile on the Apps page. The app uses the **Confluence** connector: set that connector's `baseUrl`, `spaceId` and `email` under Plugins, and save your Atlassian API token in its form. Release Notes never asks for or stores the token itself.

## Screen

- **Title**: type the title of a page to publish, for example `Roadmap 2027`.
- **Publish**: creates the page in your configured Confluence space with the body `<p>Drafted by Release Notes</p>` (Confluence storage format, one paragraph) and then refreshes the list.

When the screen opens it reads every visible page in the space, following all of Confluence's cursor pages. A count appears above the rows: `12 pages`, or `1 page` when there is exactly one. Each row is the page's title and opens that page on your Confluence site in a new tab. A space with no pages shows `0 pages`.

After publishing, the screen reads `Published` followed by the title, for example `Published Roadmap 2027`, and the list and count refresh to include the new page. If the page was published but the list could not be read back, the screen still says `Published …` and adds a note that the list could not be refreshed.

If Confluence refuses the credentials, the screen shows the connector's explanation and names the settings to check (`email` and the API token, `apiToken`); it shows no count or rows and publishes nothing. A blank title is refused before any request is made.

## Tool

`release_notes_run` is the same operation for the assistant:

- `{ "action": "list" }` — returns `summary` and `countLabel` (`12 pages` / `1 page`), the numeric `count`, and `rows` of `{ id, title, link }`.
- `{ "action": "Publish", "title": "Roadmap 2027" }` — publishes through the connector and returns `summary: "Published Roadmap 2027"` with the refreshed list. Omitting the action and giving a title also publishes; an empty input lists.
