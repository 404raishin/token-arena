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
  return {
    groupName: group.name,
    timezone: group.timezone,
    today,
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
    <h2 class="label">${board.groupName.toUpperCase()} · ${range.label.toUpperCase()}</h2>
    <div class="total">${count.format(sum('tokens'))}</div>
    <div class="muted">${usd.format(sum('costUSD'))}</div>
    <div class="chips">
      ${byTool(all).map(([id, tokens]) => html`<span class="chip">${toolLabel(id)} <b>${compact.format(tokens)}</b></span>`)}
    </div>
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
.pick { position: absolute; opacity: 0; pointer-events: none; }
header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
header h1 { display: flex; align-items: center; gap: 10px; margin: 0; font: inherit; }
nav { display: flex; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
nav label { padding: 4px 11px; border-radius: 6px; color: var(--muted); font-size: 11px; cursor: pointer; }
section { display: none; margin-top: 26px; }
h2 { font-weight: 400; overflow-wrap: anywhere; }
.total { font: 700 40px/1.15 "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; margin: 8px 0 2px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 14px; }
.chip { padding: 3px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel); font-size: 11px; }
.chip b { color: var(--muted); font-weight: 400; margin-left: 4px; }
.members { list-style: none; margin-top: 10px; }
.members li { display: grid; grid-template-columns: 20px 1fr auto; gap: 2px 8px; padding: 12px 0; border-bottom: 1px solid var(--divider); }
.who { min-width: 0; overflow-wrap: anywhere; }
.figures { text-align: right; font-variant-numeric: tabular-nums; }
small { display: block; color: var(--muted); font-size: 11px; }
.bar { grid-column: 1 / -1; height: 6px; margin-top: 4px; border-radius: 3px; background: #1d1d1d; overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; background: var(--blue); }
.members li:first-child .bar i { background: var(--violet); }
${RANGES.map(
  ({ key }) => `#pick-${key}:checked ~ #${key} { display: block; }
#pick-${key}:checked ~ header label[for="pick-${key}"] { background: #2a2a2a; color: var(--text); }
#pick-${key}:focus-visible ~ header label[for="pick-${key}"] { outline: 2px solid var(--blue); }`,
).join('\n')}
`;

export function boardPage(board, now = Date.now()) {
  return page(
    `${board.groupName} - Token Arena`,
    html`${RANGES.map(
        (r, i) => html`<input class="pick" type="radio" name="period" id="pick-${r.key}" aria-label="${r.label}" ${i === 0 ? 'checked' : ''} />`,
      )}
      <header>
        <h1>${logo}<span class="label">TOKEN ARENA</span></h1>
        <nav>${RANGES.map((r) => html`<label for="pick-${r.key}">${r.tab}</label>`)}</nav>
      </header>
      ${RANGES.map((r) => panel(board, r, now))}
      <p class="note">Tokens include input, output and cache. Cost is an estimate. Days follow ${board.timezone}, today is ${board.today}.</p>
      <p class="note"><a href="${DOWNLOAD_URL}">Get the Windows app</a></p>`,
    BOARD_CSS,
  );
}
