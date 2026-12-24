// Everything from the server or a friend is written with textContent.
import {
  counted, dayIndex, dayName, groupSeries, habits, hasFresh, hasPeriod, isPartial, isStale, newer, newsOf,
  levels, parseLink, ranked, rankModels, records, sameName, savedTools, series, TOOLS, toolsOf, usableMetric,
  weekChange, winner, yearOf, yesterday,
} from './logic.js';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const appWindow = window.__TAURI__.window.getCurrentWindow();

const $ = (id) => document.getElementById(id);
const tabs = [...document.querySelectorAll('[data-period]')];
const metrics = [...document.querySelectorAll('[data-by]')];

let view = null;
let board = null;
let loadedAt = 0; // When `board` arrived.
let boardError = '';
let missed = false; // The board was due while nobody could see it.
let period = 'today';
let pickedDay = ''; // A date of the 30 day chart. The board then shows that day.
let openMember = ''; // Whose details are open.
let screen = 'board'; // Or 'stats', 'settings'.
let updating = '';
let updateFailed = false;
let boardScroll = 0; // A hidden list forgets its scroll position.
// Tools switched off on this screen. New tools start switched on.
const hidden = savedTools(localStorage.getItem('hiddenTools'));
let savedMetric = localStorage.getItem('rankBy');

const wholeNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const count = (n) => wholeNumber.format(n);
const full = (by, n) => (by === 'costUSD' ? usd.format(n) : count(n));
const short = (by, n) => {
  if (by !== 'costUSD') return compactNumber.format(n);
  return n < 1000 ? usd.format(n) : `$${compactNumber.format(n)}`;
};
// A cost with a plus lacks tokens whose price is unknown.
const figure = (by, sum, format = full) => `${format(by, sum[by])}${by === 'costUSD' && isPartial(sum) ? '+' : ''}`;
// What stands under a figure: the cost, or the tokens when cost is on top.
const second = (by, sum, number = count) =>
  (by === 'costUSD' ? `${number(sum.tokens)} tokens` : figure('costUSD', sum));
const unpricedText = (sum) => (isPartial(sum) ? `no price for ${compactNumber.format(sum.unpriced)} tokens` : '');
// One tool's cost. Without any price "$0.00+" would only puzzle.
const toolCost = (sum, format) => (isPartial(sum) && !sum.costUSD ? 'no price' : figure('costUSD', sum, format));
const toolFigure = (by, sum) => (by === 'costUSD' ? toolCost(sum, short) : short(by, sum[by]));
const joined = (...parts) => parts.filter(Boolean).join(' \u00b7 ');

// An error text can come from a server we do not run.
const plain = (error) => String(error).replace(/\p{Cc}+/gu, ' ').trim();

function ago(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Screens are redrawn every 30 seconds. Unchanged text is left alone, so a
// selection in it survives and an alert is not read out again.
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

// Makes the children of `parent` match `items`, keeping the nodes that are
// already there: a rebuilt list would lose the focus and the scroll position.
function reconcile(parent, items, key, create, update) {
  const old = new Map([...parent.children].map((node) => [node.dataset.key, node]));
  const focused = parent.contains(document.activeElement) ? document.activeElement : null;
  const keys = new Set(items.map(key));
  for (const [k, node] of old) if (!keys.has(k)) node.remove();
  items.forEach((item, i) => {
    let node = old.get(key(item));
    if (!node) {
      node = create(item);
      node.dataset.key = key(item);
    }
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
    update(node, item, i);
  });
  // Moving a node takes the focus away from it.
  if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
}

// Thin bars, one per day, as a single path in a box of 30 by 100.
function barChart(className) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 30 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  return svg;
}

function drawBars(svg, days, label) {
  const top = Math.max(...days);
  const path = days
    // A day with little usage still shows, a day without any does not.
    .map((n, i) => (n > 0 ? `M${i + 0.15} 100v${-Math.max(4, (n / top) * 100).toFixed(1)}h.7V100z` : ''))
    .join('');
  svg.firstChild.setAttribute('d', path);
  svg.setAttribute('aria-label', label);
}

// "Jun 3", counted back from the board's own today.
const historyDay = (index) => dayName(board.today, index - 29);

function peakText(by, days) {
  const top = Math.max(...days);
  return top > 0 ? `peak ${short(by, top)} on ${historyDay(days.indexOf(top))}` : 'no usage';
}

const groupChart = barChart('days');
// The picked day is drawn again on top, in another colour.
groupChart.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
groupChart.lastChild.setAttribute('class', 'picked');
$('chart').prepend(groupChart);
let chartDays = null;

// What the board shows: a period, or the number of the picked day.
function shownPeriod() {
  const day = pickedDay && period === 'month' ? dayIndex(board, pickedDay) : -1;
  return day >= 0 ? day : period;
}

function pickDay(index) {
  pickedDay = index < 0 ? '' : isoDay(index);
  render();
}

