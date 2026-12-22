// Task Tracker: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Title
//   Status
//   Owner
//   Due date
//   Link
//   Open in Notion
//   tasks
//   task
window.__ModuleLoader__.load({
  id: 'task-tracker',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/task-tracker/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'task-tracker' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a button or an empty state, drawn in the text colour: Icon('copy'). The names are
    // client.kit.js's; one it lacks goes in ICONS, as the elements of a 24 by 24 line drawing.
    const ICONS = {};
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    // A card's Copy button: it says so in its own words, since a plugin has no toast.
    function CopyButton({ text, label }) {
      const [copied, setCopied] = React.useState(false);
      const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } };
      return h('button', { type: 'button', className: 'k-button k-quiet k-small', onClick: copy }, Icon(copied ? 'check' : 'copy'), copied ? 'Copied' : label);
    }
    // Rows the host half answered with, as a table keyed by its column headings. The Link
    // column holds each task's Notion page URL and is shown as a link opening that page;
    // the other cells are the plain values the connector read.
    const Rows = rows => h('div', { style: { overflowX: 'auto', minWidth: 0 } },
      h('table', { className: 'k-table', style: { minWidth: '620px' } },
        h('thead', null, h('tr', null, Object.keys(rows[0]).map(column => h('th', { key: column, scope: 'col' }, column)))),
        h('tbody', null, rows.map((row, at) => h('tr', { key: at }, Object.keys(rows[0]).map(column => h('td', { key: column },
          column === 'Link' && row[column]
            ? h('a', { className: 'k-link', href: String(row[column]), target: '_blank', rel: 'noopener noreferrer' }, 'Open in Notion')
            : String(row[column] ?? ''))))))));
    function App() {
      const [values, setValues] = React.useState({ status: '' });
      // What the host half answered: its `summary` in words, and its `rows` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      // Busy from the first render: the automatic read starts as soon as the app opens, so
      // the screen shows a loading state straight away rather than a blank result card.
      const [busy, setBusy] = React.useState(true);
      const started = React.useRef(false);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      async function press(action) {
        setBusy(true);
        setError('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, status: values.status }) });
          const body = await response.json();
          if (response.ok) setResult(body); else setError(body.error ?? 'the app answered ' + response.status);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setBusy(false);
        }
      }
      // Opening the app shows every active task straight away. Apply afterwards narrows the
      // rows to the Status typed in the field, always using a complete fresh read.
      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        press('Apply');
      }, []);
      return Screen(
        h('p', { className: 'k-lead' }, "See every active Notion task newest first, narrow by Status, and count tasks by status."),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); press("Apply"); } },
          h('label', { className: 'k-field' }, "Status",
  h('input', { type: 'text', name: "status", autoComplete: 'off', className: 'k-input', value: values.status, onChange: event => set("status", event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, "Apply"),
            busy ? h('progress', { 'aria-label': 'Working' }) : null)),
        error ? h('p', { className: 'k-error', role: 'alert' }, error) : null,
        !error ? h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            result?.summary ? h(CopyButton, { text: result.summary, label: 'Copy' }) : null),
          h('output', { 'aria-live': 'polite', className: 'k-result' }, result?.summary ?? ''),
          result ? (result.rows?.length
            ? Rows(result.rows)
            : h('div', { className: 'k-empty' }, Icon('search'), h('strong', null, 'No tasks match this status.'))) : null,
          !result && busy ? h('div', { className: 'k-empty' }, h('progress', { 'aria-label': 'Loading tasks' }), 'Loading tasks…') : null) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "See every active Notion task newest first, narrow by Status, and count tasks by status.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"list-todo\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M13 5h8\"/><path d=\"M13 12h8\"/><path d=\"M13 19h8\"/><path d=\"m3 17 2 2 4-4\"/><rect x=\"3\" y=\"4\" width=\"6\" height=\"6\" rx=\"1\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'task-tracker', label: "Task Tracker" }, App));
      },
    };
  },
});
