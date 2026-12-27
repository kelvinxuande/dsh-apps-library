/**
 * Task Tracker: every active Notion task, newest first, narrowed by Status.
 *
 * One operation serves both callers: the screen posts the Status field to the route below, and
 * the model calls task_tracker_run. The operation asks the Notion connector for all active tasks
 * through its service; it never reads the token or makes HTTP calls itself. Filtering and the
 * displayed count happen together on that complete list.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'task-tracker'
export const inject = ['tools']
export const ROUTE = '/task-tracker/run'

/** The buttons the plan gives the screen: the operation is told which one was pressed. */
export const ACTIONS = ['Apply']

/** A list of tasks as the count sentence beside the rows: "1 task", "12 tasks", "0 tasks". */
export function countLabel(count) {
  return `${count} ${count === 1 ? 'task' : 'tasks'}`
}

/**
 * The app's work, with the screen's controls as its input and the Notion service passed in.
 * Returns the count shown above the rows and the rows keyed by their column headings.
 * Throws a readable error when the connector refuses or cannot be reached, so neither caller
 * mistakes a failed read for an empty list.
 */
export async function run(input = {}) {
  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not one of ${ACTIONS.join(', ')}`)
  const source = input.source
  if (!source || typeof source.readTasks !== 'function') {
    throw new Error('The Notion connector is not available. Install and enable Notion, then try again.')
  }
  const tasks = await source.readTasks()
  if (!Array.isArray(tasks)) throw new Error('The Notion connector returned an unreadable task list. No tasks were shown.')

  const wanted = String(input.status ?? '').trim()
  const key = wanted.toLowerCase()
  const shown = key ? tasks.filter(task => String(task?.status ?? '').trim().toLowerCase() === key) : tasks
  const rows = shown.map(task => ({
    Title: String(task?.title ?? ''),
    Status: String(task?.status ?? ''),
    Owner: String(task?.owner ?? ''),
    'Due date': String(task?.dueDate ?? ''),
    Link: String(task?.url ?? ''),
  }))
  return { summary: countLabel(rows.length), rows }
}

/** The answer the agent reads: the count, then one line per task with every shown field and its link. */
export function agentText(result) {
  const lines = [result.summary]
  for (const row of result.rows ?? []) {
    lines.push(`${row.Title} — Status: ${row.Status} — Owner: ${row.Owner} — Due date: ${row['Due date']} — ${row.Link}`)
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
  // The connector's service, only while Notion is installed. The tool disappears with it;
  // this app still loads and can say what is missing.
  ctx.inject(['notion'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'task_tracker_run',
      description: 'List the active Notion tasks shown by Task Tracker, newest first, optionally only those whose Status matches the given status name (exact, ignoring letter case and surrounding whitespace). Returns the count sentence beside the rows (such as "130 tasks" or "7 tasks") and every shown row with Title, Status, Owner, Due date and Notion Link. To answer how many tasks have a status without listing them, use notion_count_tasks.',
      parameters: {
        status: { type: 'string', description: 'Optional status name to narrow the rows by, such as "In progress". Leave it out to list every active task.' },
      },
      output: {
        // `rows` is what the screen draws as a table, each row keyed by the column heading it shows.
        schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
        render: (_args, value) => [{ type: 'text', text: agentText(value) }],
      },
      async execute(args) {
        return run({ ...args, source: scoped.notion })
      },
    })), 'task-tracker.tool')
  })
  // dsh's web server serves the page and this route from one origin. The route needs both the
  // web server and the connector's service, so it is mounted only while both are there.
  ctx.inject(['webServer', 'notion'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: (req, res) => handle(req, res, scoped.notion) }), 'task-tracker.route')
  })
}
