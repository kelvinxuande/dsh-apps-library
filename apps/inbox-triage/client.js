// Inbox Triage: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, lists the unread messages in the Inbox newest first, and calls the host half through its
// route to load them and to mark one read.
//
// Its control is the one the plan names, in the kind it names, labelled with its words: every app
// trial checks it against the plan and finds it by the label below. Change a label only where the
// plan changed first.
//
// What the plan says this screen shows, which the host half's work puts on the page:
//   unread
//   From
//   Subject
//   Arrived
//   Mark read
window.__ModuleLoader__.load({
  id: 'inbox-triage',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. Everything goes through it, so the
    // screen never talks to Microsoft Graph itself and the token stays on the host.
    const ROUTE = '/inbox-triage/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // The kit's table is built for short values. Inbox rows carry a sender, a subject and a button:
    // the rules below give the count its weight, keep the arrival time on one line, and lay each
    // row out as a small block when the panel is as narrow as a phone. Only layout and type weight
    // are added; every colour and size still comes from the kit's tokens.
    const STYLES = `
.apps-kit[data-app="inbox-triage"] .inbox-count { font-size: 1.54em; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; }
.apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-from { font-weight: 500; }
.apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-when { white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="inbox-triage"] .inbox-table th.inbox-action,
.apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-action { padding-right: 0; text-align: right; white-space: nowrap; }
.apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-subject { overflow-wrap: anywhere; }
.apps-kit[data-app="inbox-triage"] .inbox-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@container (max-width: 620px) {
  .apps-kit[data-app="inbox-triage"] .inbox-table thead { display: none; }
  .apps-kit[data-app="inbox-triage"] .inbox-table,
  .apps-kit[data-app="inbox-triage"] .inbox-table tbody { display: block; width: 100%; }
  .apps-kit[data-app="inbox-triage"] .inbox-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; row-gap: 2px; padding: 12px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
  .apps-kit[data-app="inbox-triage"] .inbox-table tbody tr:first-child { padding-top: 0; }
  .apps-kit[data-app="inbox-triage"] .inbox-table tbody tr:last-child { padding-bottom: 0; border-bottom: 0; }
  .apps-kit[data-app="inbox-triage"] .inbox-table td { display: block; min-width: 0; padding: 0; border: 0; }
  .apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-from { grid-column: 1; grid-row: 1; }
  .apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-when { grid-column: 2; grid-row: 1; text-align: right; font-size: 0.86em; line-height: 1.5; }
  .apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-subject { grid-column: 1 / -1; grid-row: 2; }
  .apps-kit[data-app="inbox-triage"] .inbox-table td.inbox-action { grid-column: 1 / -1; grid-row: 3; padding-top: 8px; text-align: left; }
}
`;
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'inbox-triage' }, k ? h('style', null, k.css) : null, h('style', null, STYLES), h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a loading or empty state: Icon('check').
    const ICONS = {};
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    // Arrival is shown in the reader's own language and time zone, never assembled by hand.
    const arrivalFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    function arrivalText(value) {
      if (!value) return 'Unknown time';
      const when = new Date(value);
      return Number.isFinite(when.getTime()) ? arrivalFormat.format(when) : 'Unknown time';
    }
    const bodyHint = value => String(value?.message ?? value ?? 'Try again.');

    // One Inbox row: sender, subject, arrival and its own Mark read button.
    function Rows({ rows, busyId, onMarkRead }) {
      return h('table', { className: 'k-table inbox-table' },
        h('thead', null,
          h('tr', null,
            h('th', { scope: 'col' }, 'From'),
            h('th', { scope: 'col' }, 'Subject'),
            h('th', { scope: 'col' }, 'Arrived'),
            h('th', { scope: 'col', className: 'inbox-action' }, h('span', { className: 'inbox-sr' }, 'Action')))),
        h('tbody', null, rows.map(row => h('tr', { key: row.id },
          h('td', { className: 'inbox-from' }, row.From),
          h('td', { className: 'inbox-subject' }, row.Subject),
          h('td', { className: 'inbox-when' }, h('time', { dateTime: row.Arrived || undefined }, arrivalText(row.Arrived))),
          h('td', { className: 'inbox-action' },
            h('button', {
              type: 'button',
              className: 'k-button k-quiet k-small',
              disabled: busyId !== null,
              title: `Mark the message from ${row.From} read in Outlook`,
              onClick: () => onMarkRead(row),
            }, 'Mark read'))))));
    }

    function App() {
      // The host half's latest listing: its summary ("12 unread") and the rows beneath it.
      const [result, setResult] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [busyId, setBusyId] = React.useState(null);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');

      // Opening the app reads the Inbox straight away: there is nothing to fill in first.
      React.useEffect(() => {
        let live = true;
        (async () => {
          try {
            const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'list' }) });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!live) return;
            if (response.ok && body && typeof body.summary === 'string' && Array.isArray(body.rows)) {
              setResult({ summary: body.summary, rows: body.rows });
            } else {
              setError(body?.error ?? `Inbox Triage could not load unread messages (HTTP ${response.status}). Try again.`);
            }
          } catch (problem) {
            if (live) setError(`Could not reach Inbox Triage's host. ${bodyHint(problem)}`);
          } finally {
            if (live) setLoading(false);
          }
        })();
        return () => { live = false; };
      }, []);

      // Pressing Mark read asks the host to PATCH the message in Outlook. Only after Outlook accepts
      // does the row leave this list and the count fall; a refusal leaves both as they were.
      async function markRead(row) {
        if (busyId !== null) return;
        setBusyId(row.id);
        setError('');
        setNotice('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'Mark read', messageId: row.id }) });
          let body = null;
          try { body = await response.json(); } catch { body = null; }
          if (!response.ok) throw new Error(body?.error ?? `Inbox Triage could not mark the message read (HTTP ${response.status}). Try again.`);
          if (!body || body.markedId !== row.id) throw new Error('Inbox Triage did not confirm that Outlook marked the message read. The row was kept; try again.');
          setResult(was => {
            if (!was) return was;
            const rows = was.rows.filter(item => item.id !== row.id);
            return { summary: `${rows.length} unread`, rows };
          });
          setNotice('Marked read in Outlook.');
        } catch (problem) {
          setError(bodyHint(problem));
        } finally {
          setBusyId(null);
        }
      }

      const rows = result?.rows ?? [];
      const message = error || notice;
      return Screen(
        h('p', { className: 'k-lead' }, 'Shows the unread messages in your Outlook Inbox, newest first.'),
        h('section', { className: 'k-card', 'aria-busy': loading || busyId !== null ? 'true' : undefined },
          loading ? h('p', { className: 'k-status' }, Icon('refresh-cw'), 'Loading unread messages…') : null,
          busyId !== null ? h('p', { className: 'k-status' }, h('progress', { 'aria-label': 'Marking message read' }), 'Marking read…') : null,
          message ? h('div', { role: 'status', 'aria-live': 'polite' }, h('p', { className: error ? 'k-error' : 'k-status' }, message)) : null,
          result ? h('output', { className: 'k-result inbox-count', 'aria-live': 'polite' }, result.summary) : null,
          result && rows.length ? h(Rows, { rows, busyId, onMarkRead: markRead }) : null,
          result && !rows.length ? h('div', { className: 'k-empty' }, Icon('check'), h('strong', null, 'No unread messages in your Inbox.')) : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Shows unread messages in your Outlook Inbox, newest first, with a count and a Mark read button on each row.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"mail\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7\"/><rect x=\"2\" y=\"4\" width=\"20\" height=\"16\" rx=\"2\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'inbox-triage', label: "Inbox Triage" }, App));
      },
    };
  },
});
