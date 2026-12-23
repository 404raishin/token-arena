import { html } from 'hono/html';
import { addDays, todayIn } from './dates.js';
import { DOWNLOAD_URL, logo, page } from './pages.js';

export const RANGES = [
  { key: 'today', tab: 'TODAY', label: 'Today', days: 1 },
  { key: 'week', tab: '7D', label: 'Last 7 days', days: 7 },
  { key: 'month', tab: '30D', label: 'Last 30 days', days: 30 },
  { key: 'total', tab: 'TOTAL', label: 'All time', days: null },
];

const LABELS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', dsh: 'DeepSeek Harness' };
export const toolLabel = (id) => LABELS[id] ?? id;

export function buildBoard(group, members, now = new Date()) {
  const today = todayIn(group.timezone, now);
  const totals = (days, span) => {
    const since = span ? addDays(today, 1 - span) : '';
    const sum = { tokens: 0, costUSD: 0, tools: {} };
    for (const [field, rows] of Object.entries(days)) {
      const date = field.slice(0, 10);
      if (date < since || date > today) continue;
      const tool = (sum.tools[field.slice(11)] ??= { tokens: 0, costUSD: 0 });
      for (const r of rows) {
        const tokens = r.inputTokens + r.outputTokens + r.cacheCreationTokens + r.cacheReadTokens;
        for (const into of [sum, tool]) {
          into.tokens += tokens;
          into.costUSD += r.costUSD;
        }
      }
    }
    return sum;
  };
  const tools = new Set(members.flatMap(({ days }) => Object.keys(days).map((field) => field.slice(11))));
  return {
    groupName: group.name,
    timezone: group.timezone,
    today,
    // Display names, so the app does not keep its own list.
    labels: Object.fromEntries([...tools].map((id) => [id, toolLabel(id)])),
    members: members.map(({ name, syncedAt, days }) => ({
      name,
      syncedAt,
      ...Object.fromEntries(RANGES.map((r) => [r.key, totals(days, r.days)])),
    })),
  };
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const count = new Intl.NumberFormat('en-US');

function ago(at, now) {
  if (!at) return 'not synced yet';
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return 'synced just now';
  if (minutes < 60) return `synced ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `synced ${hours} h ago` : `synced ${Math.floor(hours / 24)} d ago`;
}

// Tools with usage in the range, biggest first.
const byTool = (entries) =>
  Object.entries(
    entries.reduce((sum, totals) => {
      for (const [id, t] of Object.entries(totals.tools)) sum[id] = (sum[id] ?? 0) + t.tokens;
      return sum;
    }, {}),
  )
    .filter(([, tokens]) => tokens > 0)
    .sort((a, b) => b[1] - a[1]);

function panel(board, range, now) {
  const ranked = [...board.members].sort((a, b) => b[range.key].tokens - a[range.key].tokens);
  const all = ranked.map((m) => m[range.key]);
  const sum = (key) => all.reduce((total, t) => total + t[key], 0);
  const top = ranked[0]?.[range.key].tokens || 0;
  return html`<section id="${range.key}">
    <h2 class="label">${range.label.toUpperCase()} · TOKENS</h2>
    <div class="total">${count.format(sum('tokens'))}</div>
    <div class="muted">${usd.format(sum('costUSD'))}</div>
    <ul class="breakdown" aria-label="By tool">
      ${byTool(all).map(([id, tokens]) => html`<li>${toolLabel(id)} <b>${compact.format(tokens)}</b></li>`)}
    </ul>
    <ol class="members">
      ${ranked.map((m, i) => {
        const { tokens, costUSD } = m[range.key];
        const share = top ? ((tokens / top) * 100).toFixed(2) : 0;
        return html`<li>
          <span class="muted">${i + 1}</span>
          <div class="who">${m.name}<small>${ago(m.syncedAt, now)}</small></div>
          <div class="figures">${count.format(tokens)}<small>${usd.format(costUSD)}</small></div>
          <div class="bar"><i style="width: ${share}%"></i></div>
        </li>`;
      })}
    </ol>
    ${sum('tokens') > 0 ? '' : html`<p class="muted">No usage yet.</p>`}
  </section>`;
}

// The tabs are radio buttons, so switching needs no script.
const BOARD_CSS = `
.group { font-size: 24px; margin: 22px 0 14px; }
.tabs { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
.tabs input { position: absolute; opacity: 0; pointer-events: none; }
.tabs label { display: inline-flex; align-items: center; padding: 4px 12px; border-radius: 6px; color: var(--muted); font-size: 11px; cursor: pointer; }
.tabs input:checked + label { background: var(--active); color: var(--text); }
.tabs input:focus-visible + label { outline: 2px solid var(--blue); }
section { display: none; margin-top: 22px; }
h2 { font-weight: 400; }
.total { font: 700 40px/1.15 "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; margin: 8px 0 2px; }
.breakdown { display: flex; flex-wrap: wrap; gap: 2px 18px; list-style: none; margin-top: 12px; color: var(--muted); font-size: 11px; }
.breakdown b { color: var(--text); font-weight: 400; margin-left: 4px; font-variant-numeric: tabular-nums; }
.members { list-style: none; margin-top: 10px; }
.members li { display: grid; grid-template-columns: 20px 1fr auto; gap: 2px 8px; padding: 12px 0; border-bottom: 1px solid var(--divider); }
.who { min-width: 0; overflow-wrap: anywhere; }
.figures { text-align: right; font-variant-numeric: tabular-nums; }
small { display: block; color: var(--muted); font-size: 11px; }
.bar { grid-column: 1 / -1; height: 6px; margin-top: 4px; border-radius: 3px; background: var(--track); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; background: var(--blue); }
.members li:first-child .bar i { background: var(--violet); }
@media (pointer: coarse) {
  .tabs label { min-height: 44px; padding: 4px 14px; }
  .app-link { display: inline-block; padding: 12px 0; }
}
/* A browser too old for :has() shows every period, one under the other. */
@supports not selector(:has(a)) { section { display: block; } }
${RANGES.map(
  ({ key }) => `main:has(#pick-${key}:checked) #${key} { display: block; }`,
).join('\n')}
`;

export function boardPage(board, now = Date.now()) {
  return page(
    `${board.groupName} - Token Arena`,
    html`<div class="brand">${logo}<span class="label">TOKEN ARENA</span></div>
      <h1 class="group">${board.groupName}</h1>
      <div class="tabs" role="radiogroup" aria-label="Period">
        ${RANGES.map(
          (r, i) => html`<input type="radio" name="period" id="pick-${r.key}" aria-label="${r.label}" ${i === 0 ? 'checked' : ''} /><label for="pick-${r.key}">${r.tab}</label>`,
        )}
      </div>
      ${RANGES.map((r) => panel(board, r, now))}
      <p class="note">Tokens include input, output and cache. Cost is an estimate. Days follow ${board.timezone}, today is ${board.today}.</p>
      <p class="note"><a class="app-link" href="${DOWNLOAD_URL}">Get the Windows app</a></p>`,
    BOARD_CSS,
  );
}
