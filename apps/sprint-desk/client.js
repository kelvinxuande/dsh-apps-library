// Sprint Desk: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, loads every HSP issue straight away, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label seen here.
window.__ModuleLoader__.load({
  id: 'sprint-desk',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path.
    const ROUTE = '/sprint-desk/run';
    // The look kit: this app's own, in client.kit.js beside this file. The rules below add only
    // what it lacks: the filter bar's layout, the count's weight and a narrow card arrangement.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    const EXTRA_CSS = `
.apps-kit[data-app="sprint-desk"] .sd-filters { grid-template-columns: minmax(0, 300px) auto; align-items: end; justify-content: start; gap: 12px; }
.apps-kit[data-app="sprint-desk"] .sd-filter-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; min-height: 36px; }
.apps-kit[data-app="sprint-desk"] .sd-notice { gap: 6px; }
.apps-kit[data-app="sprint-desk"] .sd-notice .k-icon { color: var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="sprint-desk"] .sd-problem { gap: 10px; }
.apps-kit[data-app="sprint-desk"] .sd-idle { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.apps-kit[data-app="sprint-desk"] .sd-results { gap: 12px; }
.apps-kit[data-app="sprint-desk"] .sd-count { font-weight: 500; line-height: 1.43; font-variant-numeric: tabular-nums; }
.apps-kit[data-app="sprint-desk"] .sd-table { table-layout: auto; }
.apps-kit[data-app="sprint-desk"] .sd-table th { white-space: nowrap; }
.apps-kit[data-app="sprint-desk"] .sd-table td.sd-summary { width: 100%; min-width: 180px; }
.apps-kit[data-app="sprint-desk"] .sd-key-text { font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; }
.apps-kit[data-app="sprint-desk"] .sd-table td.sd-status,
.apps-kit[data-app="sprint-desk"] .sd-table td.sd-link { white-space: nowrap; }
.apps-kit[data-app="sprint-desk"] .sd-table td.sd-action { width: 1%; white-space: nowrap; }
.apps-kit[data-app="sprint-desk"] .sd-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@container (max-width: 470px) {
  .apps-kit[data-app="sprint-desk"] .sd-filters { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 760px) {
  .apps-kit[data-app="sprint-desk"] .sd-table,
  .apps-kit[data-app="sprint-desk"] .sd-table tbody { display: block; width: 100%; }
  .apps-kit[data-app="sprint-desk"] .sd-table thead { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .apps-kit[data-app="sprint-desk"] .sd-table tbody tr { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "key key action" "summary summary summary" "status assignee link"; align-items: start; gap: 6px 12px; padding: 12px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
  .apps-kit[data-app="sprint-desk"] .sd-table tbody tr:first-child { padding-top: 2px; }
  .apps-kit[data-app="sprint-desk"] .sd-table tbody tr:last-child { padding-bottom: 2px; border-bottom: 0; }
  .apps-kit[data-app="sprint-desk"] .sd-table td { display: block; width: auto; min-width: 0; padding: 0; border: 0; }
  .apps-kit[data-app="sprint-desk"] .sd-table td[data-label]::before { display: block; margin-bottom: 1px; content: attr(data-label); font-size: 0.82em; line-height: 1.5; font-weight: 500; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-key { grid-area: key; }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-summary { grid-area: summary; width: auto; min-width: 0; }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-status { grid-area: status; }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-assignee { grid-area: assignee; }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-link { grid-area: link; text-align: right; }
  .apps-kit[data-app="sprint-desk"] .sd-table td.sd-action { grid-area: action; justify-self: end; width: auto; }
}`;
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'sprint-desk' }, k ? h('style', null, k.css + EXTRA_CSS) : null, h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });

    // One request to the host half. An HTTP failure, an unreadable answer or a network failure
    // becomes a readable Error; it is never treated as an empty result.
    async function ask(payload) {
      const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      let body;
      try { body = await response.json(); } catch { throw new Error('The app sent an unreadable answer (HTTP ' + response.status + '). Nothing was changed.'); }
      if (!response.ok) throw new Error(typeof body?.error === 'string' && body.error ? body.error : 'The app answered HTTP ' + response.status + '.');
      if (!body || typeof body !== 'object') throw new Error('The app sent an unreadable answer. Nothing was changed.');
      return body;
    }

    // The issues as rows. Wide panels draw the real table headings; narrow ones show each row as
    // a card with the same heading above its value, so nothing is cut off sideways.
    function IssueTable({ rows, busy, savingKey, onNote }) {
      return h('table', { className: 'k-table sd-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col' }, 'Key'),
          h('th', { scope: 'col' }, 'Summary'),
          h('th', { scope: 'col' }, 'Status'),
          h('th', { scope: 'col' }, 'Assignee'),
          h('th', { scope: 'col' }, 'Link'),
          h('th', { scope: 'col' }, h('span', { className: 'sd-sr' }, 'Actions')))),
        h('tbody', null, rows.map((row, at) => h('tr', { key: row.Key || String(at) },
          h('td', { className: 'sd-key', 'data-label': 'Key' }, h('span', { className: 'sd-key-text' }, row.Key)),
          h('td', { className: 'sd-summary', 'data-label': 'Summary' }, row.Summary),
          h('td', { className: 'sd-status', 'data-label': 'Status' }, h('span', { className: 'k-tag' }, row.Status)),
          h('td', { className: 'sd-assignee', 'data-label': 'Assignee' }, row.Assignee),
          h('td', { className: 'sd-link', 'data-label': 'Link' }, h('a', { className: 'k-link', href: row.Link, target: '_blank', rel: 'noopener noreferrer' }, 'View issue')),
          h('td', { className: 'sd-action' }, h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: busy, onClick: () => onNote(row.Key) }, 'Add note'))))));
    }

    function App() {
      const [values, setValues] = React.useState({ status: '' });
      // What the host half answered for Apply: its count sentence and its rows.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [loading, setLoading] = React.useState(true);
      const [savingKey, setSavingKey] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const started = React.useRef(false);
      const busy = loading || savingKey !== null;
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));

      async function load(status) {
        setLoading(true);
        setError('');
        setNotice('');
        setResult(null);
        try {
          const body = await ask({ action: 'Apply', status });
          if (typeof body.summary !== 'string' || !Array.isArray(body.rows)) throw new Error('The app sent an unreadable issue list. No issues were shown.');
          setResult(body);
        } catch (problem) {
          setResult(null);
          setError(String(problem?.message ?? problem));
        } finally {
          setLoading(false);
        }
      }

      async function addNote(issueKey) {
        if (busy) return;
        setSavingKey(issueKey);
        setError('');
        setNotice('');
        try {
          const body = await ask({ action: 'Add note', issueKey });
          setNotice(typeof body.message === 'string' && body.message ? body.message : 'Note added');
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally {
          setSavingKey(null);
        }
      }

      // Opening the app shows every HSP issue straight away. Apply afterwards always asks for a
      // complete fresh read narrowed to the Status typed in the field.
      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        load('');
      }, []);

      return Screen(
        h('p', { className: 'k-lead' }, 'Review Jira issues in project HSP, filter them by status and add a review note.'),
        h('form', { className: 'k-card sd-filters', onSubmit: event => { event.preventDefault(); if (!busy) load(values.status); } },
          h('div', { className: 'sd-filter-field' },
            h('label', { className: 'k-field' }, 'Status',
              h('input', { type: 'text', name: 'status', autoComplete: 'off', className: 'k-input', value: values.status, onChange: event => set('status', event.target.value) }))),
          h('div', { className: 'sd-filter-actions' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, 'Apply'),
            loading ? h('progress', { 'aria-label': 'Loading issues' }) : null)),
        error ? h('div', { className: 'k-card sd-problem' },
          h('p', { className: 'k-error', role: 'alert' }, error),
          h('div', { className: 'sd-idle' },
            h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: true }, 'Add note'),
            h('span', { className: 'k-hint' }, 'Add note is available on each issue once issues are listed.'))) : null,
        savingKey ? h('p', { className: 'k-status sd-notice' }, h('progress', { 'aria-label': 'Adding note' }), 'Adding note to ' + savingKey + '…') : null,
        notice ? h('p', { className: 'k-status sd-notice', role: 'status' }, Icon('check'), h('span', null, notice)) : null,
        error ? null : h('section', { className: 'k-card sd-results', 'aria-label': 'Issues' },
          result ? h('output', { className: 'k-result sd-count', 'aria-live': 'polite', 'aria-atomic': true }, result.summary) : null,
          result ? (result.rows.length
            ? h(IssueTable, { rows: result.rows, busy, savingKey, onNote: addNote })
            : [
                h('div', { key: 'empty', className: 'k-empty' }, Icon('search'), h('strong', null, 'No issues match this status.')),
                h('div', { key: 'idle', className: 'sd-idle' },
                  h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: true }, 'Add note'),
                  h('span', { className: 'k-hint' }, 'Add note is available on each issue once issues are listed.')),
              ]) : null,
          !result && loading ? h('div', { className: 'k-empty' }, h('progress', { 'aria-label': 'Loading issues' }), 'Loading issues…') : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Review Jira issues in project HSP, filter them by status and add a review note.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"kanban\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M5 3v14\"/><path d=\"M12 3v8\"/><path d=\"M19 3v18\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'sprint-desk', label: "Sprint Desk" }, App));
      },
    };
  },
});
