// The window's rules: ranking, facts from the history, versions, days, links.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  counted, dayName, groupSeries, isStale, newer, parseLink, ranked, sameName, savedTools, series,
  usableMetric, weekChange, winner, yesterday,
} from '../desktop/ui/logic.js';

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
  assert.deepEqual(counted(m, 'today', none), { tokens: 8, fresh: 2, costUSD: 3 });
  assert.deepEqual(counted(m, 'today', new Set(['claude'])), { tokens: 3, fresh: 0, costUSD: 2 });
  assert.deepEqual(counted(m, 'week', none), { tokens: 0, fresh: 0, costUSD: 0 });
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
