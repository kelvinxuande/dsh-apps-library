// onedrive-handovers's look kit: the stylesheet and line icons its screen (client.js) is built from, so it
// looks like a page of the Harness. Written by the scaffold; the screen fetches it when it opens.
window.__ModuleLoader__.load({
  id: "onedrive-handovers",
  chunk: 'client.kit.js',
  factory() {
    return {
      css: `.apps-kit[data-app="onedrive-handovers"] { font-size: var(--dsh-content-font-size, 14px); line-height: 1.57; color: var(--dsw-alias-label-primary, inherit); container-type: inline-size; --k-time: 0.2s; --k-ease: cubic-bezier(0.4, 0, 0.2, 1); }
.apps-kit[data-app="onedrive-handovers"] * { box-sizing: border-box; }
.apps-kit[data-app="onedrive-handovers"] .k-page { display: grid; gap: 16px; width: 100%; max-width: 720px; min-width: 0; margin: 0 auto; padding: 8px 0 24px; }
.apps-kit[data-app="onedrive-handovers"] .k-page.k-wide { max-width: none; }
.apps-kit[data-app="onedrive-handovers"] .k-lead { margin: 0 0 4px; font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-card { display: grid; gap: 14px; min-width: 0; padding: 16px; background: var(--dsw-alias-card-fill, transparent); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); border-radius: var(--dsw-radius-lg, 16px); }
.apps-kit[data-app="onedrive-handovers"] .k-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; }
.apps-kit[data-app="onedrive-handovers"] .k-title { margin: 0; font-size: 1em; font-weight: 500; line-height: 1.43; }
.apps-kit[data-app="onedrive-handovers"] .k-stack { display: grid; gap: 14px; min-width: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-field { display: grid; gap: 6px; min-width: 0; font-size: 0.93em; line-height: 1.54; font-weight: 500; }
.apps-kit[data-app="onedrive-handovers"] .k-hint { margin: 0; font-size: 0.86em; line-height: 1.5; font-weight: 400; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="onedrive-handovers"] .k-error { margin: 0; font-size: 0.86em; line-height: 1.5; font-weight: 400; color: var(--dsw-alias-state-error-primary, #d92d20); }
.apps-kit[data-app="onedrive-handovers"] .k-input { width: 100%; min-width: 0; height: 36px; padding: 0 12px; font: inherit; font-size: 1.077em; font-weight: 400; color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-specific-input-major, transparent); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24)); border-radius: var(--dsw-radius-md, 12px); transition: border-color var(--k-time, 0.2s) var(--k-ease, ease); }
.apps-kit[data-app="onedrive-handovers"] .k-input::placeholder { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="onedrive-handovers"] .k-input:hover { border-color: var(--dsw-alias-border-l3, rgba(128,128,128,0.4)); }
.apps-kit[data-app="onedrive-handovers"] .k-input:user-invalid { border-color: var(--dsw-alias-state-error-primary, #d92d20); }
.apps-kit[data-app="onedrive-handovers"] textarea.k-input { height: auto; min-height: 96px; padding: 8px 12px; line-height: 1.57; resize: vertical; }
.apps-kit[data-app="onedrive-handovers"] .k-select { position: relative; display: block; }
.apps-kit[data-app="onedrive-handovers"] .k-select > select { appearance: none; padding-right: 34px; cursor: pointer; }
.apps-kit[data-app="onedrive-handovers"] .k-select::after { content: ""; position: absolute; top: 50%; right: 14px; width: 7px; height: 7px; margin-top: -6px; border: solid var(--dsw-alias-label-secondary, inherit); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); pointer-events: none; }
.apps-kit[data-app="onedrive-handovers"] .k-check { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 0.93em; line-height: 1.54; font-weight: 400; color: var(--dsw-alias-label-primary, inherit); cursor: pointer; }
.apps-kit[data-app="onedrive-handovers"] .k-check > input { width: 16px; height: 16px; margin: 0; flex: none; accent-color: var(--dsw-alias-label-primary, #111); cursor: pointer; }
.apps-kit[data-app="onedrive-handovers"] .k-drop { position: relative; display: grid; justify-items: center; gap: 4px; padding: 24px 16px; text-align: center; font-size: 0.93em; line-height: 1.54; font-weight: 400; color: var(--dsw-alias-label-secondary, inherit); cursor: pointer; background: var(--dsw-specific-input-major, transparent); border: 1px dashed var(--dsw-alias-border-l3, rgba(128,128,128,0.4)); border-radius: var(--dsw-radius-lg, 16px); transition: background-color var(--k-time, 0.2s) var(--k-ease, ease), border-color var(--k-time, 0.2s) var(--k-ease, ease); }
.apps-kit[data-app="onedrive-handovers"] .k-drop:hover, .apps-kit[data-app="onedrive-handovers"] .k-drop.k-over { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); border-color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-drop strong { font-size: 1.077em; font-weight: 500; color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.apps-kit[data-app="onedrive-handovers"] .k-drop > .k-icon { width: 22px; height: 22px; margin-bottom: 4px; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="onedrive-handovers"] .k-drop input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.apps-kit[data-app="onedrive-handovers"] .k-drop:focus-within { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight); outline-offset: 2px; }
.apps-kit[data-app="onedrive-handovers"] .k-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.apps-kit[data-app="onedrive-handovers"] .k-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); align-items: start; gap: 16px; min-width: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 16px; font: inherit; font-weight: 500; white-space: nowrap; cursor: pointer; color: var(--dsw-alias-bg-base, #fff); background: var(--dsw-alias-label-primary, #111); border: 1px solid transparent; border-radius: var(--dsw-radius-md, 12px); transition: opacity var(--k-time, 0.2s) var(--k-ease, ease), background-color var(--k-time, 0.2s) var(--k-ease, ease); }
.apps-kit[data-app="onedrive-handovers"] .k-button:hover { opacity: 0.86; }
.apps-kit[data-app="onedrive-handovers"] .k-button:disabled { cursor: default; opacity: 0.45; }
.apps-kit[data-app="onedrive-handovers"] .k-button.k-quiet { padding: 0 14px; font-weight: 400; color: var(--dsw-alias-label-primary, inherit); background: transparent; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24)); }
.apps-kit[data-app="onedrive-handovers"] .k-button.k-quiet:hover { opacity: 1; background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); }
.apps-kit[data-app="onedrive-handovers"] .k-button.k-danger { color: var(--dsw-alias-state-error-primary, #d92d20); background: transparent; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24)); }
.apps-kit[data-app="onedrive-handovers"] .k-button.k-danger:hover { opacity: 1; background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); }
.apps-kit[data-app="onedrive-handovers"] .k-button.k-small { height: 28px; padding: 0 10px; font-size: 0.86em; line-height: 1.5; border-radius: var(--dsw-radius-sm, 8px); }
.apps-kit[data-app="onedrive-handovers"] .k-icon { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.apps-kit[data-app="onedrive-handovers"] .k-small .k-icon { width: 14px; height: 14px; }
.apps-kit[data-app="onedrive-handovers"] .k-link { padding: 0; font: inherit; color: var(--dsw-alias-state-business-primary, #4176e6); text-decoration: none; cursor: pointer; background: none; border: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-link:hover { text-decoration: underline; }
.apps-kit[data-app="onedrive-handovers"] .k-status { display: flex; align-items: center; gap: 8px; margin: 0; min-height: 20px; font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-result { display: block; margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.apps-kit[data-app="onedrive-handovers"] .k-list { display: grid; margin: 0; padding: 0; list-style: none; }
.apps-kit[data-app="onedrive-handovers"] .k-list > li { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 10px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
.apps-kit[data-app="onedrive-handovers"] .k-list > li:first-child { padding-top: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-list > li:last-child { padding-bottom: 0; border-bottom: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-table { width: 100%; font: inherit; color: inherit; border-collapse: collapse; text-align: left; }
.apps-kit[data-app="onedrive-handovers"] .k-table th { padding: 0 10px 8px 0; font-size: 0.86em; line-height: 1.5; font-weight: 500; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24)); }
.apps-kit[data-app="onedrive-handovers"] .k-table td { padding: 9px 10px 9px 0; vertical-align: top; overflow-wrap: anywhere; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
.apps-kit[data-app="onedrive-handovers"] .k-table tr:last-child td { border-bottom: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.apps-kit[data-app="onedrive-handovers"] .k-pairs { display: grid; grid-template-columns: minmax(96px, max-content) minmax(0, 1fr); gap: 8px 16px; margin: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-pairs dt { font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-pairs dd { margin: 0; min-width: 0; overflow-wrap: anywhere; user-select: text; }
.apps-kit[data-app="onedrive-handovers"] .k-figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr)); gap: 12px; min-width: 0; }
.apps-kit[data-app="onedrive-handovers"] .k-figure { display: grid; align-content: start; gap: 2px; min-width: 0; padding: 12px 16px; font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-secondary, inherit); background: var(--dsw-alias-card-fill, transparent); border: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); border-radius: var(--dsw-radius-lg, 16px); }
.apps-kit[data-app="onedrive-handovers"] .k-figure strong { font-size: 1.54em; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.apps-kit[data-app="onedrive-handovers"] .k-tabs { display: flex; flex-wrap: wrap; gap: 4px 20px; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
.apps-kit[data-app="onedrive-handovers"] .k-tab { margin: 0 0 -1px; padding: 6px 0 8px; font: inherit; color: var(--dsw-alias-label-secondary, inherit); cursor: pointer; background: none; border: 0; border-bottom: 2px solid transparent; transition: color var(--k-time, 0.2s) var(--k-ease, ease), border-color var(--k-time, 0.2s) var(--k-ease, ease); }
.apps-kit[data-app="onedrive-handovers"] .k-tab:hover { color: var(--dsw-alias-label-primary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-tab[aria-selected="true"] { font-weight: 500; color: var(--dsw-alias-label-primary, inherit); border-bottom-color: var(--dsw-alias-label-primary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; font-size: 0.86em; line-height: 1.5; font-weight: 500; white-space: nowrap; color: var(--dsw-alias-label-secondary, inherit); background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); border-radius: 999px; }
.apps-kit[data-app="onedrive-handovers"] .k-empty { display: grid; justify-items: center; gap: 2px; padding: 20px 16px; text-align: center; font-size: 0.93em; line-height: 1.54; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.apps-kit[data-app="onedrive-handovers"] .k-empty > .k-icon { width: 22px; height: 22px; margin-bottom: 6px; }
.apps-kit[data-app="onedrive-handovers"] .k-empty strong { font-weight: 500; color: var(--dsw-alias-label-secondary, inherit); }
.apps-kit[data-app="onedrive-handovers"] .k-skeleton { display: block; height: 0.86em; margin: 0; background: var(--dsw-alias-bg-skeleton, rgba(128,128,128,0.12)); border-radius: 4px; }
.apps-kit[data-app="onedrive-handovers"] progress { appearance: none; width: 120px; height: 4px; overflow: hidden; background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); border: 0; border-radius: 2px; }
.apps-kit[data-app="onedrive-handovers"] progress::-webkit-progress-bar { background: transparent; }
.apps-kit[data-app="onedrive-handovers"] progress::-webkit-progress-value { background: var(--dsw-alias-state-business-primary, #4176e6); border-radius: 2px; }
.apps-kit[data-app="onedrive-handovers"] progress:indeterminate { background: linear-gradient(90deg, transparent 0%, var(--dsw-alias-state-business-primary, #4176e6) 50%, transparent 100%) 0 0 / 50% 100% no-repeat, var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); }
.apps-kit[data-app="onedrive-handovers"] :is(.k-input, .k-button, .k-link, .k-tab):focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight); outline-offset: 2px; }
@keyframes apps-kit-slide { from { background-position: -100% 0, 0 0; } to { background-position: 200% 0, 0 0; } }
@keyframes apps-kit-pulse { 50% { opacity: 0.45; } }
@media (prefers-reduced-motion: no-preference) { .apps-kit[data-app="onedrive-handovers"] progress:indeterminate { animation: apps-kit-slide 1.2s linear infinite; } .apps-kit[data-app="onedrive-handovers"] .k-skeleton { animation: apps-kit-pulse 1.6s ease-in-out infinite; } }
@media (prefers-reduced-motion: reduce) { .apps-kit[data-app="onedrive-handovers"], .apps-kit[data-app="onedrive-handovers"] * { transition-duration: 0s; } }
@media (pointer: coarse) { .apps-kit[data-app="onedrive-handovers"] :is(.k-button, .k-input, .k-tab) { min-height: 44px; } }`,
      icons: {"upload":"<path d=\"M12 3v12\"/><path d=\"m17 8-5-5-5 5\"/><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/>","download":"<path d=\"M12 15V3\"/><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><path d=\"m7 10 5 5 5-5\"/>","copy":"<rect width=\"14\" height=\"14\" x=\"8\" y=\"8\" rx=\"2\" ry=\"2\"/><path d=\"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2\"/>","check":"<path d=\"M20 6 9 17l-5-5\"/>","x":"<path d=\"M18 6 6 18\"/><path d=\"m6 6 12 12\"/>","plus":"<path d=\"M5 12h14\"/><path d=\"M12 5v14\"/>","search":"<path d=\"m21 21-4.34-4.34\"/><circle cx=\"11\" cy=\"11\" r=\"8\"/>","refresh-cw":"<path d=\"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8\"/><path d=\"M21 3v5h-5\"/><path d=\"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16\"/><path d=\"M8 16H3v5\"/>","trash-2":"<path d=\"M10 11v6\"/><path d=\"M14 11v6\"/><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6\"/><path d=\"M3 6h18\"/><path d=\"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\"/>","file":"<path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\"/><path d=\"M14 2v5a1 1 0 0 0 1 1h5\"/>","info":"<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 16v-4\"/><path d=\"M12 8h.01\"/>","circle-alert":"<circle cx=\"12\" cy=\"12\" r=\"10\"/><line x1=\"12\" x2=\"12\" y1=\"8\" y2=\"12\"/><line x1=\"12\" x2=\"12.01\" y1=\"16\" y2=\"16\"/>","external-link":"<path d=\"M15 3h6v6\"/><path d=\"M10 14 21 3\"/><path d=\"M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6\"/>","sparkles":"<path d=\"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z\"/><path d=\"M20 2v4\"/><path d=\"M22 4h-4\"/><circle cx=\"4\" cy=\"20\" r=\"2\"/>"},
    };
  },
});
