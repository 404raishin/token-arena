import { html } from 'hono/html';
import { addDays, todayIn } from './dates.js';

export const RANGES = [
  { key: 'today', label: 'Today', days: 1 },
  { key: 'week', label: 'Last 7 days', days: 7 },
  { key: 'month', label: 'Last 30 days', days: 30 },
];

export function buildBoard(group, members, now = new Date()) {
  const today = todayIn(group.timezone, now);
  const totals = (days, span) => {
    const since = addDays(today, 1 - span);
    let tokens = 0;
    let costUSD = 0;
    for (const [field, rows] of Object.entries(days)) {
      const date = field.slice(0, 10);
      if (date < since || date > today) continue;
      for (const r of rows) {
        tokens += r.inputTokens + r.outputTokens + r.cacheCreationTokens + r.cacheReadTokens;
        costUSD += r.costUSD;
      }
    }
    return { tokens, costUSD };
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

function table(board, range) {
  const ranked = [...board.members].sort((a, b) => b[range.key].tokens - a[range.key].tokens);
  return html`<section id="${range.key}">
    <h2>${range.label}</h2>
    <table>
      <thead>
        <tr><th>#</th><th>Name</th><th class="n">Tokens</th><th class="n">Est. cost</th></tr>
      </thead>
      <tbody>
        ${ranked.map(
          (m, i) => html`<tr>
            <td>${i + 1}</td>
            <td class="name">${m.name}</td>
            <td class="n" title="${m[range.key].tokens.toLocaleString('en-US')}">${compact.format(m[range.key].tokens)}</td>
            <td class="n">${usd.format(m[range.key].costUSD)}</td>
          </tr>`,
        )}
      </tbody>
    </table>
  </section>`;
}

export function boardPage(board) {
  const synced = (m) => (m.syncedAt ? `${m.syncedAt.slice(0, 16).replace('T', ' ')} UTC` : 'never');
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>${board.groupName} - token-arena</title>
        <style>
          :root { color-scheme: light dark; --muted: #6b7280; --line: #8884; }
          body { font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 2rem auto; padding: 0 1rem; }
          h1 { margin-bottom: 0; font-size: 1.6rem; }
          h2 { margin: 2rem 0 0.5rem; font-size: 1.1rem; }
          p, th, li { color: var(--muted); }
          p { margin: 0.25rem 0; }
          table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
          th, td { padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--line); text-align: left; }
          th { font-size: 0.85rem; font-weight: 500; }
          .n { text-align: right; }
          .name { overflow-wrap: anywhere; }
          footer { margin-top: 2rem; font-size: 0.85rem; }
          ul { padding-left: 1.2rem; }
        </style>
      </head>
      <body>
        <h1>${board.groupName}</h1>
        <p>${board.today} (${board.timezone})</p>
        ${RANGES.map((r) => table(board, r))}
        <footer>
          <p>Tokens include input, output and cache. Cost is an estimate. Last sync:</p>
          <ul>
            ${board.members.map((m) => html`<li>${m.name}: ${synced(m)}</li>`)}
          </ul>
        </footer>
      </body>
    </html>`;
}
