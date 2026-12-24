// What the board needs of one member, small enough to read for a whole group
// at once:
//   at     newest sync, or null
//   days   {date: {tool: [tokens, fresh, costUSD]}}, the recent days
//   older  {tool: [tokens, fresh, costUSD]}, everything before them
//   run    {end, days}: the newest unbroken run of days with usage
//   computers  [{name, at, days, older}], only with several: the same figures
//              per computer, under the one key `all` instead of each tool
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
  const seen = new Map();
  let at = null;
  const computers = [];
  for (const [i, { synced, ...stored }] of slots.entries()) {
    if (synced && (!at || synced.at > at)) at = synced.at;
    const own = { name: synced?.name ?? `Computer ${i + 1}`, at: synced?.at ?? null, days: dictionary(), older: dictionary() };
    if (synced) computers.push(own);
    for (const [field, rows] of Object.entries(stored)) {
      const date = field.slice(0, 10);
      const tool = field.slice(11);
      const f = figures(rows);
      const ownPlace = date < recent ? own.older : (own.days[date] ??= dictionary());
      const place = date < recent ? older : (days[date] ??= dictionary());
      // The same day with the same counts on two computers is one log, copied or
      // synced by the tool itself. Its cost is the larger one: $0 only means that
      // one of them could not download the prices.
      const same = JSON.stringify([field, rows.map(({ costUSD: _, ...r }) => Object.entries(r).sort().join()).sort()]);
      const known = seen.get(same);
      if (f[0] > 0 && known !== undefined) {
        if (f[2] > known) {
          add(place, tool, [0, 0, f[2] - known]);
          add(ownPlace, 'all', [0, 0, f[2] - known]);
          seen.set(same, f[2]);
        }
        continue;
      }
      seen.set(same, f[2]);
      if (f[0] > 0) active.add(date);
      add(place, tool, f);
      add(ownPlace, 'all', f);
    }
  }
  let end = [...active].filter((date) => date <= today).sort().pop() ?? null;
  let length = 0;
  for (let date = end; date && active.has(date); date = addDays(date, -1)) length += 1;
  return { at, days, older, run: { end, days: length }, ...(computers.length > 1 && { computers }) };
}
