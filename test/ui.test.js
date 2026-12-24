// The window's rules: ranking, facts from the history, versions, days, links.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ago, counted, dayCount, dayIndex, dayName, groupSeries, habits, hasPeriod, isPartial, isStale, newer, newsOf, parseLink, ranked,
  levels, rankModels, records, sameName, savedTools, series, TOOLS, toolsOf, usableMetric, weekChange, winner, yearOf, yesterday,
} from '../desktop/ui/logic.js';
import { LABELS } from '../server/src/board.js';

const none = new Set();
const CODE = '0123456789abcdef0123456789abcdef';
// 30 days with the given last days.
const days = (...last) => [...Array(30 - last.length).fill(0), ...last];
const member = (name, tools) => ({
  name,
  history: Object.fromEntries(
    Object.entries(tools).map(([id, d]) => [id, { tokens: d, fresh: d.map((n) => n / 10), costUSD: d.map((n) => n / 100) }]),
  ),
});

test('saved tools: anything but a list of ids is ignored', () => {
  assert.deepEqual([...savedTools('["claude","codex"]')], ['claude', 'codex']);
  for (const text of [null, '', '{oops', 'null', '5', '"claude"', '{"a":1}', '[1,null]']) {
    assert.equal(savedTools(text).size, 0, String(text));
  }
});

test('the way to rank falls back to tokens', () => {
  const board = (total) => ({ members: [{ total }] });
  assert.equal(usableMetric(null, null), 'tokens');
  assert.equal(usableMetric('constructor', null), 'tokens');
  assert.equal(usableMetric('costUSD', board({ tokens: 1 })), 'costUSD');
  assert.equal(usableMetric('fresh', board({ tokens: 1, fresh: 0 })), 'fresh');
  assert.equal(usableMetric('fresh', board({ tokens: 1 })), 'tokens');
});

test('figures leave out switched-off tools and survive missing ones', () => {
  const m = { today: { tools: { claude: { tokens: 5, fresh: 2, costUSD: 1 }, codex: { tokens: 3, costUSD: 2 } } } };
  assert.deepEqual(counted(m, 'today', none), { tokens: 8, fresh: 2, costUSD: 3, unpriced: 0 });
  assert.deepEqual(counted(m, 'today', new Set(['claude'])), { tokens: 3, fresh: 0, costUSD: 2, unpriced: 0 });
  assert.deepEqual(counted(m, 'week', none), { tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 });
});

test('a day of the history counts like a period', () => {
  const m = member('a', { claude: days(10, 0), codex: days(5, 7) });
  m.history.codex.unpriced = days(5, 0);
  assert.deepEqual(counted(m, 28, none), { tokens: 15, fresh: 1.5, costUSD: 0.15000000000000002, unpriced: 5 });
  assert.deepEqual(counted(m, 28, new Set(['codex'])), { tokens: 10, fresh: 1, costUSD: 0.1, unpriced: 0 });
  assert.deepEqual(Object.keys(toolsOf(m, 29)), ['codex'], 'only tools used that day');
  assert.deepEqual(toolsOf({ name: 'old server' }, 3), {});
  assert.equal(winner([m, member('b', { claude: days(99, 0) })], 'tokens', none, 29), 'a');
});

test('a picked day keeps its date when the board moves on', () => {
  assert.equal(dayIndex({ today: '2026-06-15' }, '2026-06-15'), 29);
  assert.equal(dayIndex({ today: '2026-06-16' }, '2026-06-15'), 28);
  assert.equal(dayIndex({ today: '2026-06-15' }, '2026-05-17'), 0);
  for (const date of ['2026-05-16', '2026-06-16', '']) assert.equal(dayIndex({ today: '2026-06-15' }, date), -1, date);
  assert.equal(dayIndex(null, '2026-06-15'), -1);
});

test('periods an older server does not send', () => {
  const totals = { tools: {} };
  assert.equal(hasPeriod({ members: [{ today: totals, yesterday: totals }] }, 'yesterday'), true);
  assert.equal(hasPeriod({ members: [{ today: totals }] }, 'yesterday'), false);
  assert.equal(hasPeriod({ members: [] }, 'yesterday'), true);
  assert.equal(hasPeriod(null, 'today'), false);
});

test('a cost is marked when 1% of the tokens have no price', () => {
  assert.equal(isPartial({ tokens: 100, unpriced: 1 }), true);
  assert.equal(isPartial({ tokens: 101, unpriced: 1 }), false);
  assert.equal(isPartial({ tokens: 0, unpriced: 0 }), false);
});

