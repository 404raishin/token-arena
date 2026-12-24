// What the app's Stats screen shows: models, records and a year of days. It
// takes every stored row of a group, so it is kept for a while, see store.js.
import { rangeOf, RANGES } from './board.js';
import { addDays, mondayOf } from './dates.js';
import { figures, merge } from './summary.js';

// Whole weeks, the last one is this week.
const WEEKS = 53;
// Per member and period. Nobody reads further, and made-up names stay few.
const MAX_MODELS = 30;

export const firstDay = (today) => addDays(mondayOf(today), -7 * (WEEKS - 1));

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

// One member's part:
//   models   {period: [[tool, model, tokens, fresh, costUSD, unpriced], ...]}
//   year     tokens of each day since firstDay()
//   best     {date, tokens}, the day with the most, or null
//   streak   {days, end}, the longest run of days with usage, or null
//   active   how many days have usage
export function memberStats(slots, today) {
  const entries = merge(slots).filter(({ date }) => date <= today);

  const models = {};
  for (const range of RANGES) {
    const [from, to] = rangeOf(range, today);
    const found = new Map();
    for (const { date, tool, rows } of entries) {
      if (date > to || (from && date < from)) continue;
      for (const row of rows) {
        const key = JSON.stringify([tool, row.model]);
        const known = found.get(key) ?? found.set(key, [0, 0, 0, 0]).get(key);
        figures([row]).forEach((n, i) => (known[i] += n));
      }
    }
    models[range.key] = [...found]
      .filter(([, sum]) => sum[0] > 0)
      .sort((a, b) => b[1][0] - a[1][0])
      .slice(0, MAX_MODELS)
      .map(([key, [tokens, fresh, cost, unpriced]]) => [...JSON.parse(key), tokens, fresh, Math.round(cost * 1e4) / 1e4, unpriced]);
  }

  const days = new Map();
  for (const { date, sum } of entries) if (sum[0] > 0) days.set(date, (days.get(date) ?? 0) + sum[0]);

  const first = firstDay(today);
  const year = Array(daysBetween(first, today) + 1).fill(0);
  let best = null;
  let streak = null;
  let run = 0;
  let last = '';
  for (const [date, tokens] of [...days].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (date >= first) year[daysBetween(first, date)] = tokens;
    if (!best || tokens > best.tokens) best = { date, tokens };
    run = last && addDays(last, 1) === date ? run + 1 : 1;
    last = date;
    if (!streak || run > streak.days) streak = { days: run, end: date };
  }
  return { models, year, best, streak, active: days.size };
}