function isoDay(index) {
  return new Date(Date.parse(board.today) - (29 - index) * 86_400_000).toISOString().slice(0, 10);
}

function dayAt(event) {
  const box = groupChart.getBoundingClientRect();
  return Math.min(29, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * 30)));
}

// The day under the pointer, or the peak.
function noteChart(event) {
  if (!chartDays) return;
  const by = usableMetric(savedMetric, board);
  const i = event ? dayAt(event) : -1;
  setText($('chart-note'), event ? `${historyDay(i)}: ${full(by, chartDays[i])}` : peakText(by, chartDays));
}

function renderChart(by) {
  chartDays = period === 'month' && board ? groupSeries(board.members, by, hidden) : null;
  $('chart').hidden = !chartDays;
  if (!chartDays) return;
  const average = chartDays.reduce((sum, n) => sum + n, 0) / 30;
  drawBars(
    groupChart,
    chartDays,
    `Group usage per day, ${historyDay(0)} to ${historyDay(29)}: ${peakText(by, chartDays)}, ` +
      `average ${short(by, average)} a day, latest ${short(by, chartDays[29])}`,
  );
  setText($('chart-from'), historyDay(0));
  setText($('chart-to'), historyDay(29));
  if (!groupChart.matches(':hover')) noteChart();

  const day = shownPeriod();
  const picked = typeof day === 'number';
  const top = Math.max(...chartDays);
  const height = picked && chartDays[day] > 0 ? Math.max(4, (chartDays[day] / top) * 100).toFixed(1) : 0;
  groupChart.lastChild.setAttribute('d', height ? `M${day + 0.15} 100v-${height}h.7V100z` : '');
  setText($('day-name'), picked ? historyDay(day) : 'press a day to see who won it');
  $('day-none').hidden = !picked;
  $('day-before').setAttribute('aria-disabled', String(day === 0));
  $('day-after').setAttribute('aria-disabled', String(!picked || day === 29));
}

// One line about the time before: yesterday for TODAY, the week before for 7D.
function factText(by, stale) {
  const days = board && groupSeries(board.members, by, hidden);
  if (!days) return '';
  if (period === 'today') {
    const name = winner(board.members, by, hidden);
    const day = stale ? `${historyDay(28)}:` : 'yesterday';
    return `${day} ${full(by, yesterday(days))}${name ? ` · won by ${name}${sameName(view.name, name) ? ' (you)' : ''}` : ''}`;
  }
  const day = period === 'yesterday' ? 28 : shownPeriod();
  if (typeof day === 'number') {
    const name = winner(board.members, by, hidden, day);
    return name ? `won by ${name}${sameName(view.name, name) ? ' (you)' : ''}` : '';
  }
  const change = period === 'week' ? weekChange(days) : null;
  if (change === null) return '';
  if (change === 0) return 'the same as the 7 days before';
  return `${count(Math.abs(change))}% ${change > 0 ? 'more' : 'less'} than the 7 days before`;
}

// The switches list every tool the group has ever used, so none vanishes when
// the chosen period has nothing for it.
function renderTools(by) {
  const members = board?.members ?? [];
  const all = new Map();
  for (const member of members) {
    for (const [id, t] of Object.entries(member.total?.tools ?? {})) {
      if (t.tokens > 0) all.set(id, { tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 });
    }
  }
  for (const member of members) {
    for (const [id, t] of Object.entries(toolsOf(member, shownPeriod()))) {
      const sum = all.get(id);
      if (sum) for (const key of Object.keys(sum)) sum[key] += Number(t[key]) || 0;
    }
  }
  reconcile(
    $('tools'),
    [...all].sort((a, b) => b[1][by] - a[1][by] || (a[0] < b[0] ? -1 : 1)),
    ([id]) => id,
    ([id]) => {
      const chip = el('button', 'chip');
      chip.type = 'button';
      chip.append(el('span', 'tool'), el('span', 'amount'));
      chip.addEventListener('click', () => {
        if (!hidden.delete(id)) hidden.add(id);
        localStorage.setItem('hiddenTools', JSON.stringify([...hidden]));
        render();
      });
      return chip;
    },
    (chip, [id, sum]) => {
      setText(chip.children[0], board.labels?.[id] ?? id);
      setText(chip.children[1], toolFigure(by, sum));
      chip.setAttribute('aria-pressed', String(!hidden.has(id)));
    },
  );
}

