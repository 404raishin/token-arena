// What the board needs of one member, small enough to read for a whole group
// at once:
//   at     newest sync, or null
//   days   {date: {tool: [tokens, fresh, costUSD, unpriced]}}, the recent days
//   older  {tool: [tokens, fresh, costUSD, unpriced]}, everything before them
//   run    {end, days}: the newest unbroken run of days with usage
// `unpriced` counts tokens whose price is unknown, so the cost lacks them.
// Summaries written before 0.4.0 have only the first three.
import { addDays } from './dates.js';
import { rowTokens } from './validate.js';

// The board looks back 31 days: "this month" on the 31st. One more covers a
// summary read after midnight.
const RECENT_DAYS = 32;

const add = (into, tool, figures) => {
  const sum = (into[tool] ??= [0, 0, 0, 0]);
  figures.forEach((n, i) => (sum[i] += n));
};

// These cost nothing: their $0 is right.
const FREE = /[-:]free$|\.gguf$/i;

const figures = (rows) => {
  const sum = [0, 0, 0, 0];
  for (const r of rows) {
    const tokens = rowTokens(r);
    sum[0] += tokens;
    sum[1] += r.inputTokens + r.outputTokens;
    sum[2] += r.costUSD;
    if (r.costUSD === 0 && !FREE.test(r.model)) sum[3] += tokens;
  }
  return sum;
};

// Null prototypes: a tool may be called "constructor".
const dictionary = () => Object.create(null);

// `slots`: the stored usage of each of the member's computers.
export function summarize(slots, today) {
  const recent = addDays(today, 1 - RECENT_DAYS);
  const days = dictionary();
  const older = dictionary();
  const active = new Set();
  const seen = new Map();
  let at = null;
  for (const { synced, ...stored } of slots) {
    if (synced && (!at || synced.at > at)) at = synced.at;
    for (const [field, rows] of Object.entries(stored)) {
      const date = field.slice(0, 10);
      const tool = field.slice(11);
      const f = figures(rows);
      const place = date < recent ? older : (days[date] ??= dictionary());
      // The same day with the same counts on two computers is one log, copied or
      // synced by the tool itself. Its cost is the larger one: $0 only means that
      // one of them could not download the prices.
      const same = JSON.stringify([field, rows.map(({ costUSD: _, ...r }) => Object.entries(r).sort().join()).sort()]);
      const known = seen.get(same);
      if (f[0] > 0 && known) {
        if (f[2] > known[2]) {
          add(place, tool, [0, 0, f[2] - known[2], f[3] - known[3]]);
          seen.set(same, f);
        }
        continue;
      }
      seen.set(same, f);
      if (f[0] > 0) active.add(date);
      add(place, tool, f);
    }
  }
  let end = [...active].filter((date) => date <= today).sort().pop() ?? null;
  let length = 0;
  for (let date = end; date && active.has(date); date = addDays(date, -1)) length += 1;
  return { at, days, older, run: { end, days: length } };
}
