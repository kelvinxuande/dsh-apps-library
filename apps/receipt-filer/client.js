// Receipt Filer: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// The plan gives this screen no controls: opening it is the whole action. It asks for the list on
// mount and shows the loading, result, empty or error state the host half answered with.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Receipt Filer
//   Unread Gmail messages with attachments, newest first.
//   Sender
//   Subject
//   Arrived
//   receipts
//   receipt
//   Loading receipts…
//   No unread receipts with attachments.
window.__ModuleLoader__.load({
  id: 'receipt-filer',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/receipt-filer/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // Two rules the shared kit lacks: a larger page name, and a horizontal scroll container so a
    // long sender address or subject never pushes the other columns out of reach.
    const EXTRA_CSS = '\n.apps-kit[data-app="receipt-filer"] .k-title--app { margin-bottom: 4px; font-size: 1.6em; font-weight: 600; line-height: 1.3; }\n.apps-kit[data-app="receipt-filer"] .k-table-scroll { min-width: 0; overflow-x: auto; }\n.apps-kit[data-app="receipt-filer"] .k-empty strong { max-width: 100%; overflow-wrap: anywhere; }';
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'receipt-filer' }, k ? h('style', null, k.css + EXTRA_CSS) : null, h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a state, drawn in the text colour: Icon('refresh-cw'). The names are
    // client.kit.js's; the one it lacks goes in ICONS, as the elements of a 24 by 24 line drawing.
    const ICONS = {
      inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    };
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    // The host half names the columns Sender, Subject and Arrived. Every value is plain text as it
    // came, so a subject is never treated as markup.
    function Rows(rows) {
      const columns = Object.keys(rows[0]);
      return h('div', { className: 'k-table-scroll' },
        h('table', { className: 'k-table' },
          h('thead', null, h('tr', null, columns.map(column => h('th', { key: column, scope: 'col' }, column)))),
          h('tbody', null, rows.map((row, at) => h('tr', { key: `${row.Arrived ?? ''}-${at}` }, columns.map(column => h('td', { key: column }, String(row[column] ?? ''))))))));
    }
    function App() {
      // What the host half answered: its `summary` in words, and its `rows` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const latest = React.useRef(0);
      // Only the newest request may put something on the page. Each read clears the old rows, and
      // a failure shows its reason alone, never a stale or partial list.
      async function load() {
        const ticket = ++latest.current;
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
          let body = null;
          try { body = await response.json(); } catch { body = null; }
          if (ticket !== latest.current) return;
          if (response.ok && body && typeof body.summary === 'string' && Array.isArray(body.rows)) {
            setResult(body);
          } else if (!response.ok) {
            setError(body?.error ?? `The app answered with HTTP ${response.status}. Nothing was listed; try again.`);
          } else {
            setError('The app sent a reply that could not be read. Nothing was listed; try again.');
          }
        } catch (problem) {
          if (ticket === latest.current) setError(problem?.message ?? String(problem));
        } finally {
          if (ticket === latest.current) setBusy(false);
        }
      }
      // Opening the app lists the unread receipts straight away; there is no button to press.
      React.useEffect(() => {
        void load();
        return () => { latest.current += 1; };
      }, []);
      const hasRows = Boolean(result?.rows?.length);
      return Screen(
        h('header', null,
          h('h1', { className: 'k-title k-title--app' }, 'Receipt Filer'),
          h('p', { className: 'k-lead' }, 'Unread Gmail messages with attachments, newest first.')),
        error ? h('p', { className: 'k-error', role: 'alert' }, error) : null,
        (result || busy) ? h('section', { className: 'k-card' },
          result ? h('output', { 'aria-live': 'polite', className: 'k-title k-result' }, result.summary) : null,
          hasRows ? Rows(result.rows) : null,
          result && !hasRows ? h('div', { className: 'k-empty' }, Icon('inbox'), h('strong', null, 'No unread receipts with attachments.')) : null,
          !result && busy ? h('p', { className: 'k-status', role: 'status' }, Icon('refresh-cw'), 'Loading receipts…') : null) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Lists unread Gmail messages that carry attachments, newest first, with their sender, subject and arrival time.", icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none"><!-- Glyph "receipt-text" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform="translate(6 6)" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 16H8"/><path d="M14 8H8"/><path d="M16 12H8"/><path d="M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z"/></g></svg>' };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'receipt-filer', label: "Receipt Filer" }, App));
      },
    };
  },
});
