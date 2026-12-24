// The window's rules without a window, so Node can test them (test/ui.test.js).

// Ways to rank. `fresh` is input plus output, without cache reads and writes.
export const METRICS = ['tokens', 'fresh', 'costUSD'];
export const HISTORY_DAYS = 30;
const YESTERDAY = HISTORY_DAYS - 2;
// What is counted. `unpriced`: tokens whose price is unknown, from 0.4.0 on.
const FIGURES = [...METRICS, 'unpriced'];

const total = (numbers) => numbers.reduce((sum, n) => sum + n, 0);

// The switched-off tools as saved in localStorage, whatever is in there.
export function savedTools(text) {
  try {
    const value = JSON.parse(text);
    return new Set(Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

// Servers before 0.3.0 do not send `fresh`.
export const hasFresh = (board) => !!board?.members.some((m) => Number.isFinite(m.total?.fresh));

// The saved way to rank, if this board can be ranked that way.
export function usableMetric(saved, board) {
  if (!METRICS.includes(saved)) return 'tokens';
  return saved === 'fresh' && board && !hasFresh(board) ? 'tokens' : saved;
}

// Servers before 0.4.0 send neither yesterday nor this week and month.
export const hasPeriod = (board, period) => !!board?.members.every((m) => m[period]);

// {tool: figures} of one member. A period is a name the server totals, or the
// number of a day in the 30 day history.
export function toolsOf(member, period) {
  if (typeof period === 'string') return member[period]?.tools ?? {};
  return Object.fromEntries(
    Object.entries(member.history ?? {})
      .map(([id, days]) => [id, Object.fromEntries(FIGURES.map((key) => [key, Number(days[key]?.[period]) || 0]))])
      .filter(([, figures]) => figures.tokens > 0),
  );
}

// One member's figures for a period, counting only the switched-on tools.
export function counted(member, period, hidden) {
  const sum = { tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 };
  for (const [id, figures] of Object.entries(toolsOf(member, period))) {
    if (hidden.has(id)) continue;
    for (const key of FIGURES) sum[key] += Number(figures[key]) || 0;
  }
  return sum;
}

// Whether a cost lacks enough to say so. The same rule as on the web board.
export const isPartial = ({ tokens, unpriced }) => unpriced > 0 && unpriced >= tokens / 100;

// The place of a date in the 30 day history, or -1.
export function dayIndex(board, date) {
  const ago = (Date.parse(board?.today) - Date.parse(date)) / 86_400_000;
  return ago >= 0 && ago < HISTORY_DAYS ? HISTORY_DAYS - 1 - ago : -1;
}

// What 30 days of figures say about someone.
export function habits(days) {
  const active = days.filter((n) => n > 0).length;
  const best = Math.max(...days);
  return { active, best, bestDay: days.indexOf(best), average: active ? total(days) / active : 0 };
}

// What is new in the offered version: short texts from the server.
export const newsOf = (board) =>
  (Array.isArray(board?.appNotes) ? board.appNotes : [])
    .filter((note) => typeof note === 'string' && note.trim())
    .slice(0, 8)
    .map((note) => note.slice(0, 160));

// The server tidies names up when joining, this computer keeps what was typed.
export const sameName = (typed, stored) =>
  typed.normalize('NFKC').replace(/ +/g, ' ').trim() === stored;

// Highest first, equal figures by name: the same order as on the web board.
export const ranked = (members, figure) =>
  [...members].sort((a, b) => figure(b) - figure(a) || (a.name < b.name ? -1 : 1));

// The last 30 days of one member, oldest first. Null from an older server.
export function series(member, by, hidden) {
  if (!member.history) return null;
  const days = Array(HISTORY_DAYS).fill(0);
  for (const [id, figures] of Object.entries(member.history)) {
    if (hidden.has(id)) continue;
    days.forEach((_, i) => (days[i] += Number(figures[by]?.[i]) || 0));
  }
  return days;
}

export function groupSeries(members, by, hidden) {
  const all = members.map((m) => series(m, by, hidden)).filter(Boolean);
  if (!all.length) return null;
  return all[0].map((_, i) => total(all.map((days) => days[i])));
}

export const yesterday = (days) => days[YESTERDAY];

// The last 7 days against the 7 before, in whole percent. Null without a base.
export function weekChange(days) {
  const now = total(days.slice(-7));
  const before = total(days.slice(-14, -7));
  return before > 0 ? Math.round((now / before - 1) * 100) : null;
}

// Who had the most on a day of the history, or null.
export function winner(members, by, hidden, day = YESTERDAY) {
  const figure = (m) => series(m, by, hidden)?.[day] ?? 0;
  const [first] = ranked(members, figure);
  return first && figure(first) > 0 ? first.name : null;
}

// Whether version `a` is newer than `b`. Anything but plain numbers is not.
export function newer(a, b) {
  const [x, y] = [a, b].map((v) => /^\d+\.\d+\.\d+$/.exec(v ?? '')?.[0].split('.').map(Number));
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

// Whether the group's day has moved on since the board was made.
export function isStale(board, now = new Date()) {
  if (!board?.today) return false;
  try {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: board.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return board.today < today;
  } catch {
    return false; // An unknown time zone.
  }
}

// `date` (YYYY-MM-DD) moved by `offset` days, as "Jun 3".
export function dayName(date, offset = 0) {
  const day = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return '';
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
}

// {kind: 'join' | 'device', host} or {problem}. Rust checks the link again.
export function parseLink(text) {
  const problem = 'Paste the whole link, like https://.../join#code';
  const [address, code, ...rest] = text.trim().split('#');
  if (rest.length || !/^[0-9a-f]{32}$/.test(code ?? '')) return { problem };
  let url;
  try {
    url = new URL(address);
  } catch {
    return { problem };
  }
  if (url.search) return { problem };
  if (url.username || url.password) return { problem: 'Do not use this link: it has a user name in it.' };
  const local = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { problem: 'The link must start with https' };
  }
  const kind = /\/(join|device)\/*$/.exec(url.pathname)?.[1];
  return kind ? { kind, host: url.host } : { problem };
}

// The tools the bundled ccusage reads. The board only names those in use.
export const TOOLS = {
  amp: 'Amp', antigravity: 'Antigravity', claude: 'Claude Code', cline: 'Cline', codebuff: 'Codebuff',
  codex: 'Codex', copilot: 'GitHub Copilot', droid: 'Droid', dsh: 'DeepSeek Harness', gemini: 'Gemini CLI',
  goose: 'Goose', grok: 'Grok Build', hermes: 'Hermes', kilo: 'Kilo', kimi: 'Kimi', openclaw: 'OpenClaw',
  opencode: 'OpenCode', pi: 'pi-agent', qwen: 'Qwen', zcode: 'ZCode',
};

// The Stats screen. `members` as the server's /api/stats sends them.

// [{model, figures, members: [{name, figures}]}], both highest first. One model
// used through several tools is one line.
export function rankModels(members, period, by, hidden) {
  const models = new Map();
  const add = (sum, figures) => FIGURES.forEach((key, i) => (sum[key] += Number(figures[i]) || 0));
  const empty = () => Object.fromEntries(FIGURES.map((key) => [key, 0]));
  for (const { name, models: periods } of members) {
    for (const [tool, model, ...figures] of periods?.[period] ?? []) {
      if (hidden.has(tool)) continue;
      const entry = models.get(model) ?? models.set(model, { model, figures: empty(), users: new Map() }).get(model);
      add(entry.figures, figures);
      add(entry.users.get(name) ?? entry.users.set(name, empty()).get(name), figures);
    }
  }
  return [...models.values()]
    .map(({ users, ...entry }) => ({
      ...entry,
      members: ranked([...users].map(([name, figures]) => ({ name, figures })), (m) => m.figures[by]),
    }))
    .sort((a, b) => b.figures[by] - a.figures[by] || (a.model < b.model ? -1 : 1));
}

// Who holds what, each null while nobody has any usage.
export function records(members) {
  const holder = (figure) => {
    const [first] = ranked(members, figure);
    return first && figure(first) > 0 ? first : null;
  };
  return {
    best: holder((m) => m.best?.tokens ?? 0),
    streak: holder((m) => m.streak?.days ?? 0),
    active: holder((m) => m.active ?? 0),
  };
}

// The tokens of each day of the year, for one member or, without a name, all.
export function yearOf(members, name) {
  const years = members.filter((m) => !name || m.name === name).map((m) => m.year ?? []);
  return Array.from({ length: Math.max(0, ...years.map((y) => y.length)) }, (_, i) => total(years.map((y) => y[i] ?? 0)));
}

// A level from 0 to 4 for each day: none, then a quarter of the used days each.
export function levels(days) {
  const used = days.filter((n) => n > 0).sort((a, b) => a - b);
  const limits = [0.25, 0.5, 0.75].map((part) => used[Math.floor(part * used.length)]);
  return days.map((n) => (n > 0 ? 1 + limits.filter((limit) => n >= limit).length : 0));
}

export const dayCount = (n) => `${n} day${n === 1 ? '' : 's'}`;

// How long ago `ms` was, in words.
export function ago(ms, now = Date.now()) {
  const minutes = Math.floor((now - ms) / 60000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
