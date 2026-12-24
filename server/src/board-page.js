// The web board. No scripts: the periods are radio buttons, the ranking is a link.
import { html } from 'hono/html';
import { byMetric, METRICS, RANGES, toolLabel } from './board.js';
import { page } from './pages.js';
import { addDays } from './dates.js';
import { DOWNLOAD_URL } from './release.js';

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const count = new Intl.NumberFormat('en-US');

// "$3.60" and "$3.7M": compact money only where it is shorter.
const shortUsd = { format: (n) => (n < 1000 ? usd : compactUsd).format(n) };

// How each way to rank is named and written.
const RANK = {
  tokens: { name: 'TOKENS', full: count, short: compact },
  fresh: { name: 'NO CACHE', full: count, short: compact },
  costUSD: { name: 'COST', full: usd, short: shortUsd },
};

// Places in a member's 30 day history, whose last entry is today.
const TODAY = 29;
const YESTERDAY = 28;

const add = (numbers) => numbers.reduce((a, b) => a + b, 0);

// A member's figure for each of the last 30 days, all tools together.
function daily(member, by) {
  const days = Array(30).fill(0);
  for (const tool of Object.values(member.history ?? {})) tool[by].forEach((n, i) => (days[i] += n));
  return days;
}

// The last 7 days against the 7 before, or nothing when there is nothing to compare with.
function change(days) {
  const before = add(days.slice(16, 23));
  if (!before) return '';
  // `|| 0`: a tiny drop rounds to -0, which would read "-0%".
  const percent = Math.round((add(days.slice(23)) / before - 1) * 100) || 0;
  return `${percent > 0 ? '+' : ''}${count.format(percent)}% vs the 7 days before`;
}

