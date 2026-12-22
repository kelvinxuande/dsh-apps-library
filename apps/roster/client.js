// Roster: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Roster
//   Every person on the Roster tab, with their cost as the sheet shows it.
//   Name
//   Team
//   Hours
//   Cost
//   Manager
//   Write total
//   Total written
//   Writing total…
//   Loading roster…
//   people
//   person
//   No people to show
window.__ModuleLoader__.load({
  id: 'roster',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path.
    const ROUTE = '/roster/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness,
    // and its line icons. The kit is this app's own, in client.kit.js beside this file.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // Two rules the shared kit lacks: a larger page name, and a horizontal scroll container so a
    // long name or a narrow panel never pushes the Cost or Manager columns out of reach. The
    // notice uses the primary label token so the confirmation is as legible as the count.
    const EXTRA_CSS = '\n.apps-kit[data-app="roster"] .k-title--app { margin-bottom: 4px; font-size: 1.6em; font-weight: 600; line-height: 1.3; }\n.apps-kit[data-app="roster"] .k-table-scroll { min-width: 0; overflow-x: auto; }\n.apps-kit[data-app="roster"] .k-roster-notice { color: var(--dsw-alias-label-primary, inherit); font-weight: 500; }';
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'roster' }, k ? h('style', null, k.css + EXTRA_CSS) : null, h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a button or a status, drawn in the text colour: Icon('check').
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    const COLUMNS = ['Name', 'Team', 'Hours', 'Cost', 'Manager'];
    const NUMERIC = new Set(['Hours', 'Cost']);
    // The host names the columns Name, Team, Hours, Cost and Manager. Every value is drawn as the
    // text it came in: cost keeps the sheet's formatting, and an absent manager is already "—".
    // Hours and Cost use the kit's tabular numeric alignment.
    function RosterTable({ rows }) {
      return h('div', { className: 'k-table-scroll' },
        h('table', { className: 'k-table' },
          h('thead', null, h('tr', null, COLUMNS.map(column => h('th', { key: column, scope: 'col', className: NUMERIC.has(column) ? 'k-num' : undefined }, column)))),
          h('tbody', null, rows.map((row, at) => h('tr', { key: at }, COLUMNS.map(column => h('td', { key: column, className: NUMERIC.has(column) ? 'k-num' : undefined }, String(row?.[column] ?? ''))))))));
    }
    function App() {
      // The loaded roster: its `summary` count and its `rows`. A failed read leaves it null.
      const [result, setResult] = React.useState(null);
      // The host's confirmation, set only after a successful write.
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [loading, setLoading] = React.useState(true);
      const [writing, setWriting] = React.useState(false);
      // Only the newest request may put something on the page.
      const latest = React.useRef(0);

      async function post(payload) {
        const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        let body = null;
        try { body = await response.json(); } catch { body = null; }
        return { response, body };
      }

      // Opening the app reads the Roster tab straight away. While waiting it says so; a failure
      // shows its reason alone, never stale rows or a people count.
      React.useEffect(() => {
        const ticket = ++latest.current;
        (async () => {
          try {
            const { response, body } = await post({});
            if (ticket !== latest.current) return;
            if (response.ok && body && typeof body.summary === 'string' && Array.isArray(body.rows)) {
              setResult({ summary: body.summary, rows: body.rows });
              setError('');
            } else if (!response.ok) {
              setError(typeof body?.error === 'string' && body.error ? body.error : `The app answered with HTTP ${response.status}. No rows were loaded. Try again.`);
            } else {
              setError('The app sent a reply that could not be read. No rows were loaded. Reload the app to try again.');
            }
          } catch (problem) {
            if (ticket === latest.current) setError(problem?.message ?? String(problem));
          } finally {
            if (ticket === latest.current) setLoading(false);
          }
        })();
        return () => { latest.current += 1; };
      }, []);

      // Write total is offered only once a roster is loaded. A new press clears any earlier
      // confirmation; the confirmation is shown only when the host reports the update succeeded.
      async function writeTotal() {
        if (!result || writing || loading) return;
        const ticket = ++latest.current;
        setWriting(true);
        setNotice('');
        setError('');
        try {
          const { response, body } = await post({ action: 'Write total' });
          if (ticket !== latest.current) return;
          if (response.ok && body && body.notice === 'Total written') {
            setNotice(body.notice);
          } else if (!response.ok) {
            setError(typeof body?.error === 'string' && body.error ? body.error : `The app answered with HTTP ${response.status}. The total was not written. Try again.`);
          } else {
            setError('The app sent a reply that could not be read. Check cell I1 in the spreadsheet to see whether the total is there before trying again.');
          }
        } catch (problem) {
          if (ticket === latest.current) setError(problem?.message ?? String(problem));
        } finally {
          if (ticket === latest.current) setWriting(false);
        }
      }

      const rows = result?.rows ?? [];
      const hasRows = rows.length > 0;
      return Screen(
        h('header', null,
          h('h1', { className: 'k-title k-title--app' }, 'Roster'),
          h('p', { className: 'k-lead' }, 'Every person on the Roster tab, with their cost as the sheet shows it.')),
        // A failed write leaves the loaded roster in place and explains the failure above it.
        error && result ? h('p', { className: 'k-error', role: 'alert' }, error) : null,
        result ? h('section', { className: 'k-card k-stack' },
          h('output', { className: 'k-title k-result', 'aria-live': 'polite' }, result.summary),
          hasRows ? h(RosterTable, { rows }) : h('div', { className: 'k-empty' }, Icon('file'), h('strong', null, 'No people to show')),
          h('div', { className: 'k-row' },
            h('button', { type: 'button', className: 'k-button', disabled: writing, onClick: () => { void writeTotal(); } }, 'Write total'),
            writing ? h('p', { className: 'k-status', role: 'status' }, Icon('refresh-cw'), 'Writing total…') : null),
          notice ? h('output', { className: 'k-status k-result k-roster-notice', role: 'status', 'aria-live': 'polite' }, Icon('check'), notice) : null)
          : loading ? h('section', { className: 'k-card' }, h('p', { className: 'k-status', role: 'status' }, Icon('refresh-cw'), 'Loading roster…'))
          // A failed read has no roster to act on: the reason is shown alone with no count or
          // rows, and Write total stays visibly unavailable until a roster loads.
          : error ? h('section', { className: 'k-card k-stack' },
            h('p', { className: 'k-error', role: 'alert' }, error),
            h('div', { className: 'k-row' },
              h('button', { type: 'button', className: 'k-button', disabled: true }, 'Write total')))
          : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Show the people on a Google Sheet's Roster tab, with hours, cost as the sheet formats it, and manager, and write a live cost total into I1.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"users\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"/><path d=\"M16 3.128a4 4 0 0 1 0 7.744\"/><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'roster', label: "Roster" }, App));
      },
    };
  },
});