test('habits: active days, their average, the best day', () => {
  assert.deepEqual(habits(days(30, 0, 10)), { active: 2, best: 30, bestDay: 27, average: 20 });
  assert.deepEqual(habits(days()), { active: 0, best: 0, bestDay: 0, average: 0 });
});

test('update notes: only short texts, and not many', () => {
  assert.deepEqual(newsOf({ appNotes: ['a', 5, null, ' ', 'b'] }), ['a', 'b']);
  assert.equal(newsOf({ appNotes: Array(20).fill('x'.repeat(500)) }).length, 8);
  assert.equal(newsOf({ appNotes: ['x'.repeat(500)] })[0].length, 160);
  for (const board of [null, {}, { appNotes: 'text' }]) assert.deepEqual(newsOf(board), []);
});

test('ranking: highest first, then the name by plain comparison', () => {
  const members = [['bob', 1], ['Zed', 1], ['\u674e', 1], ['amy', 9]].map(([name, n]) => ({ name, n }));
  assert.deepEqual(ranked(members, (m) => m.n).map((m) => m.name), ['amy', 'Zed', 'bob', '\u674e']);
  assert.equal(members[0].name, 'bob', 'the input keeps its order');
});

test('the viewer is found under the name the server made of theirs', () => {
  assert.equal(sameName('\uff21lice   B ', 'Alice B'), true);
  assert.equal(sameName('alice', 'Alice'), false);
});

test('history adds up tools and members, without switched-off tools', () => {
  const a = member('a', { claude: days(10, 1), codex: days(5, 0) });
  const b = member('b', { claude: days(12, 2) });
  assert.equal(yesterday(series(a, 'tokens', none)), 15);
  assert.equal(yesterday(groupSeries([a, b], 'tokens', none)), 27);
  assert.equal(yesterday(groupSeries([a, b], 'tokens', new Set(['claude']))), 5);
  assert.equal(yesterday(groupSeries([a, b], 'fresh', new Set(['codex']))), 2.2);
});

test('an older server sends no history', () => {
  assert.equal(series({ name: 'a' }, 'tokens', none), null);
  assert.equal(groupSeries([{ name: 'a' }], 'tokens', none), null);
  assert.equal(groupSeries([], 'tokens', none), null);
  assert.equal(winner([{ name: 'a' }], 'tokens', none), null);
});

test('yesterday is won by the highest figure, ties by name', () => {
  const a = member('a', { claude: days(10, 99), codex: days(5, 0) });
  const b = member('b', { claude: days(12, 0) });
  assert.equal(winner([b, a], 'tokens', none), 'a');
  assert.equal(winner([b, a], 'tokens', new Set(['codex'])), 'b');
  assert.equal(winner([b, a], 'tokens', new Set(['codex', 'claude'])), null);
  assert.equal(winner([member('z', { x: days(1, 0) }), member('Y', { x: days(1, 0) })], 'costUSD', none), 'Y');
});

test('the week is compared with the 7 days before it', () => {
  const week = (n) => Array(7).fill(n);
  assert.equal(weekChange(days(999, ...week(10), ...week(12))), 20);
  assert.equal(weekChange(days(...week(10), ...week(0))), -100);
  assert.equal(weekChange(days(...week(1000), ...week(1001))), 0);
  assert.equal(weekChange(days(...week(5))), null, 'nothing to compare with');
});

test('versions are compared as numbers', () => {
  for (const [a, b] of [['0.3.0', '0.2.9'], ['0.10.0', '0.9.0'], ['1.0.0', '0.99.99'], ['0.3.1', '0.3.0']]) {
    assert.equal(newer(a, b), true, `${a} > ${b}`);
    assert.equal(newer(b, a), false, `${b} < ${a}`);
  }
  for (const [a, b] of [['0.3.0', '0.3.0'], [undefined, '0.3.0'], ['0.3.0', undefined], ['x', '0.3.0'], ['9.9', '0.3.0']]) {
    assert.equal(newer(a, b), false, `${a}, ${b}`);
  }
});

test('a board is stale once the day changed in the group time zone', () => {
  const board = { today: '2026-06-15', timezone: 'Asia/Kuala_Lumpur' };
  assert.equal(isStale(board, new Date('2026-06-15T15:59:59Z')), false);
  assert.equal(isStale(board, new Date('2026-06-15T16:00:00Z')), true);
  assert.equal(isStale(board, new Date('2026-06-14T00:00:00Z')), false, 'a slow clock');
  assert.equal(isStale({ ...board, timezone: 'No/Where' }), false);
  assert.equal(isStale({}), false);
  assert.equal(isStale(null), false);
});