function createRow() {
  const row = el('li');
  const who = el('div', 'who');
  const line = el('button', 'line');
  line.type = 'button';
  line.append(el('span', 'name'), el('span', 'you', '(you)'), el('span', 'arrow'));
  line.lastChild.setAttribute('aria-hidden', 'true');
  const small = el('small');
  small.append(el('span', 'synced'), el('span', 'streak'));
  who.append(line, small);
  const figures = el('div', 'figures');
  figures.append(el('span', 'main'), el('small', 'second'));
  const bars = el('div', 'bars');
  const bar = el('div', 'bar');
  bar.append(el('i'));
  bars.append(bar, barChart('spark'));
  const detail = el('div', 'detail');
  detail.append(el('ul', 'uses'), el('p', 'lacks muted'), barChart('days'), el('div', 'axis'), el('p', 'habits muted'));
  detail.children[3].append(el('span', 'from'), el('span', 'to'));
  row.append(el('span', 'rank'), who, figures, bars, detail);
  // The whole row opens it. The button in it is there for the keyboard.
  row.addEventListener('click', (event) => {
    if (event.target.closest('.detail')) return;
    openMember = openMember === row.dataset.key ? '' : row.dataset.key;
    render();
  });
  return row;
}

function createUse() {
  const use = el('li', 'use');
  use.append(el('span', 'tool'), el('span', 'share muted'), el('span', 'amount'), el('span', 'cost muted'));
  return use;
}

// The tools behind a member's figure, and their last 30 days.
function updateDetail(detail, member, by) {
  const part = (name) => detail.querySelector(`.${name}`);
  const all = member.shown[by];
  const tools = Object.entries(toolsOf(member, shownPeriod()))
    .filter(([id, t]) => !hidden.has(id) && t.tokens > 0)
    .sort((a, b) => b[1][by] - a[1][by] || (a[0] < b[0] ? -1 : 1));
  reconcile(part('uses'), tools, ([id]) => id, createUse, (use, [id, t]) => {
    const name = board.labels?.[id] ?? id;
    setText(use.children[0], name);
    use.children[0].title = name;
    setText(use.children[1], all > 0 ? `${Math.round((t[by] / all) * 100)}%` : '');
    setText(use.children[2], toolFigure(by, t));
    setText(use.children[3], by === 'costUSD' ? compactNumber.format(t.tokens) : toolCost(t));
  });
  const { tokens, fresh } = member.shown;
  setText(part('lacks'), joined(
    tokens > 0 && hasFresh(board) && `${Math.round((1 - fresh / tokens) * 100)}% of the tokens are cache`,
    unpricedText(member.shown),
  ) || 'No usage in this period.');

  const days = series(member, by, hidden);
  for (const name of ['days', 'axis', 'habits']) part(name).toggleAttribute('hidden', !days);
  if (!days) return;
  drawBars(part('days'), days, `Last 30 days: ${peakText(by, days)}`);
  setText(part('from'), historyDay(0));
  setText(part('to'), historyDay(29));
  const { active, best, bestDay, average } = habits(days);
  setText(part('habits'), active
    ? joined(`${active} active days`, `${short(by, average)} each`, `best ${short(by, best)} on ${historyDay(bestDay)}`)
    : 'No usage in the last 30 days.');
}

function updateRow(row, member, rank, by, top) {
  const part = (name) => row.querySelector(`.${name}`);
  const me = sameName(view.name, member.name);
  row.classList.toggle('me', me);
  setText(part('rank'), String(rank));
  setText(part('name'), member.name);
  part('name').title = member.name;
  part('you').hidden = !me;
  const synced = Date.parse(member.syncedAt);
  setText(part('synced'), synced ? `synced ${ago(synced)}` : 'not synced yet');
  part('streak').hidden = !(member.streak >= 2);
  setText(part('streak'), member.streak >= 2 ? `${member.streak}-day streak` : '');
  setText(part('main'), figure(by, member.shown));
  setText(part('second'), second(by, member.shown, (n) => compactNumber.format(n)));
  part('bar').firstChild.style.setProperty('--share', `${top ? (member.shown[by] / top) * 100 : 0}%`);
  // The small chart covers 30 days, so it belongs to that period.
  const open = openMember === member.name;
  row.classList.toggle('open', open);
  part('line').setAttribute('aria-expanded', String(open));
  setText(part('arrow'), open ? '\u25be' : '\u25b8');
  part('detail').hidden = !open;
  if (open) updateDetail(part('detail'), member, by);
  const days = shownPeriod() === 'month' && !open ? series(member, by, hidden) : null;
  part('spark').toggleAttribute('hidden', !days);
  if (days) drawBars(part('spark'), days, `Last 30 days: ${peakText(by, days)}`);
}

