// Drive Sweeper: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Drive Sweeper
//   Lists every file in your configured Google Drive folder, with its size and last changed date.
//   Name
//   Size
//   Last changed
//   Link
//   Open in Drive
//   files
//   Loading files from Google Drive…
//   No files to show
window.__ModuleLoader__.load({
  id: 'drive-sweeper',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/drive-sweeper/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // Two rules the shared kit lacks: a larger page name, and a horizontal scroll container so a
    // long file name or a narrow panel never pushes the Drive links out of reach.
    const EXTRA_CSS = '\n.apps-kit[data-app="drive-sweeper"] .k-title--app { margin-bottom: 4px; font-size: 1.6em; font-weight: 600; line-height: 1.3; }\n.apps-kit[data-app="drive-sweeper"] .k-table-scroll { min-width: 0; overflow-x: auto; }';
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'drive-sweeper' }, k ? h('style', null, k.css + EXTRA_CSS) : null, h('div', { className: 'k-page k-wide' }, children));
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
    // The host half names the columns Name, Size, Last changed and Link. A Link is drawn as a real
    // anchor to the file in Drive, opening in a new tab; every other value is text as it came.
    function Rows(rows) {
      const columns = Object.keys(rows[0]);
      const cell = (row, column) => {
        const value = row[column];
        if (column === 'Link' && typeof value === 'string' && /^https?:\/\//i.test(value)) {
          return h('a', { className: 'k-link', href: value, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Drive');
        }
        return String(value ?? '');
      };
      return h('div', { className: 'k-table-scroll' },
        h('table', { className: 'k-table' },
          h('thead', null, h('tr', null, columns.map(column => h('th', { key: column, scope: 'col' }, column)))),
          h('tbody', null, rows.map((row, at) => h('tr', { key: row.Link ?? at }, columns.map(column => h('td', { key: column }, cell(row, column))))))));
    }
    function App() {
      const [values, setValues] = React.useState({ nameContains: '' });
      // What the host half answered: its `summary` in words, and its `rows` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const latest = React.useRef(0);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      // Only the newest request may put something on the page. A new search clears the old rows,
      // and a failure shows its reason alone, never a stale or partial list.
      async function press(action, nameContains = values.nameContains) {
        const ticket = ++latest.current;
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, nameContains }) });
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
      // Opening the app lists the folder straight away; Search asks again with the name typed.
      React.useEffect(() => {
        void press('Search', '');
        return () => { latest.current += 1; };
      }, []);
      const hasRows = Boolean(result?.rows?.length);
      return Screen(
        h('header', null,
          h('h1', { className: 'k-title k-title--app' }, 'Drive Sweeper'),
          h('p', { className: 'k-lead' }, 'Lists every file in your configured Google Drive folder, with its size and last changed date.')),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); if (!busy) void press('Search'); } },
          h('label', { className: 'k-field' }, 'Name contains',
            h('input', { type: 'text', name: 'nameContains', placeholder: 'Part of a file name', autoComplete: 'off', className: 'k-input', value: values.nameContains, onChange: event => set('nameContains', event.target.value) })),
          h('p', { className: 'k-hint' }, 'Narrow the rows to files whose name contains this text, ignoring case. Clear the field and press Search to see every file again.'),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, 'Search'),
            busy ? h('progress', { 'aria-label': 'Working' }) : null)),
        error ? h('p', { className: 'k-error', role: 'alert' }, error) : null,
        (result || busy) ? h('section', { className: 'k-card' },
          result ? h('output', { 'aria-live': 'polite', className: 'k-title k-result' }, result.summary) : null,
          hasRows ? Rows(result.rows) : null,
          result && !hasRows ? h('div', { className: 'k-empty' }, Icon('search'), h('strong', null, 'No files to show'), 'Try another name, or clear the field to see every file in the folder.') : null,
          !result && busy ? h('p', { className: 'k-status' }, Icon('refresh-cw'), 'Loading files from Google Drive…') : null) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Lists the files in one Google Drive folder with their sizes and last-changed dates, and narrows them by name.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"file-search\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\"/><path d=\"M14 2v5a1 1 0 0 0 1 1h5\"/><circle cx=\"11.5\" cy=\"14.5\" r=\"2.5\"/><path d=\"M13.3 16.3 15 18\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'drive-sweeper', label: "Drive Sweeper" }, App));
      },
    };
  },
});
