// What the board needs of one member, small enough to read for a whole group
// at once:
//   at     newest sync, or null
//   days   {date: {tool: [tokens, fresh, costUSD]}}, the recent days
//   older  {tool: [tokens, fresh, costUSD]}, everything before them
//   run    {end, days}: the newest unbroken run of days with usage
import { addDays } from './dates.js';
import { rowTokens } from './validate.js';

// The board looks back 30 days. Two more cover a summary read after midnight.
const RECENT_DAYS = 32;

const add = (into, tool, figures) => {
  const sum = (into[tool] ??= [0, 0, 0]);
  figures.forEach((n, i) => (sum[i] += n));
};

const figures = (rows) =>
  rows.reduce(
    ([tokens, fresh, cost], r) => [tokens + rowTokens(r), fresh + r.inputTokens + r.outputTokens, cost + r.costUSD],
    [0, 0, 0],
  );

// Null prototypes: a tool may be called "constructor".
const dictionary = () => Object.create(null);

// `slots`: the stored usage of each of the member's computers.
export function summarize(slots, today) {
  const recent = addDays(today, 1 - RECENT_DAYS);
  const days = dictionary();
  const older = dictionary();
  const active = new Set();
  const seen = new Set();
  let at = null;
  for (const { synced, ...stored } of slots) {
    if (synced && (!at || synced.at > at)) at = synced.at;
    for (const [field, rows] of Object.entries(stored)) {
      const date = field.slice(0, 10);
      const tool = field.slice(11);
      const f = figures(rows);
      // The same day with the same figures on two computers is one log, copied
      // or synced by the tool itself.
      const same = `${field}:${f[0]}:${f[1]}`;
      if (f[0] > 0 && seen.has(same)) continue;
      seen.add(same);
      if (f[0] > 0) active.add(date);
      add(date < recent ? older : (days[date] ??= dictionary()), tool, f);
    }
  }
  let end = [...active].filter((date) => date <= today).sort().pop() ?? null;
  let length = 0;
  for (let date = end; date && active.has(date); date = addDays(date, -1)) length += 1;
  return { at, days, older, run: { end, days: length } };
}
