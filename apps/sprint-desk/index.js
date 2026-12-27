/**
 * Sprint Desk: Jira issues in project HSP, newest first, narrowed by Status, with a review note.
 *
 * One operation serves both callers: the screen posts its controls to the route below, and the
 * model calls the Sprint Desk tools. The operation asks the Jira connector for every page of
 * issues through its service; it never reads a credential or makes HTTP calls itself. Filtering
 * and the displayed count happen together on that complete list. A failed read throws, so
 * neither caller can mistake a refusal for an empty project.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'sprint-desk'
export const inject = ['tools']
export const ROUTE = '/sprint-desk/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Apply', 'Add note']

/** The comment every Add note button posts, word for word. */
export const REVIEW_NOTE = 'Checked at review'

/** A list of issues as the count sentence above the rows: "1 issue", "137 issues", "0 issues". */
export function countLabel(count) {
  return `${count} ${count === 1 ? 'issue' : 'issues'}`
}

/** A typed Status is compared whole, ignoring letter case and surrounding whitespace. */
export function normalizeStatus(value) {
  return String(value ?? '').trim().toLowerCase()
}

/** The issue identifier in the form Jira writes it, or a readable refusal. */
export function normalizeIssueKey(value) {
  const raw = String(value ?? '').trim()
  if (!raw) throw new Error('Add note needs an issue identifier, such as HSP-137.')
  const key = raw.toUpperCase()
  if (!/^HSP-[1-9]\d*$/.test(key)) throw new Error(`"${raw}" is not an HSP issue identifier such as HSP-137. No note was added.`)
  return key
}

function connectorOf(source) {
  if (!source || typeof source.readIssues !== 'function' || typeof source.addComment !== 'function') {
    throw new Error('The Jira connector is not available. Install and enable Jira, then try again.')
  }
  return source
}

/**
 * The app's work, with the screen's controls as its input and the Jira service passed in.
 * Apply returns the count shown above the rows and the rows keyed by their column headings.
 * Add note posts the fixed review comment on one issue and confirms it.
 * Throws a readable error when Jira refuses or cannot be reached.
 */
export async function run(input = {}) {
  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const source = connectorOf(input.source)

  if (action === 'Add note') {
    const issueKey = normalizeIssueKey(input.issueKey)
    const comment = await source.addComment(issueKey, REVIEW_NOTE)
    if (!comment || typeof comment !== 'object') {
      throw new Error(`Jira did not confirm the note on ${issueKey}. It may not have been added; check the issue before trying again.`)
    }
    return { message: 'Note added', issueKey, commentId: String(comment.id ?? '') }
  }

  const result = await source.readIssues({})
  if (!result || typeof result !== 'object' || !Array.isArray(result.issues)) {
    throw new Error('The Jira connector returned an unreadable issue list. No issues were shown.')
  }
  const wanted = normalizeStatus(input.status)
  const shown = wanted
    ? result.issues.filter(issue => normalizeStatus(issue?.status) === wanted)
    : result.issues
  const rows = shown.map(issue => {
    if (!issue || typeof issue !== 'object') throw new Error('The Jira connector returned an unreadable issue list. No issues were shown.')
    const assignee = typeof issue.assignee === 'string' && issue.assignee.trim() ? issue.assignee : 'Unassigned'
    return {
      Key: String(issue.key ?? ''),
      Summary: String(issue.summary ?? ''),
      Status: String(issue.status ?? ''),
      Assignee: assignee,
      Link: String(issue.link ?? ''),
    }
  })
  return { summary: countLabel(rows.length), count: rows.length, rows }
}

/** The answer the agent reads: the count, then one line per issue with every shown field and its link. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`- ${row.Key}: ${row.Summary} — ${row.Status} — ${row.Assignee} — ${row.Link}`)
  }
  return lines.join('\n')
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res, source) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    // dsh-apps request reader v2
    const parts = []
    let received = 0
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk)
      received += bytes.length
      if (received > 2_000_000) return reply(413, { error: 'the request is too large' })
      parts.push(bytes)
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))
    const sent = JSON.parse(body || '{}')
    reply(200, await run({ ...sent, source }))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx) {
  // The connector's service, only while Jira is installed. Both tools disappear with it;
  // this app still loads and its screen can say what is missing.
  ctx.inject(['jira'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'sprint_desk_issues',
      description: 'List the Jira issues in project HSP shown by Sprint Desk, newest first, reading every page. Optionally narrow the rows to one exact Status such as "Blocked", "In Progress", "To Do", "In Review" or "Done", ignoring letter case and surrounding whitespace. Returns the count sentence above the rows and each issue with its identifier, summary, status, assignee (or "Unassigned") and browse link.',
      parameters: {
        status: { type: 'string', description: 'Optional status name to narrow the rows by, such as "Blocked" or "In Progress". Leave it out to list every issue in HSP.' },
      },
      output: {
        // dsh requires every object schema to say additionalProperties explicitly.
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            summary: { type: 'string' },
            count: { type: 'integer' },
            rows: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: { Key: { type: 'string' }, Summary: { type: 'string' }, Status: { type: 'string' }, Assignee: { type: 'string' }, Link: { type: 'string' } },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: agentText(value) }],
      },
      async execute(args) {
        return run({ action: 'Apply', status: args?.status, source: scoped.jira })
      },
    })), 'sprint-desk.issues')
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'sprint_desk_add_note',
      description: 'Add the review note "Checked at review" to one Jira issue in project HSP, as the Sprint Desk Add note button does. Returns confirmation that the note was added, with the issue identifier.',
      parameters: {
        issueKey: { type: 'string', required: true, description: 'The issue identifier shown in the Key column, for example HSP-137.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { message: { type: 'string' }, issueKey: { type: 'string' }, commentId: { type: 'string' } },
        },
        render: (_args, value) => [{ type: 'text', text: `${value.message} to ${value.issueKey}.` }],
      },
      async execute(args) {
        return run({ action: 'Add note', issueKey: args?.issueKey, source: scoped.jira })
      },
    })), 'sprint-desk.note')
  })
  // dsh's web server serves the page and this route from one origin. The route needs both the
  // web server and the connector's service, so it is mounted only while both are there.
  ctx.inject(['webServer', 'jira'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, scoped.jira) }), 'sprint-desk.route')
  })
}
