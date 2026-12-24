// Turns stored summaries into the board, the JSON the apps and the page draw.
import { addDays, mondayOf, todayIn } from './dates.js';
import { APP_NOTES, APP_VERSION } from './release.js';

// `from`: the first day, none for all time. The last day is today, unless `to`
// says otherwise. Apps before 0.4.0 know `week` and `month` as 7 and 30 days.
export const RANGES = [
  { key: 'today', tab: 'TODAY', label: 'Today', from: (today) => today },
  { key: 'yesterday', tab: 'YDAY', label: 'Yesterday', from: (today) => addDays(today, -1), to: (today) => addDays(today, -1) },
  { key: 'thisWeek', tab: 'WEEK', label: 'This week, since Monday', from: mondayOf },
  { key: 'week', tab: '7D', label: 'Last 7 days', from: (today) => addDays(today, -6) },
  { key: 'thisMonth', tab: 'MONTH', label: 'This month', from: (today) => `${today.slice(0, 8)}01` },
  { key: 'month', tab: '30D', label: 'Last 30 days', from: (today) => addDays(today, -29) },
  { key: 'total', tab: 'TOTAL', label: 'All time' },
];

// [first day or undefined, last day]
export const rangeOf = (range, today) => [range.from?.(today), range.to?.(today) ?? today];

// Ways to rank: every token, tokens without cache reads and writes, or cost.
export const METRICS = ['tokens', 'fresh', 'costUSD'];
// What is counted, in the order of a summary's figures.
const FIGURES = [...METRICS, 'unpriced'];

const HISTORY_DAYS = 30;

export const LABELS = new Map(
  Object.entries({
    amp: 'Amp',
    antigravity: 'Antigravity',
    claude: 'Claude Code',
    cline: 'Cline',
    codebuff: 'Codebuff',
    codex: 'Codex',
    copilot: 'GitHub Copilot',
    droid: 'Droid',
    dsh: 'DeepSeek Harness',
    gemini: 'Gemini CLI',
    goose: 'Goose',
    grok: 'Grok Build',
    hermes: 'Hermes',
    kilo: 'Kilo',
    kimi: 'Kimi',
    openclaw: 'OpenClaw',
    opencode: 'OpenCode',
    pi: 'pi-agent',
    qwen: 'Qwen',
    zcode: 'ZCode',
  }),
);
export const toolLabel = (id) => LABELS.get(id) ?? id;

const dictionary = () => Object.create(null);
const empty = () => ({ tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 });
const add = (into, figures) => FIGURES.forEach((key, i) => (into[key] += figures[i] ?? 0));

function totals(summary, from, to) {
  const sum = { ...empty(), tools: dictionary() };
  const count = (tools) => {
    for (const [tool, figures] of Object.entries(tools)) {
      add(sum, figures);
      add((sum.tools[tool] ??= empty()), figures);
    }
  };
  if (!from) count(summary.older);
  for (const [date, tools] of Object.entries(summary.days)) {
    if (date <= to && (!from || date >= from)) count(tools);
  }
  return sum;
}

// {tool: {figure: [oldest day, ..., today]}}, only tools used in that time.
function history(summary, today) {
  const result = dictionary();
  for (let i = 0; i < HISTORY_DAYS; i += 1) {
    const tools = summary.days[addDays(today, i + 1 - HISTORY_DAYS)] ?? {};
    for (const [tool, figures] of Object.entries(tools)) {
      if (!figures[0]) continue;
      result[tool] ??= Object.fromEntries(METRICS.map((key) => [key, Array(HISTORY_DAYS).fill(0)]));
      METRICS.forEach((key, k) => {
        result[tool][key][i] = key === 'costUSD' ? Math.round(figures[k] * 1e4) / 1e4 : figures[k];
      });
      // Most tools have prices for everything, and the board is read often.
      if (figures[3]) (result[tool].unpriced ??= Array(HISTORY_DAYS).fill(0))[i] = figures[3];
    }
  }
  return result;
}

// Days in a row with usage. The run still counts while today has none yet. The
// summary may be older than today, or hold a day that was still to come.
function streak({ days, run }, today) {
  const used = (date) => Object.values(days[date] ?? {}).some(([tokens]) => tokens > 0);
  let date = used(today) ? today : addDays(today, -1);
  let count = 0;
  while (date !== run.end && used(date)) {
    count += 1;
    date = addDays(date, -1);
  }
  return date === run.end ? count + run.days : count;
}

// `members`: [{name, summary}]
export function buildBoard(group, members, now = new Date()) {
  const today = todayIn(group.timezone, now);
  const tools = new Set(
    members.flatMap(({ summary }) => [summary.older, ...Object.values(summary.days)].flatMap(Object.keys)),
  );
  return {
    groupName: group.name,
    timezone: group.timezone,
    today,
    appVersion: APP_VERSION,
    appNotes: APP_NOTES,
    // Display names, so the app does not keep its own list.
    labels: Object.fromEntries([...tools].map((id) => [id, toolLabel(id)])),
    members: members.map(({ name, summary }) => ({
      name,
      syncedAt: summary.at,
      streak: streak(summary, today),
      ...Object.fromEntries(
        RANGES.map((r) => [r.key, totals(summary, ...rangeOf(r, today))]),
      ),
      history: history(summary, today),
    })),
  };
}

// Whether a cost lacks enough to say so. A few stray tokens do not count.
export const isPartial = ({ tokens, unpriced }) => unpriced > 0 && unpriced >= tokens / 100;

// Highest first. Equal figures go by name, the same way in the app.
export const byMetric = (figure) => (a, b) => figure(b) - figure(a) || (a.name < b.name ? -1 : 1);