function renderBoard() {
  const main = $('board');
  const scroll = main.scrollTop;
  const by = usableMetric(savedMetric, board);
  const stale = isStale(board);

  if (board && !hasPeriod(board, period)) period = 'today';
  for (const tab of tabs) {
    tab.setAttribute('aria-pressed', String(tab.dataset.period === period));
    tab.hidden = !!board && !hasPeriod(board, tab.dataset.period);
  }
  // After midnight in the group's zone an old board must not pose as today.
  setText(tabs[0], stale ? dayName(board.today).toUpperCase() : 'TODAY');
  setText(tabs[1], stale ? dayName(board.today, -1).toUpperCase() : 'YDAY');
  for (const button of metrics) {
    button.setAttribute('aria-pressed', String(button.dataset.by === by));
    button.disabled = button.dataset.by === 'fresh' && !!board?.members.length && !hasFresh(board);
  }

  $('board-problem').hidden = !boardError;
  setText($('board-error'), boardError && `Cannot load the board: ${boardError}`);
  $('board-age').hidden = !board;
  setText($('board-age'), board ? `Showing the board from ${ago(loadedAt)}.` : '');
  $('signed-out').hidden = !view.signedOut;
  $('stale').hidden = !stale;
  setText($('stale'), stale ? `This board is from ${dayName(board.today)}. Sync to see today.` : '');

  renderTools(by);
  const members = ranked(
    (board?.members ?? []).map((m) => ({ ...m, shown: counted(m, shownPeriod(), hidden) })),
    (m) => m.shown[by],
  );
  const sum = { tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 };
  for (const m of members) for (const key of Object.keys(sum)) sum[key] += m.shown[key];

  setText($('group'), (board?.groupName ?? view.groupName).toUpperCase());
  $('group').title = board?.groupName ?? view.groupName;
  setText($('total'), board ? figure(by, sum) : '–');
  setText($('second'), board ? joined(second(by, sum), unpricedText(sum)) : boardError ? 'not loaded' : 'loading the board...');
  const fact = factText(by, stale);
  $('fact').hidden = !fact;
  setText($('fact'), fact);
  renderChart(by);

  const top = members[0]?.shown[by] || 0;
  reconcile($('members'), members, (m) => m.name, createRow, (row, m, i) => updateRow(row, m, i + 1, by, top));
  const nothing = !!board && sum.tokens === 0;
  const switchedOff = nothing && board.members.some((m) => counted(m, shownPeriod(), new Set()).tokens > 0);
  $('empty').hidden = !nothing;
  setText($('empty'), switchedOff ? 'The tools with usage are switched off above.' : 'No usage yet.');
  main.scrollTop = scroll;
}

// The Stats screen. Its answer is large and changes slowly: it is asked for when
// the screen opens, and the server keeps it for ten minutes.
let stats = null;
let statsAt = 0;
let openModel = '';
let allModels = false;
let yearName = ''; // Whose year. Empty: the group.
const FIRST_MODELS = 8;

async function loadStats() {
  if (stats && Date.now() - statsAt < 10 * 60_000) return;
  $('stats-error').textContent = '';
  $('stats-loading').textContent = stats ? '' : 'loading...';
  try {
    const answer = await invoke('stats');
    if (!Array.isArray(answer?.members)) throw new Error('unexpected server reply');
    stats = answer;
    statsAt = Date.now();
  } catch (error) {
    $('stats-error').textContent = `Cannot load the stats: ${plain(error?.message ?? error)}`;
  }
  $('stats-loading').textContent = '';
  render();
}

function createModel() {
  const item = el('li', 'model');
  const head = el('button', 'line');
  head.type = 'button';
  head.append(el('span', 'name'), el('span', 'arrow'), el('span', 'amount'));
  head.children[1].setAttribute('aria-hidden', 'true');
  item.append(head, el('small', 'lead muted'), el('ol', 'users'));
  head.addEventListener('click', () => {
    openModel = openModel === item.dataset.key ? '' : item.dataset.key;
    render();
  });
  return item;
}

function updateModel(item, { model, figures, members }, by) {
  const [head, lead, users] = item.children;
  const open = openModel === model;
  const share = (m) => (figures[by] > 0 ? `${Math.round((m.figures[by] / figures[by]) * 100)}%` : '');
  setText(head.children[0], model);
  head.children[0].title = model;
  setText(head.children[1], open ? '\u25be' : '\u25b8');
  setText(head.children[2], toolFigure(by, figures));
  head.setAttribute('aria-expanded', String(open));
  const topShare = share(members[0]);
  setText(lead, members.length > 1 ? `most by ${members[0].name}${topShare ? `, ${topShare}` : ''}` : `only ${members[0].name}`);
  users.hidden = !open;
  if (!open) return;
  reconcile(users, members, (m) => m.name, () => {
    const user = el('li', 'use');
    user.append(el('span', 'tool'), el('span', 'share muted'), el('span', 'amount'));
    return user;
  }, (user, m) => {
    setText(user.children[0], m.name);
    setText(user.children[1], share(m));
    setText(user.children[2], toolFigure(by, m.figures));
  });
}

const HEAT = 'http://www.w3.org/2000/svg';
let yearDays = [];

