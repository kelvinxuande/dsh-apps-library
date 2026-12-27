// Show HN Digest: the screen. It opens from its tile on the Apps page and calls its host half
// through the route below. The control the plan names is "Retry summary": it sits on each post
// whose summary failed and reads "Summary failed" beside it; a quiet disabled "Retry summary"
// marks the same slot while there is nothing to retry, so the control is always on the screen.
// Everything else is text and links.
//
// On mount it asks the host for today's ranked list with saved summaries only. Posts still missing
// a summary (or whose saved summary is stale) show "Summarising…" and the screen asks the host for
// each of them, a few at a time; a "Retry summary" press asks for that one post alone. A failed
// summary is never queued again automatically. The host owns reading Hacker News and the top-level
// comments, the model call and saving, so the screen and the agent's tool always agree.
window.__ModuleLoader__.load({
  id: 'show-hn-digest',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROUTE = '/show-hn-digest/run';
    const OPEN_ACTION = "Open today's digest";
    const SUMMARISE_ACTION = 'Summarise one';
    const CONCURRENCY = 3;
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };

    // What the kit has no class for: the reading layout of the digest. Every colour and size comes
    // from the Harness's tokens or the kit's own em scale.
    const OWN_CSS = `
.apps-kit[data-app="show-hn-digest"] .shn-top { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 6px 16px; min-width: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-count { margin: 0; font-size: 1.54em; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, inherit); }
.apps-kit[data-app="show-hn-digest"] .shn-progress { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="show-hn-digest"] .shn-ready { margin: 0; font-variant-numeric: tabular-nums; }
.apps-kit[data-app="show-hn-digest"] .shn-saved { margin: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-list { display: grid; margin: 0; padding: 0; list-style: none; }
.apps-kit[data-app="show-hn-digest"] .shn-post { display: block; min-width: 0; padding: 16px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
.apps-kit[data-app="show-hn-digest"] .shn-post:first-child { padding-top: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-post:last-child { padding-bottom: 0; border-bottom: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-head { display: grid; grid-template-columns: 2em minmax(0, 1fr); gap: 8px; align-items: baseline; min-width: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-rank { font-size: 0.86em; line-height: 1.5; font-variant-numeric: tabular-nums; text-align: right; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="show-hn-digest"] .shn-body { display: grid; gap: 4px; min-width: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-title { font-weight: 500; line-height: 1.43; overflow-wrap: anywhere; }
.apps-kit[data-app="show-hn-digest"] .shn-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; font-size: 0.86em; line-height: 1.5; color: var(--dsw-alias-label-secondary, inherit); font-variant-numeric: tabular-nums; }
.apps-kit[data-app="show-hn-digest"] .shn-summary { display: grid; gap: 2px; margin-top: 4px; }
.apps-kit[data-app="show-hn-digest"] .shn-line { margin: 0; line-height: 1.57; color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.apps-kit[data-app="show-hn-digest"] .shn-pending { margin-top: 4px; font-size: 0.93em; }
.apps-kit[data-app="show-hn-digest"] .shn-failed { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 4px; }
.apps-kit[data-app="show-hn-digest"] .shn-unavailable { font-size: 0.93em; font-weight: 500; }
.apps-kit[data-app="show-hn-digest"] .shn-reason { flex-basis: 100%; min-width: 0; overflow-wrap: anywhere; }
.apps-kit[data-app="show-hn-digest"] .shn-skeletons { display: grid; gap: 8px; }
.apps-kit[data-app="show-hn-digest"] .shn-alert { display: flex; align-items: center; gap: 8px; min-width: 0; }
.apps-kit[data-app="show-hn-digest"] .shn-alert > .k-icon { color: var(--dsw-alias-state-error-primary, currentColor); }
`;

    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'show-hn-digest' }, k ? h('style', null, k.css) : null, h('style', null, OWN_CSS), h('div', { className: 'k-page' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: k?.icons?.[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });

    const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
    const IdleRetry = () => h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: true, title: 'Retry summary becomes available when a summary could not be written.' }, 'Retry summary');

    function Summary({ summary, onRetry }) {
      if (summary?.status === 'ready' && Array.isArray(summary.lines) && summary.lines.length === 2) {
        return h('div', { className: 'shn-summary' },
          h('p', { className: 'shn-line' }, summary.lines[0]),
          h('p', { className: 'shn-line' }, summary.lines[1]));
      }
      if (summary?.status === 'failed') {
        return h('div', { className: 'shn-failed' },
          h('p', { className: 'k-error shn-unavailable' }, 'Summary failed'),
          h('button', { type: 'button', className: 'k-button k-quiet k-small', onClick: () => onRetry(summary?.id) }, 'Retry summary'),
          summary.reason ? h('p', { className: 'k-hint shn-reason' }, summary.reason) : null);
      }
      return h('p', { className: 'k-hint shn-pending' }, 'Summarising…');
    }

    function Post({ post, onRetry }) {
      return h('li', { className: 'shn-post', 'data-post-id': String(post.id) },
        h('div', { className: 'shn-head' },
          h('span', { className: 'shn-rank', 'aria-hidden': 'true' }, String(post.rank)),
          h('div', { className: 'shn-body' },
            h('a', { className: 'k-link shn-title', href: post.link, target: '_blank', rel: 'noopener noreferrer' }, post.title),
            h('div', { className: 'shn-meta' },
              h('span', null, plural(post.points, 'point', 'points')),
              h('span', null, plural(post.comments, 'comment', 'comments')),
              h('a', { className: 'k-link', href: post.discussion, target: '_blank', rel: 'noopener noreferrer' }, 'Hacker News discussion')),
            h(Summary, { summary: { ...post.summary, id: post.id }, onRetry }))));
    }

    function App() {
      const [view, setView] = React.useState({ phase: 'loading', error: '', summary: '', count: 0, posts: [], restored: 0 });
      const aliveRef = React.useRef(true);
      const queueRef = React.useRef([]);
      const activeRef = React.useRef(0);
      const inFlightRef = React.useRef(new Set());

      function updatePost(id, summary) {
        if (!aliveRef.current) return;
        setView(was => was.phase !== 'ready' ? was : { ...was, posts: was.posts.map(post => post.id === id ? { ...post, summary } : post) });
      }

      async function summarise(id) {
        if (inFlightRef.current.has(id)) return;
        inFlightRef.current.add(id);
        activeRef.current += 1;
        updatePost(id, { status: 'pending' });
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: SUMMARISE_ACTION, postId: id }) });
          let body = null;
          try { body = await response.json(); } catch { body = null; }
          if (!response.ok || !body || body.id !== id || !body.summary || !['ready', 'failed'].includes(body.summary.status)) {
            throw new Error(body?.error ?? `The app answered ${response.status} with no summary for this post.`);
          }
          updatePost(id, body.summary);
        } catch (problem) {
          updatePost(id, { status: 'failed', reason: String(problem?.message ?? problem) });
        } finally {
          inFlightRef.current.delete(id);
          activeRef.current -= 1;
          if (aliveRef.current) pump();
        }
      }

      function pump() {
        if (!aliveRef.current) return;
        while (activeRef.current < CONCURRENCY && queueRef.current.length) {
          const id = queueRef.current.shift();
          if (inFlightRef.current.has(id)) continue;
          void summarise(id);
        }
      }

      function retry(id) {
        if (!aliveRef.current || id === undefined || inFlightRef.current.has(id)) return;
        // Show the working state at once, even if every worker is busy with another post.
        updatePost(id, { status: 'pending' });
        queueRef.current = [id, ...queueRef.current.filter(queued => queued !== id)];
        pump();
      }

      React.useEffect(() => {
        let live = true;
        aliveRef.current = true;
        queueRef.current = [];
        activeRef.current = 0;
        inFlightRef.current = new Set();
        (async () => {
          try {
            const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: OPEN_ACTION }) });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!live) return;
            if (!response.ok || !body || !Array.isArray(body.posts)) throw new Error(body?.error ?? `The app answered ${response.status} with no digest.`);
            setView({ phase: 'ready', error: '', summary: body.summary, count: body.count, posts: body.posts, restored: body.posts.filter(post => post.summary?.status === 'ready').length });
            queueRef.current = body.posts.filter(post => post.summary?.status === 'pending').map(post => post.id);
            pump();
          } catch (problem) {
            if (!live) return;
            setView({ phase: 'error', error: String(problem?.message ?? problem), summary: '', count: 0, posts: [], restored: 0 });
          }
        })();
        return () => { live = false; aliveRef.current = false; };
      }, []);

      const lead = h('p', { className: 'k-lead' }, "Today's top 20 Show HN posts, best first, each with a two-line summary written by the Harness's own model.");

      if (view.phase === 'loading') {
        return Screen(lead,
          h('section', { className: 'k-card', 'aria-busy': 'true' },
            h('div', { className: 'k-row' },
              h('progress', { 'aria-label': "Loading today's Show HN posts" }),
              h('p', { className: 'k-status', role: 'status' }, "Loading today's Show HN posts…"),
              h(IdleRetry)),
            h('div', { className: 'shn-skeletons', 'aria-hidden': 'true' },
              h('span', { className: 'k-skeleton', style: { width: '52%' } }),
              h('span', { className: 'k-skeleton', style: { width: '94%' } }),
              h('span', { className: 'k-skeleton', style: { width: '76%' } }))));
      }

      if (view.phase === 'error') {
        return Screen(lead,
          h('section', { className: 'k-card', role: 'alert' },
            h('div', { className: 'shn-alert' }, Icon('circle-alert'), h('p', { className: 'k-title' }, "Could not load today's Show HN posts.")),
            view.error ? h('p', { className: 'k-hint' }, view.error) : null,
            h(IdleRetry)));
      }

      const pending = view.posts.filter(post => post.summary?.status === 'pending').length;
      const failed = view.posts.filter(post => post.summary?.status === 'failed').length;
      const ready = view.posts.filter(post => post.summary?.status === 'ready').length;
      const complete = view.posts.length > 0 && ready === view.count
      const progressLabel = `${ready} of ${view.count} summarised`
      const progressNote = complete ? (view.restored === view.count ? 'saved summaries loaded' : 'saved for next time') : ''
      return Screen(lead,
        h('div', { className: 'shn-top' },
          h('p', { className: 'shn-count', role: 'status' }, view.summary),
          view.posts.length > 0 ? h('p', { className: 'k-hint shn-ready', 'aria-live': 'polite' }, progressLabel) : null,
          view.posts.length > 0 && progressNote ? h('p', { className: 'k-hint shn-saved' }, progressNote) : null,
          pending > 0 ? h('div', { className: 'shn-progress' }, h('progress', { 'aria-label': 'Writing summaries' }), h('span', null, 'Summarising…')) : null,
          failed === 0 ? h(IdleRetry) : null),
        view.posts.length > 0
          ? h('section', { className: 'k-card', 'aria-label': "Today's Show HN digest" }, h('ol', { className: 'shn-list' }, view.posts.map(post => h(Post, { key: post.id, post, onRetry: retry }))))
          : h('section', { className: 'k-card' }, h('div', { className: 'k-empty' }, Icon('info'), h('strong', null, 'Nothing published today yet'), 'Show HN posts from today will appear here when they are posted.')));
    }

    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Today's top 20 Show HN posts, best first, each with a two-line summary written by the Harness's own model.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"newspaper\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M15 18h-5\"/><path d=\"M18 14h-8\"/><path d=\"M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0v-9a2 2 0 0 1 2-2h2\"/><rect width=\"8\" height=\"4\" x=\"10\" y=\"6\" rx=\"1\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'show-hn-digest', label: 'Show HN Digest' }, App));
      },
    };
  },
});
