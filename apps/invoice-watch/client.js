// Invoice Watch: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Number
//   Contact
//   Status
//   invoices
//   invoice
//   Loading invoices…
//   No invoices match this status.
window.__ModuleLoader__.load({
  id: 'invoice-watch',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/invoice-watch/run';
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
      return h('div', { className: 'apps-kit', 'data-app': 'invoice-watch' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page' }, children));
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
    const Rows = rows => h('table', { className: 'k-table' },
      h('thead', null, h('tr', null, Object.keys(rows[0]).map(column => h('th', { key: column, className: typeof rows[0][column] === 'number' ? 'k-num' : null }, column)))),
      h('tbody', null, rows.map((row, at) => h('tr', { key: at }, Object.keys(rows[0]).map(column => h('td', { key: column, className: typeof row[column] === 'number' ? 'k-num' : null }, String(row[column] ?? '')))))));
    function App() {
      const [values, setValues] = React.useState({ status: '' });
      // What the host half answered: its `summary` in words, and its `rows` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const inFlight = React.useRef(false);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      async function press(action, status) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, status }) });
          let body;
          try { body = await response.json(); } catch { throw new Error('The app could not read the answer from the server (HTTP ' + response.status + ').'); }
          if (response.ok) setResult(body); else setError(body?.error ?? 'the app answered ' + response.status);
        } catch (problem) {
          setError(problem?.message ?? String(problem));
        } finally {
          inFlight.current = false;
          setBusy(false);
        }
      }
      // Load the whole list as soon as the app opens, without waiting for Apply.
      React.useEffect(() => { press("Apply", values.status); }, []);
      return Screen(
        h('p', { className: 'k-lead' }, "See every invoice in your Xero organisation with its number, contact and status, and narrow the rows by status."),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); press("Apply", values.status); } },
          h('label', { className: 'k-field' }, "Status",
  h('input', { type: 'text', name: "status", autoComplete: 'off', className: 'k-input', value: values.status, onChange: event => set("status", event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, "Apply"),
            busy ? h('progress', { 'aria-label': 'Working' }) : null)),
        error ? h('p', { className: 'k-error', role: 'status' }, error) : null,
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            !busy && !error && result?.summary ? h(CopyButton, { text: result.summary, label: 'Copy' }) : null),
          busy ? h('div', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Loading invoices' }), 'Loading invoices…') : null,
          !busy && result ? h('output', { 'aria-live': 'polite', className: 'k-result' }, result.summary ?? '') : null,
          !busy && result?.rows?.length ? Rows(result.rows) : null,
          !busy && result && !result.rows?.length && result.notice ? h('p', { className: 'k-status', role: 'status' }, Icon('info'), result.notice) : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "See every invoice in your Xero organisation with its number, contact and status, and narrow the rows by status.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"receipt-text\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M13 16H8\"/><path d=\"M14 8H8\"/><path d=\"M16 12H8\"/><path d=\"M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'invoice-watch', label: "Invoice Watch" }, App));
      },
    };
  },
});