// One square a day, a column a week, Monday on top.
function drawYear() {
  const box = $('year');
  yearDays = yearOf(stats.members, yearName);
  const weeks = Math.ceil(yearDays.length / 7);
  box.hidden = weeks === 0;
  if (!weeks) {
    noteYear();
    return;
  }
  const steps = levels(yearDays);
  let svg = box.firstChild;
  if (!svg) {
    svg = document.createElementNS(HEAT, 'svg');
    svg.setAttribute('role', 'img');
    svg.addEventListener('pointermove', noteYear);
    svg.addEventListener('pointerleave', () => noteYear());
    box.append(svg);
  }
  svg.setAttribute('viewBox', `0 0 ${weeks * 10} 70`);
  // One path per level is far lighter than 371 elements.
  while (svg.children.length < 5) {
    const path = document.createElementNS(HEAT, 'path');
    path.setAttribute('class', `level${svg.children.length}`);
    svg.append(path);
  }
  for (let level = 0; level < 5; level += 1) {
    const squares = steps.map((s, i) => (s === level ? `M${Math.floor(i / 7) * 10 + 1} ${(i % 7) * 10 + 1}h8v8h-8z` : ''));
    svg.children[level].setAttribute('d', squares.join(''));
  }
  noteYear();
  svg.setAttribute('aria-label', `${yearName || 'The group'}, last year: ${$('year-note').textContent}`);
}

const yearDay = (i) => dayName(stats.from, i);

function noteYear(event) {
  const used = yearDays.filter((n) => n > 0).length;
  const top = Math.max(0, ...yearDays);
  let text = used
    ? joined(`${used} days with usage`, `best ${short('tokens', top)} on ${yearDay(yearDays.indexOf(top))}`)
    : 'No usage in the last year.';
  if (event && yearDays.length) {
    const area = $('year').firstChild.getBoundingClientRect();
    const weeks = Math.ceil(yearDays.length / 7);
    const week = Math.min(weeks - 1, Math.max(0, Math.floor(((event.clientX - area.left) / area.width) * weeks)));
    const day = Math.min(6, Math.max(0, Math.floor(((event.clientY - area.top) / area.height) * 7)));
    const i = week * 7 + day;
    if (i >= 0 && i < yearDays.length) text = `${yearDay(i)}: ${count(yearDays[i])} tokens`;
  }
  setText($('year-note'), text);
}

function renderStats() {
  $('stats-body').hidden = !stats;
  if (!stats) return;
  const by = usableMetric(savedMetric, board);
  const label = metrics.find((button) => button.dataset.by === by).textContent;
  const range = tabs.find((tab) => tab.dataset.period === period);
  setText($('models-title'), `MODELS, ${(range.title || range.textContent).toUpperCase()}, ${label}`);
  const models = rankModels(stats.members, period, by, hidden);
  const most = allModels ? models : models.slice(0, FIRST_MODELS);
  reconcile($('models'), most, ({ model }) => model, createModel, (item, entry) => updateModel(item, entry, by));
  $('models-more').hidden = models.length <= most.length;
  setText($('models-more'), `Show all ${models.length}`);
  const switchedOff = !models.length && rankModels(stats.members, period, by, new Set()).length > 0;
  $('models-empty').hidden = models.length > 0;
  setText($('models-empty'), switchedOff ? 'The tools with usage are switched off on the board.' : 'No usage in this period.');

  const { best, streak, active } = records(stats.members);
  const lines = [
    ['Best day', best, best && `${short('tokens', best.best.tokens)} on ${fullDay(best.best.date)}`],
    ['Longest streak', streak, streak && `${days(streak.streak.days)}, to ${fullDay(streak.streak.end)}`],
    ['Most active days', active, active && days(active.active)],
  ].filter(([, who]) => who);
  $('records').hidden = lines.length === 0;
  $('records-empty').hidden = lines.length > 0;
  reconcile($('records'), lines, ([what]) => what, () => {
    const line = el('div');
    line.append(el('dt', 'muted'), el('dd'), el('dd', 'muted'));
    return line;
  }, (line, [what, who, text]) => [what, who.name, text].forEach((t, i) => setText(line.children[i], t)));

  if (!stats.members.some((m) => m.name === yearName)) yearName = '';
  reconcile($('people'), ['', ...stats.members.map((m) => m.name)], (name) => name, (name) => {
    const chip = el('button', 'chip', name || 'Group');
    chip.type = 'button';
    chip.addEventListener('click', () => {
      yearName = name;
      render();
    });
    return chip;
  }, (chip, name) => chip.setAttribute('aria-pressed', String(name === yearName)));
  if (!$('year').matches(':hover')) drawYear();
}

const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
// Records can be years old.
const fullDay = (date) => `${dayName(date)}, ${date.slice(0, 4)}`;

// Screen readers hear a change of state once, not the "3 min ago" updates.
let announced = '';

function announceSync() {
  let message = '';
  if (view.syncing) message = 'Syncing';
  else if (view.lastError) message = `Sync failed: ${plain(view.lastError)}`;
  else if (view.lastSync) message = 'Sync finished';
  const key = `${message}|${view.lastSync ?? ''}`;
  if (key === announced) return;
  announced = key;
  $('announce').textContent = message;
}

