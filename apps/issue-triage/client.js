// Issue Triage: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Number
//   Title
//   Labels
//   Link
//   open issues
window.__ModuleLoader__.load({
  id: 'issue-triage',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/issue-triage/run';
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
      return h('div', { className: 'apps-kit', 'data-app': 'issue-triage' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page k-wide' }, children));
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
    // Rows the host half answered with, as a table. Its headings are the keys of the first row, so
    // the operation names its own columns: `rows: [{ Company: 'Acme', Role: 'Frontend' }]`. A
    // number is read in a column of its own (k-num). An operation that answers nothing to list
    // leaves `rows` out, and the screen shows only what it said.
    // The host half names the columns Number, Title, Labels and Link. A Link is drawn as a real
    // anchor to the issue on GitHub; every other value is text as it came.
    function Rows(rows) {
      const columns = Object.keys(rows[0]);
      const cell = (row, column) => {
        const value = row[column];
        if (column === 'Link' && typeof value === 'string' && /^https?:\/\//i.test(value)) {
          return h('a', { className: 'k-link', href: value, target: '_blank', rel: 'noopener noreferrer' }, 'View on GitHub');
        }
        return String(value ?? '');
      };
      return h('table', { className: 'k-table' },
        h('thead', null, h('tr', null, columns.map(column => h('th', { key: column, className: typeof rows[0][column] === 'number' ? 'k-num' : null }, column)))),
        h('tbody', null, rows.map((row, at) => h('tr', { key: row.Number ?? at }, columns.map(column => h('td', { key: column, className: typeof row[column] === 'number' ? 'k-num' : null }, cell(row, column)))))));
    }
    function App() {
      const [values, setValues] = React.useState({ label: '' });
      // What the host half answered: its `summary` in words, and its `rows` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      async function press(action) {
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, label: values.label }) });
          const body = await response.json();
          if (response.ok) setResult(body); else setError(body.error ?? 'the app answered ' + response.status);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setBusy(false);
        }
      }
      // Opening the app shows every open issue straight away; Apply asks again with the label typed.
      React.useEffect(() => { void press("Apply"); }, []);
      return Screen(
        h('p', { className: 'k-lead' }, "Shows every open issue in acme/widgets, newest first, and narrows them by label."),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); press("Apply"); } },
          h('label', { className: 'k-field' }, "Label",
  h('input', { type: 'text', name: "label", autoComplete: 'off', className: 'k-input', value: values.label, onChange: event => set("label", event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, "Apply"),
            busy ? h('progress', { 'aria-label': 'Working' }) : null)),
        error ? h('p', { className: 'k-error', role: 'status' }, error) : null,
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            result?.summary ? h(CopyButton, { text: result.summary, label: 'Copy' }) : null),
          h('output', { 'aria-live': 'polite', className: 'k-result' }, result?.summary ?? ''),
          result?.rows?.length ? Rows(result.rows) : null,
          result && !result.rows?.length ? h('div', { className: 'k-empty' }, Icon('search'), h('strong', null, 'No matching open issues'), 'Try another label, or clear the field to see every open issue.') : null,
          !result && busy ? h('p', { className: 'k-status' }, Icon('refresh-cw'), 'Loading open issues from GitHub…') : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Shows every open issue in acme/widgets, newest first, and narrows them by label.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"clipboard-list\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"8\" height=\"4\" x=\"8\" y=\"2\" rx=\"1\" ry=\"1\"/><path d=\"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2\"/><path d=\"M12 11h4\"/><path d=\"M12 16h4\"/><path d=\"M8 11h.01\"/><path d=\"M8 16h.01\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'issue-triage', label: "Issue Triage" }, App));
      },
    };
  },
});