test('day names', () => {
  assert.equal(dayName('2026-06-15'), 'Jun 15');
  assert.equal(dayName('2026-03-01', -1), 'Feb 28');
  assert.equal(dayName('nonsense'), '');
});

test('links: kind and host', () => {
  assert.ok(parseLink(`https://arena.example/join?x=1#${CODE}`).problem);
  assert.deepEqual(parseLink(` https://arena.example/join#${CODE} `), { kind: 'join', host: 'arena.example' });
  assert.deepEqual(parseLink(`https://arena.example/device#${CODE}`), { kind: 'device', host: 'arena.example' });
  assert.deepEqual(parseLink(`https://arena.example/sub/join/#${CODE}`), { kind: 'join', host: 'arena.example' });
  assert.deepEqual(parseLink(`http://127.0.0.1:8787/join#${CODE}`), { kind: 'join', host: '127.0.0.1:8787' });
  // A look-alike host shows as what it is.
  assert.match(parseLink(`https://ar\u0435na.example/join#${CODE}`).host, /^xn--/);
});

test('links that must not be used', () => {
  for (const link of [
    '',
    CODE,
    'https://arena.example/join',
    'https://arena.example/join#short',
    `https://arena.example/board#${CODE}`,
    `https://arena.example/join#${CODE}#${CODE}`,
    `http://arena.example/join#${CODE}`,
    `http://127.0.0.1.evil.example/join#${CODE}`,
    `javascript:alert(1)/join#${CODE}`,
    `https://arena.example@evil.example/join#${CODE}`,
    `https://a:b@arena.example/device#${CODE}`,
  ]) {
    const result = parseLink(link);
    assert.ok(result.problem && !result.kind && !result.host, link);
  }
});

test('the app and the server name the same tools', () => {
  assert.deepEqual(TOOLS, Object.fromEntries(LABELS));
});

test('models: one line for all tools, its users by the chosen figure', () => {
  const members = [
    { name: 'a', models: { week: [['claude', 'opus', 100, 5, 9, 0], ['opencode', 'opus', 50, 50, 0, 50]] } },
    { name: 'b', models: { week: [['claude', 'opus', 120, 9, 2, 0], ['codex', 'gpt', 400, 1, 1, 0]] } },
    { name: 'c' },
  ];
  const by = (metric, hidden = none) =>
    rankModels(members, 'week', metric, hidden).map((m) => [m.model, m.figures[metric], ...m.members.map((u) => u.name)]);
  assert.deepEqual(by('tokens'), [['gpt', 400, 'b'], ['opus', 270, 'a', 'b']]);
  assert.deepEqual(by('costUSD'), [['opus', 11, 'a', 'b'], ['gpt', 1, 'b']]);
  assert.deepEqual(by('tokens', new Set(['opencode', 'codex'])), [['opus', 220, 'b', 'a']]);
  assert.equal(rankModels(members, 'week', 'tokens', none)[1].figures.unpriced, 50);
  assert.deepEqual(rankModels(members, 'today', 'tokens', none), []);
});

test('records go to the highest, equal ones by name', () => {
  const of = (name, tokens, run, active) => ({ name, best: tokens && { tokens }, streak: run && { days: run }, active });
  const held = records([of('b', 5, 3, 9), of('a', 7, 3, 2), of('new', null, null, 0)]);
  assert.deepEqual([held.best.name, held.streak.name, held.active.name], ['a', 'a', 'b']);
  assert.deepEqual(records([of('new', null, null, 0)]), { best: null, streak: null, active: null });
  assert.deepEqual(records([]), { best: null, streak: null, active: null });
});

test('the year adds members up and shades days by quarters', () => {
  const members = [{ name: 'a', year: [1, 0, 3] }, { name: 'b', year: [10, 0, 0] }];
  assert.deepEqual(yearOf(members, ''), [11, 0, 3]);
  assert.deepEqual(yearOf(members, 'a'), [1, 0, 3]);
  assert.deepEqual(yearOf([], ''), []);
  assert.deepEqual(levels([0, 1, 2, 3, 4]), [0, 1, 2, 3, 4]);
  assert.deepEqual(levels([0, 0]), [0, 0]);
  assert.deepEqual(levels([7]), [4], 'the only day is the best one');
});

test('ages and day counts in words', () => {
  const minutes = (n) => ago(0, n * 60_000);
  assert.deepEqual([0, 1, 59, 60, 1439, 1440].map(minutes), ['just now', '1 min ago', '59 min ago', '1 h ago', '23 h ago', '1 d ago']);
  assert.equal(ago(5000, 0), 'just now', 'a clock that was set back');
  assert.deepEqual([0, 1, 2].map(dayCount), ['0 days', '1 day', '2 days']);
});