function render() {
  if (!view) return;
  $('join').hidden = view.joined;
  for (const id of ['board', 'stats', 'settings']) $(id).hidden = !view.joined || screen !== id;
  for (const id of ['board-notes', 'tabs']) $(id).hidden = !view.joined || screen === 'settings';
  $('footer').hidden = !view.joined;
  if (!view.joined) return;

  // Not `disabled`, which would take the keyboard focus away.
  $('sync').setAttribute('aria-disabled', String(view.syncing));
  const status = $('status');
  status.classList.toggle('error', !view.syncing && !!view.lastError);
  setText(status, view.syncing
    ? 'syncing...'
    : plain(view.lastError ?? '') || (view.lastSync ? `synced ${ago(view.lastSync)}` : 'not synced yet'));
  announceSync();

  const update = newer(board?.appVersion, view.version);
  $('update').hidden = !update;
  setText($('update-version'), updating || (update ? `install ${board.appVersion}` : ''));
  const news = update ? newsOf(board) : [];
  $('news').hidden = !news.length;
  reconcile($('news'), news, (note) => note, (note) => el('li', '', note), () => {});
  $('update-page').hidden = !update || !updateFailed;
  $('invite').hidden = !view.canInvite;
  $('invite-message').hidden = !view.canInvite;
  $('autostart').checked = view.autostart;
  $('mini').checked = view.mini;
  $('notify').checked = view.notify;
  $('stats-button').setAttribute('aria-pressed', String(screen === 'stats'));
  setText($('who'), `You are ${view.name} in ${board?.groupName ?? view.groupName}.`);
  setText($('about'), [view.version && `Token Arena ${view.version}`, view.server].filter(Boolean).join(' · '));

  $('gear-update').hidden = !update || screen === 'settings';
  setText($('gear-icon'), screen === 'settings' ? '←' : '⚙');
  $('gear').setAttribute(
    'aria-label',
    screen === 'settings' ? 'Back to the board' : update ? 'Settings, Update available' : 'Settings',
  );
  renderBoard();
  if (screen === 'stats') renderStats();
}

// Answers can arrive out of order: one that is older than what is shown is dropped.
let stateAsked = 0;
let stateShown = 0;
let boardAsked = 0;
let boardShown = 0;

async function refresh() {
  const mine = ++stateAsked;
  try {
    const answer = await invoke('state');
    if (mine < stateShown) return;
    stateShown = mine;
    view = answer;
  } catch (error) {
    if (mine < stateShown) return;
    stateShown = mine;
    // An unreadable config file. Without this the window stays blank.
    view = null;
    for (const id of ['join', 'board', 'board-notes', 'stats', 'settings', 'tabs', 'footer']) $(id).hidden = true;
    $('broken-error').textContent = plain(error);
    $('broken').hidden = false;
    return;
  }
  $('broken').hidden = true;
  render();
}

async function canBeSeen() {
  try {
    return (await appWindow.isVisible()) && !(await appWindow.isMinimized());
  } catch {
    return true;
  }
}

// The board is only fetched while someone can see it.
async function loadBoard() {
  if (!view?.joined) return;
  missed = !(await canBeSeen());
  if (missed) return;
  const mine = ++boardAsked;
  let answer = null;
  let problem = '';
  try {
    answer = await invoke('board');
    if (!Array.isArray(answer?.members)) throw new Error('unexpected server reply');
  } catch (error) {
    problem = plain(error?.message ?? error);
  }
  if (mine < boardShown) return;
  boardShown = mine;
  boardError = problem;
  if (!problem) {
    board = answer;
    loadedAt = Date.now();
  }
  render();
}

// Showing the window also focuses it, so several events ask at once.
let opening = null;

function openBoard() {
  opening ??= loadBoard().finally(() => (opening = null));
}

// Taking the window back from the taskbar sends no `shown`.
function catchUp() {
  if (missed) openBoard();
}

async function attempt(target, action) {
  $(target).textContent = '';
  try {
    await action();
  } catch (error) {
    $(target).textContent = plain(error?.message ?? error);
  }
}

// Runs `action` once at a time. `disabled` would drop the keyboard focus.
function onPress(id, action) {
  const button = $(id);
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    await attempt('settings-error', () => action(button));
    button.removeAttribute('aria-disabled');
  });
}

const timers = new Map();

// Shows the outcome on the right of a settings button for a moment.
function flash(button, text, message) {
  const note = button.lastElementChild;
  note.dataset.usual ??= note.textContent;
  note.textContent = text;
  $('announce').textContent = message;
  clearTimeout(timers.get(button));
  timers.set(button, setTimeout(() => (note.textContent = note.dataset.usual), 4000));
}

function readLink() {
  const text = $('link').value;
  const link = text.trim() ? parseLink(text) : null;
  const device = link?.kind === 'device';
  // The other computer's name comes from the server.
  $('name-field').hidden = device;
  $('join-button').textContent = device ? 'Add this computer' : 'Join';
  const hint = $('link-hint');
  hint.classList.toggle('error', !!link?.problem);
  setText(hint, !link ? '' : link.problem ?? (device
    ? `Adds this computer to your name on ${link.host}`
    : `Connects to ${link.host}`));
  return link;
}