function ago(at, now) {
  if (!at) return 'not synced yet';
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return 'synced just now';
  if (minutes < 60) return `synced ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `synced ${hours} h ago` : `synced ${Math.floor(hours / 24)} d ago`;
}

// Tools with usage in the range, biggest first.
const byTool = (entries, by) =>
  Object.entries(
    entries.reduce((sum, totals) => {
      for (const [id, t] of Object.entries(totals.tools)) sum[id] = (sum[id] ?? 0) + t[by];
      return sum;
    }, Object.create(null)),
  )
    .filter(([, figure]) => figure > 0)
    .sort((a, b) => b[1] - a[1]);

// One path per member: it is repeated in every period.
function sparkline(days, format) {
  const top = Math.max(...days);
  if (!top) return '';
  const points = days.map((n, i) => `${i} ${Math.round(200 - (n / top) * 200) / 10}`);
  return html`<svg class="spark" viewBox="0 -1 29 22" preserveAspectRatio="none" role="img" aria-label="Last 30 days, best day ${format.format(top)}"><path d="M${points.join('L')}" /></svg>`;
}

// The second figure beside the one ranked by, as in the app.
const other = (totals, by, short) =>
  by === 'costUSD'
    ? `${(short ? compact : count).format(totals.tokens)} tokens`
    : (short ? shortUsd : usd).format(totals.costUSD);

function panel(board, range, by, now) {
  const { name, full, short } = RANK[by];
  const ranked = [...board.members].sort(byMetric((m) => m[range.key][by]));
  const all = ranked.map((m) => m[range.key]);
  const sum = (key) => add(all.map((t) => t[key]));
  const top = ranked[0]?.[range.key][by] || 0;
  const days = new Map(ranked.map((m) => [m, daily(m, by)]));
  const group = Array.from({ length: 30 }, (_, i) => add([...days.values()].map((d) => d[i])));
  const winner = [...ranked].sort(byMetric((m) => days.get(m)[YESTERDAY]))[0];
  const compare = (d) => {
    if (range.key === 'today') return `yesterday ${short.format(d[YESTERDAY])}`;
    return range.key === 'week' ? change(d) : '';
  };

  return html`<section class="period" id="${range.key}">
    <nav class="rank" aria-label="Rank by">
      ${METRICS.map(
        (metric) => html`<a href="?by=${metric}&period=${range.key}" ${metric === by ? html`aria-current="true"` : ''}>${RANK[metric].name}</a>`,
      )}
    </nav>
    <h2 class="label">${range.label.toUpperCase()} · ${name}</h2>
    <div class="total">${full.format(sum(by))}</div>
    <div class="muted">${other({ tokens: sum('tokens'), costUSD: sum('costUSD') }, by)}</div>
    ${range.key === 'today' ? html`<div class="muted">Yesterday: ${full.format(group[YESTERDAY])}</div>` : ''}
    ${range.key === 'week' && change(group) ? html`<div class="muted">${change(group)}</div>` : ''}
    ${range.key === 'today' && group[YESTERDAY] > 0
      ? html`<p class="winner">Yesterday's winner: <b>${winner.name}</b> · ${full.format(days.get(winner)[YESTERDAY])}</p>`
      : ''}
    <ul class="breakdown" aria-label="By tool">
      ${byTool(all, by).map(([id, figure]) => html`<li>${toolLabel(id)} <b>${short.format(figure)}</b></li>`)}
    </ul>
    <ol class="members">
      ${ranked.map((m, i) => {
        const totals = m[range.key];
        const share = top ? ((totals[by] / top) * 100).toFixed(2) : 0;
        const note = compare(days.get(m));
        return html`<li>
          <span class="muted">${i + 1}</span>
          <div class="who">${m.name}<small>${ago(m.syncedAt, now)}${m.streak >= 2 ? html` · <span class="nowrap">${m.streak}-day streak</span>` : ''}</small></div>
          <div class="figures">${full.format(totals[by])}<small>${other(totals, by, true)}</small>${note ? html`<small>${note}</small>` : ''}</div>
          <div class="bar" aria-hidden="true"><i style="width: ${share}%"></i></div>
          ${sparkline(days.get(m), short)}
          ${m.computers
            ? html`<ul class="computers" aria-label="Computers of ${m.name}">
                ${[...m.computers].sort(byMetric((c) => c[range.key][by])).map(
                  (c) => html`<li><span>${c.name} · ${ago(c.syncedAt, now)}</span><b>${short.format(c[range.key][by])}</b></li>`,
                )}
              </ul>`
            : ''}
        </li>`;
      })}
    </ol>
    ${ranked.length ? '' : html`<p class="muted">No members yet.</p>`}
    ${sum('tokens') > 0 ? '' : html`<p class="muted">No usage yet.</p>`}
  </section>`;
}

// The group's last 30 days, in words and in bars.
function chart(board, by) {
  const { name, full } = RANK[by];
  const members = board.members.map((m) => daily(m, by));
  const days = Array.from({ length: 30 }, (_, i) => add(members.map((d) => d[i])));
  const top = Math.max(...days);
  const date = (i) => addDays(board.today, i - TODAY);
  return html`<figure class="chart">
    <figcaption>
      <h2 class="label">GROUP, LAST 30 DAYS · ${name}</h2>
      <p class="muted">${top
        ? html`${full.format(add(days))} in 30 days. Best day <span class="nowrap">${date(days.indexOf(top))}</span> with ${full.format(top)}. Today ${full.format(days[TODAY])}.`
        : 'No usage in the last 30 days.'}</p>
    </figcaption>
    ${top
      ? html`<svg viewBox="0 0 300 60" preserveAspectRatio="none" aria-hidden="true">
            ${days.map((n, i) => {
              const height = n ? Math.max(1, Math.round((n / top) * 600) / 10) : 0;
              return html`<rect x="${i * 10 + 1}" y="${Math.round((60 - height) * 10) / 10}" width="8" height="${height}" />`;
            })}
          </svg>
          <div class="axis" aria-hidden="true"><span>${date(0)}</span><span>today</span></div>`
      : ''}
  </figure>`;
}

const shown = RANGES.map(({ key }) => [`main:has(#pick-${key}:checked)`, key]);

// The tabs are radio buttons, so switching needs no script.
const BOARD_CSS = `
.group { font-size: 24px; margin: 22px 0 14px; }
.tabs { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
.tabs input { position: absolute; opacity: 0; pointer-events: none; }
.tabs label { display: inline-flex; align-items: center; justify-content: center; padding: 4px 12px; border-radius: 6px; color: var(--muted); font-size: 11px; cursor: pointer; }
.tabs input:focus-visible + label { outline: 2px solid var(--blue); }
.period { display: none; margin-top: 14px; }
.rank { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 14px; }
.rank a { display: inline-flex; align-items: center; justify-content: center; padding: 3px 10px; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 11px; text-decoration: none; }
.rank a[aria-current] { background: var(--active); color: var(--text); }
h2.label { font-weight: 400; }
.total { font: 700 clamp(26px, 9vw, 40px)/1.15 "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; margin: 8px 0 2px; }
.winner { margin-top: 8px; }
.breakdown { display: flex; flex-wrap: wrap; gap: 2px 18px; list-style: none; margin-top: 12px; color: var(--muted); font-size: 11px; }
.breakdown b { color: var(--text); font-weight: 400; margin-left: 4px; font-variant-numeric: tabular-nums; }
.members { list-style: none; margin-top: 10px; }
.members > li { display: grid; grid-template-columns: 20px minmax(0, 1fr) fit-content(58%); gap: 2px 8px; padding: 12px 0; border-bottom: 1px solid var(--divider); break-inside: avoid; }
.figures { text-align: right; font-variant-numeric: tabular-nums; }
small { display: block; color: var(--muted); font-size: 11px; }
.nowrap { white-space: nowrap; }
.bar { grid-column: 1 / -1; height: 6px; margin-top: 4px; border-radius: 3px; background: var(--track); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; background: var(--blue); }
.members > li:first-child .bar i { background: var(--violet); }
.spark { grid-column: 1 / -1; display: block; width: 100%; height: 18px; margin-top: 4px; }
.spark path { fill: none; stroke: var(--muted); stroke-width: 1; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.computers { grid-column: 2 / -1; list-style: none; margin-top: 4px; color: var(--muted); font-size: 11px; }
.computers li { display: flex; justify-content: space-between; gap: 8px; }
.computers b { flex: none; color: var(--text); font-weight: 400; font-variant-numeric: tabular-nums; }
.chart { margin-top: 26px; break-inside: avoid; }
.chart svg { display: block; width: 100%; height: 72px; margin-top: 10px; border-bottom: 1px solid var(--line); }
.chart rect { fill: var(--blue); }
.chart rect:last-child { fill: var(--violet); }
.axis { display: flex; justify-content: space-between; color: var(--muted); font-size: 11px; margin-top: 4px; }
${shown.map(([when, key]) => `${when} #${key}`).join(',\n')} { display: block; }
${shown.map(([when, key]) => `${when} label[for="pick-${key}"]`).join(',\n')} { background: var(--active); color: var(--text); }
/* A browser too old for :has() shows every period, one under the other. */
@supports not selector(:has(a)) { .period { display: block; } }
@media (pointer: coarse) {
  .tabs label, .rank a { min-height: 44px; min-width: 44px; padding: 4px 14px; }
}
@media (forced-colors: active) {
  .bar { border: 1px solid CanvasText; height: 8px; }
  .bar i, .members > li:first-child .bar i { forced-color-adjust: none; background: CanvasText; }
  .spark path { stroke: CanvasText; }
  .chart rect, .chart rect:last-child { fill: CanvasText; }
  .rank a[aria-current] { forced-color-adjust: none; background: Highlight; border-color: Highlight; color: HighlightText; }
  ${shown.map(([when, key]) => `${when} label[for="pick-${key}"]`).join(',\n')} { forced-color-adjust: none; background: Highlight; color: HighlightText; }
}
@media print {
  .tabs, .rank { display: none; }
  .period { display: block !important; margin-top: 22px; }
}
`;

export function boardPage(board, { by = 'tokens', period = 'today', now = Date.now() } = {}) {
  return page(
    `${board.groupName} - Token Arena`,
    html`<h1 class="group">${board.groupName}</h1>
      <div class="tabs" role="radiogroup" aria-label="Period">
        ${RANGES.map(
          // The ranking links carry the period over.
          (r) => html`<input type="radio" name="period" id="pick-${r.key}" aria-label="${r.label}" autocomplete="off" ${r.key === period ? 'checked' : ''} /><label for="pick-${r.key}">${r.tab}</label>`,
        )}
      </div>
      ${RANGES.map((r) => panel(board, r, by, now))}
      ${chart(board, by)}
      <p class="note">Tokens include input, output and cache; "no cache" counts input and output only. Cost is an estimate. Days follow ${board.timezone}, today is <span class="nowrap">${board.today}</span>.</p>
      <p class="note"><a class="link" href="${DOWNLOAD_URL}">Get the Windows app</a></p>`,
    BOARD_CSS,
    { description: 'A token usage leaderboard for friends.' },
  );
}
