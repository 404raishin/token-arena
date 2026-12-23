// The server's rules, without Docker: the real routes on an in-memory Redis
// and a clock the tests set.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createRoutes } from '../server/src/routes.js';
import { sha256 } from '../server/src/store.js';
import { createFakeRedis } from './fake-redis.js';

const KEY = 'create-key';
const NOON = '2026-06-15T04:00:00Z'; // 12:00 in Kuala Lumpur

let redis;
let app;
let clock;

beforeEach(() => {
  redis = createFakeRedis();
  clock = new Date(NOON);
  app = createRoutes({ redis, createKey: KEY, now: () => clock });
});

async function api(method, path, body, headers = {}) {
  const res = await app.request(path, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}
const owner = { 'x-create-key': KEY };
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const newGroup = (timezone = 'Asia/Kuala_Lumpur') =>
  api('POST', '/api/groups', { groupName: 'Crew', memberName: 'owner', timezone }, owner);
const put = (token, rows) => api('PUT', '/api/usage', { rows }, bearer(token));
const board = (gid) => api('GET', `/api/board/${gid}`);
const member = async (gid, name = 'owner') => (await board(gid)).members.find((m) => m.name === name);
const row = (date, inputTokens, extra = {}) => ({
  date,
  tool: 'claude',
  model: 'm',
  inputTokens,
  outputTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 0,
  costUSD: 1,
  ...extra,
});

test('data stored before 0.3.0 still works', async () => {
  const gid = 'a'.repeat(32);
  const token = 'b'.repeat(64);
  const code = 'c'.repeat(32);
  const { date, tool, ...stored } = row('2026-06-10', 500);
  await redis.set(`ta:group:${gid}`, { name: 'Old', timezone: 'Asia/Kuala_Lumpur' });
  await redis.set(`ta:invite:${sha256(code)}`, { gid });
  await redis.set(`ta:token:${sha256(token)}`, { gid, uid: 'u1' });
  await redis.hset(`ta:members:${gid}`, { 'n:dana': { uid: 'u1', name: 'Dana' } });
  await redis.hset(`ta:usage:${gid}:u1`, { [`${date}:${tool}`]: [stored], synced: { at: NOON } });

  const before = await member(gid, 'Dana');
  assert.equal(before.total.tokens, 500, 'the summary is built on the first read');
  assert.equal(before.syncedAt, NOON);

  assert.equal((await put(token, [row('2026-06-15', 7)])).status, 200);
  assert.equal((await member(gid, 'Dana')).total.tokens, 507);

  // The sync noted the old token's hash, so a rejoin ends that token.
  await api('POST', `/api/groups/${gid}/rejoin`, { name: 'Dana' }, owner);
  const again = await api('POST', '/api/join', { code, name: 'Dana' });
  assert.equal(again.status, 201);
  assert.equal((await put(token, [])).status, 401);

  // The same computer uploads the same history again: nothing counts twice.
  await put(again.token, [row('2026-06-10', 500), row('2026-06-15', 9)]);
  assert.equal((await member(gid, 'Dana')).total.tokens, 509);
});

test('several computers add up, copied logs do not', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-15', 100), row('2026-06-14', 40)]);
  const { code } = await api('POST', '/api/devices', undefined, bearer(token));
  const second = await api('POST', '/api/devices/join', { code });
  assert.deepEqual([second.status, second.name, second.groupId], [201, 'owner', groupId]);
  assert.equal((await api('POST', '/api/devices/join', { code })).status, 404, 'a link works once');

  await put(second.token, [row('2026-06-15', 7), row('2026-06-14', 40)]);
  const m = await member(groupId);
  assert.deepEqual([m.today.tokens, m.total.tokens], [107, 147]);

  // A code made before the member was removed is dead, and so are both tokens.
  const pending = await api('POST', '/api/devices', undefined, bearer(second.token));
  await api('POST', `/api/groups/${groupId}/remove`, { name: 'owner' }, owner);
  assert.equal((await api('POST', '/api/devices/join', { code: pending.code })).status, 404);
  for (const t of [token, second.token]) assert.equal((await put(t, [])).status, 401);
  assert.deepEqual([...redis.data.keys()].filter((k) => k.startsWith('ta:usage')), []);
});

test('a member has at most five computers and can sign the others out', async () => {
  const { groupId, token } = await newGroup();
  const add = async (from) => {
    const { code } = await api('POST', '/api/devices', undefined, bearer(from));
    return api('POST', '/api/devices/join', { code });
  };
  const more = [];
  for (let i = 0; i < 4; i += 1) more.push(await add(token));
  assert.deepEqual(more.map((r) => r.status), [201, 201, 201, 201]);
  assert.equal((await add(token)).status, 409);

  await put(token, [row('2026-06-15', 3)]);
  await put(more[0].token, [row('2026-06-15', 5)]);
  assert.equal((await api('POST', '/api/devices/reset', undefined, bearer(more[0].token))).signedOut, 4);
  assert.equal((await put(token, [])).status, 401);
  assert.equal((await put(more[1].token, [])).status, 401);
  assert.equal((await put(more[0].token, [])).status, 200);
  assert.equal((await member(groupId)).total.tokens, 8, 'their usage stays');
  assert.equal((await add(more[0].token)).status, 201);
});

test('periods, fresh tokens, history and streak follow the group zone', async () => {
  const { groupId, token } = await newGroup();
  const days = { '2026-06-15': 1, '2026-06-14': 10, '2026-06-09': 100, '2026-06-08': 1000, '2026-05-17': 1e4, '2026-05-16': 1e5 };
  await put(token, Object.entries(days).map(([date, n]) => row(date, n, { cacheReadTokens: 5, outputTokens: 2 })));
  const m = await member(groupId);
  const fresh = (...n) => n.reduce((sum, x) => sum + x + 2, 0);
  assert.equal(m.today.fresh, fresh(1));
  assert.equal(m.today.tokens, 8);
  assert.equal(m.week.fresh, fresh(1, 10, 100));
  assert.equal(m.month.fresh, fresh(1, 10, 100, 1000, 1e4));
  assert.equal(m.total.fresh, fresh(1, 10, 100, 1000, 1e4, 1e5));
  assert.equal(m.history.claude.fresh.length, 30);
  assert.deepEqual([m.history.claude.fresh[29], m.history.claude.fresh[28], m.history.claude.fresh[0]], [3, 12, 10002]);
  assert.equal(m.streak, 2);

  // Midnight in the zone is 16:00 UTC. Nothing is uploaded in between.
  clock = new Date('2026-06-15T16:00:00Z');
  const next = await member(groupId);
  assert.equal(next.today.tokens, 0);
  assert.equal(next.history.claude.fresh[28], 3);
  assert.equal(next.streak, 2, 'a run survives a day that has just begun');
  clock = new Date('2026-06-17T04:00:00Z');
  assert.equal((await member(groupId)).streak, 0);
});

test('a board read costs three commands, whatever the group size', async () => {
  const { groupId, code, token } = await newGroup();
  await put(token, [row('2026-06-15', 1)]);
  for (let i = 0; i < 12; i += 1) {
    const joined = await api('POST', '/api/join', { code, name: `friend ${i}` });
    await put(joined.token, [row('2026-06-15', i)]);
  }
  const before = redis.calls;
  await board(groupId);
  assert.equal(redis.calls - before, 3);
});

test('a tool with an awkward name counts like any other', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-15', 5, { tool: 'constructor' })]);
  const b = await board(groupId);
  assert.equal(b.members[0].today.tools.constructor.tokens, 5);
  assert.equal(b.labels.constructor, 'constructor');
});