$('link').addEventListener('input', readLink);

$('join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('join-button');
  if (button.getAttribute('aria-disabled') === 'true') return;
  const link = readLink();
  const name = link?.kind === 'device' ? '' : $('name').value.trim();
  $('join-error').textContent = '';
  // Never join a server that was not shown first. The hint names the problem.
  if (!link?.kind) {
    if (!link) $('join-error').textContent = 'Paste a link first.';
    $('link').focus();
    return;
  }
  if (link.kind === 'join' && !name) {
    $('join-error').textContent = 'Enter your name.';
    $('name').focus();
    return;
  }
  button.setAttribute('aria-disabled', 'true');
  await attempt('join-error', async () => {
    const answer = await invoke('join', { link: $('link').value, name, autostart: $('join-autostart').checked });
    stateShown = ++stateAsked;
    view = answer;
    // Left over if the app ran on while another group's config was moved away.
    board = null;
    boardError = '';
    screen = 'board';
    stats = null;
    statsAt = 0;
    openModel = '';
    allModels = false;
    yearName = '';
    $('link').value = '';
    readLink();
    render();
    $('sync').focus();
    await loadBoard();
  });
  button.removeAttribute('aria-disabled');
});

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    period = tab.dataset.period;
    pickedDay = '';
    render();
  });
}

for (const button of metrics) {
  button.addEventListener('click', () => {
    savedMetric = button.dataset.by;
    localStorage.setItem('rankBy', savedMetric);
    render();
  });
}

groupChart.addEventListener('pointermove', noteChart);
groupChart.addEventListener('pointerleave', () => noteChart());
groupChart.addEventListener('click', (event) => pickDay(dayAt(event) === shownPeriod() ? -1 : dayAt(event)));

// Without a picked day, "before" starts at the newest one.
for (const [id, step] of [['day-before', -1], ['day-after', 1]]) {
  $(id).addEventListener('click', () => {
    if ($(id).getAttribute('aria-disabled') === 'true') return;
    const day = shownPeriod();
    pickDay(typeof day === 'number' ? day + step : 29);
  });
}
$('day-none').addEventListener('click', () => {
  pickDay(-1);
  $('day-before').focus(); // The pressed button is gone.
});

$('sync').addEventListener('click', async () => {
  if ($('sync').getAttribute('aria-disabled') === 'true') return;
  $('sync').setAttribute('aria-disabled', 'true');
  // The `sync` event at the end of every sync fetches the board.
  await invoke('sync_now').catch(() => {});
  await refresh();
});

$('board-retry').addEventListener('click', async () => {
  await loadBoard();
  if (!boardError) $('sync').focus({ preventScroll: true }); // The pressed button is gone.
});

function askSignOut(open) {
  $('sign-out-confirm').hidden = !open;
  $('sign-out').setAttribute('aria-expanded', String(open));
}

$('gear').addEventListener('click', () => {
  go(screen === 'settings' ? 'board' : 'settings');
  if (screen === 'settings') loadDevices();
});
$('stats-button').addEventListener('click', () => {
  go(screen === 'stats' ? 'board' : 'stats');
  if (screen === 'stats') loadStats();
});

function go(to) {
  if (screen === 'board') boardScroll = $('board').scrollTop;
  screen = to;
  $('settings-error').textContent = '';
  askSignOut(false);
  render();
  if (screen === 'board') $('board').scrollTop = boardScroll;
}

onPress('invite', async (button) => {
  await invoke('copy_invite');
  flash(button, 'copied', 'Invite link copied');
});
onPress('invite-message', async (button) => {
  await invoke('copy_invite_message');
  flash(button, 'copied', 'Invite message copied');
});
onPress('device', async (button) => {
  await invoke('copy_device_link');
  flash(button, 'copied', 'Link for your other computer copied');
});
onPress('update', async () => {
  updating = 'downloading...';
  render();
  $('announce').textContent = 'Installing the update. The app restarts by itself.';
  try {
    await invoke('update'); // Ends the app, unless it fails.
  } catch (error) {
    updateFailed = true;
    throw new Error(`The update failed: ${plain(error)}`);
  } finally {
    updating = '';
    render();
  }
});
onPress('update-page', () => invoke('open_download'));
onPress('web', () => invoke('open_board'));
onPress('log', () => invoke('open_log'));

$('sign-out').addEventListener('click', () => {
  const open = $('sign-out-confirm').hidden;
  askSignOut(open);
  if (open) $('sign-out-no').focus();
});
$('sign-out-no').addEventListener('click', () => {
  askSignOut(false);
  $('sign-out').focus();
});
$('sign-out-confirm').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') $('sign-out-no').click();
});
onPress('sign-out-yes', async () => {
  const n = await invoke('sign_out_others');
  askSignOut(false);
  $('sign-out').focus();
  flash($('sign-out'), n ? `${n} signed out` : 'none found', n ? `Signed out: ${n}` : 'No other computers');
  await loadDevices();
});

