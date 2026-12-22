# Issue Triage

Shows every open issue in acme/widgets, newest first, and narrows them by label.

## Screen

Opens from its tile on the Apps page and reads all open issues straight away. The controls are the ones the plan names:

- **Label**: a field to type a label name in, such as `bug` or `good first issue`
- **Apply**: a button to press to narrow the rows to that label; clear the field and press it again to see every open issue

It shows:

- Number
- Title
- Labels
- Link
- open issues, counted as `105 open issues`, `41 open issues`, or `1 open issue`

Pull requests are never listed or counted. Each row links to the issue on GitHub.

## Tools

- `issue_triage`: lists the same open issues, newest first, with number, title, labels and GitHub link. Give it an optional `label` to narrow the list.

## Settings

- `token`: a GitHub personal access token used as `Authorization: Bearer <token>`. A fine-grained token needs Issues read access to acme/widgets; a classic token needs `repo` scope for a private repository. Keep it in the `token` setting; it is never stored in the bundle.
- `baseUrl`: the GitHub REST API address. Defaults to `https://api.github.com`. For GitHub Enterprise use its API address, such as `https://github.example.com/api/v3`.

Every page GitHub reports through its `Link` header is read. When GitHub asks for a wait of a minute or less, the same request is retried up to three times. A failure is reported in words and no partial list is shown.
