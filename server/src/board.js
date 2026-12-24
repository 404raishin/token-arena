// Turns stored summaries into the board, the JSON the apps and the page draw.
import { addDays, todayIn } from './dates.js';
import { APP_VERSION } from './release.js';

export const RANGES = [
  { key: 'today', tab: 'TODAY', label: 'Today', days: 1 },
  { key: 'week', tab: '7D', label: 'Last 7 days', days: 7 },
  { key: 'month', tab: '30D', label: 'Last 30 days', days: 30 },
  { key: 'total', tab: 'TOTAL', label: 'All time', days: null },
];

// Ways to rank: every token, tokens without cache reads and writes, or cost.
export const METRICS = ['tokens', 'fresh', 'costUSD'];

const HISTORY_DAYS = 30;

const LABELS = new Map(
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
const empty = () => ({ tokens: 0, fresh: 0, costUSD: 0 });
const add = (into, figures) => METRICS.forEach((key, i) => (into[key] += figures[i]));

function totals(summary, since, today) {
  const sum = { ...empty(), tools: dictionary() };
  const count = (tools) => {
    for (const [tool, figures] of Object.entries(tools)) {
      add(sum, figures);
      add((sum.tools[tool] ??= empty()), figures);
    }
  };
  if (!since) count(summary.older);
  for (const [date, tools] of Object.entries(summary.days)) {
    if (date <= today && (!since || date >= since)) count(tools);
  }
  return sum;
}

// {tool: {metric: [oldest day, ..., today]}}, only tools used in that time.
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

const ranges = (summary, today) =>
  RANGES.map((r) => [r.key, totals(summary, r.days && addDays(today, 1 - r.days), today)]);

// A member's computers, in the order they joined. Together they make the
// member's own figures: a copied log counts for the first one that has it.
const computers = (summary, today) =>
  summary.computers?.map((computer) => ({
    name: computer.name,
    syncedAt: computer.at,
    ...Object.fromEntries(ranges(computer, today).map(([key, { tools: _, ...figures }]) => [key, figures])),
  }));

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
    // Display names, so the app does not keep its own list.
    labels: Object.fromEntries([...tools].map((id) => [id, toolLabel(id)])),
    members: members.map(({ name, summary }) => ({
      name,
      syncedAt: summary.at,
      streak: streak(summary, today),
      ...Object.fromEntries(ranges(summary, today)),
      history: history(summary, today),
      // Missing with one computer, and until the first sync after an upgrade.
      ...(summary.computers && { computers: computers(summary, today) }),
    })),
  };
}

// Highest first. Equal figures go by name, the same way in the app.
export const byMetric = (figure) => (a, b) => figure(b) - figure(a) || (a.name < b.name ? -1 : 1);