onPress('show-payload', async (button) => {
  const open = $('payload').hidden;
  $('payload').hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (!open) return;
  $('payload').textContent = 'reading local usage...';
  try {
    $('payload').textContent = await invoke('preview');
  } catch (error) {
    $('payload').textContent = '';
    throw error;
  }
});

for (const [id, command] of [['autostart', 'set_autostart'], ['mini', 'set_mini'], ['notify', 'set_notify']]) {
  $(id).addEventListener('change', async (event) => {
    await attempt('settings-error', () => invoke(command, { enabled: event.target.checked }));
    await refresh();
  });
}

$('models-more').addEventListener('click', () => {
  allModels = true;
  render();
  $('models').children[FIRST_MODELS].firstChild.focus(); // The pressed button is gone.
});

// Computers have no names here: none is ever uploaded.
async function loadDevices() {
  let list = [];
  try {
    list = await invoke('devices');
  } catch {
    // An older server, or no connection: the footer already says so.
  }
  $('devices').hidden = list.length < 2;
  reconcile($('devices'), list, (d) => d.id, (d) => {
    const item = el('li', 'item');
    const info = el('div', 'device');
    info.append(el('span', '', d.current ? 'This computer' : 'Another computer'), el('small', 'muted'));
    item.append(info);
    if (!d.current) {
      const button = el('button', '', 'Sign out');
      button.type = 'button';
      item.append(button);
      button.addEventListener('click', () => signOutOne(d.id, button));
    }
    return item;
  }, (item, d) => {
    const at = Date.parse(d.syncedAt);
    setText(item.firstChild.lastChild, at ? `synced ${ago(at)}` : 'not synced yet');
  });
}

async function signOutOne(id, button) {
  if (button.getAttribute('aria-disabled') === 'true') return;
  if (button.textContent === 'Sign out') {
    button.textContent = 'Sure?';
    clearTimeout(timers.get(button));
    timers.set(button, setTimeout(() => (button.textContent = 'Sign out'), 4000));
    return;
  }
  clearTimeout(timers.get(button));
  button.setAttribute('aria-disabled', 'true');
  await attempt('settings-error', async () => {
    await invoke('sign_out_one', { id });
    $('announce').textContent = 'Signed out';
    $('device').focus();
  });
  button.removeAttribute('aria-disabled');
  await loadDevices();
}

onPress('show-local', async (button) => {
  const box = $('local');
  const open = box.hidden;
  box.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (!open) return;
  box.replaceChildren(el('p', 'muted', 'reading local usage...'));
  try {
    const found = await invoke('local_tools');
    const list = el('ul', 'uses');
    for (const { id, last, tokens } of found) {
      const use = el('li', 'use');
      use.append(el('span', 'tool', TOOLS[id] ?? id), el('span', 'amount', short('tokens', tokens)), el('span', 'muted', `last ${dayName(last)}`));
      list.append(use);
    }
    const missing = Object.keys(TOOLS).filter((id) => !found.some((f) => f.id === id)).map((id) => TOOLS[id]);
    const note = missing.length
      ? `Nothing found for ${missing.join(', ')}. A tool counts once it has written usage logs on this computer. If you moved its folder, set its variable for your Windows user.`
      : 'Every tool Token Arena knows was found on this computer.';
    box.replaceChildren(
      found.length ? list : el('p', '', 'No usage found.'),
      el('p', 'note', note),
    );
  } catch (error) {
    box.replaceChildren();
    throw error;
  }
});

$('retry').addEventListener('click', async () => {
  await refresh();
  if (view) $(view.joined ? 'sync' : 'link').focus();
  await loadBoard();
});

$('join-again').addEventListener('click', async () => {
  await attempt('settings-error', () => invoke('join_again'));
  stats = null;
  statsAt = 0;
  openModel = '';
  allModels = false;
  yearName = '';
  await refresh();
  if (view && !view.joined) $('link').focus();
});

$('minimize').addEventListener('click', () => appWindow.minimize());
$('close').addEventListener('click', () => appWindow.hide());

listen('sync', async () => {
  await refresh();
  if (view && !view.syncing) await loadBoard();
});
// How much of the update has arrived: a percentage, null if unknown, 100 at the end.
listen('update', ({ payload }) => {
  if (!updating) return;
  updating = payload === 100 ? 'installing...' : payload === null ? 'downloading...' : `downloading ${payload}%`;
  setText($('update-version'), updating);
});
listen('shown', openBoard);
listen('state', refresh); // Something was switched in the tray menu.
listen('tauri://focus', catchUp);
document.addEventListener('visibilitychange', catchUp);
setInterval(render, 30_000);
refresh().then(loadBoard);
