// The server's rules, without Docker: the real routes on an in-memory Redis
// and a clock the tests set.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { createRoutes } from '../server/src/routes.js';
import { MAX_MEMBERS, MAX_STORED_ROWS, sha256 } from '../server/src/store.js';
import { MAX_ROWS } from '../server/src/validate.js';
import { createFakeRedis } from './fake-redis.js';

const KEY = 'create-key';
const NOON = '2026-06-15T04:00:00Z'; // 12:00 in Kuala Lumpur

let redis;
let app;

// `Date` itself is the clock, so the request limit, `syncedAt` and expiry all
// follow it.
const setNow = (iso) => mock.timers.setTime(Date.parse(iso));
const pass = (seconds) => mock.timers.setTime(Date.now() + seconds * 1000);

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(NOON) });
  redis = createFakeRedis();
  app = createRoutes({ redis, createKey: KEY, now: () => new Date() });
});
afterEach(() => mock.timers.reset());

// The limiter may only see requests that carry an address.
const send = (method, path, body, headers = {}) =>
  app.request(path, { method, headers, body: typeof body === 'string' ? body : body && JSON.stringify(body) });

async function api(method, path, body, headers = {}) {
  const res = await send(method, path, body, headers);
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
  setNow('2026-06-15T16:00:00Z');
  const next = await member(groupId);
  assert.equal(next.today.tokens, 0);
  assert.equal(next.history.claude.fresh[28], 3);
  assert.equal(next.streak, 2, 'a run survives a day that has just begun');
  setNow('2026-06-17T04:00:00Z');
  assert.equal((await member(groupId)).streak, 0);
});

test('a sync costs seven commands', async () => {
  const { token } = await newGroup();
  await put(token, [row('2026-06-15', 1)]);
  const before = redis.calls;
  await put(token, [row('2026-06-15', 2)]);
  assert.equal(redis.calls - before, 7);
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

// Helpers for the tests below.
const join = (code, name) => api('POST', '/api/join', { code, name });
const manage = (gid, action, body = {}, headers = owner) => api('POST', `/api/groups/${gid}/${action}`, body, headers);
const deviceCode = async (token) => (await api('POST', '/api/devices', undefined, bearer(token))).code;
const joinDevice = (code) => api('POST', '/api/devices/join', { code });
const addComputer = async (token) => joinDevice(await deviceCode(token));
const reset = (token) => api('POST', '/api/devices/reset', undefined, bearer(token));
const tokensOf = async (gid, name) => {
  const m = await member(gid, name);
  return [m.today.tokens, m.week.tokens, m.month.tokens, m.total.tokens];
};
// Everything in the fake database as one text. Hashes are Maps inside.
const dump = () =>
  JSON.stringify([...redis.data], (_, value) => (value instanceof Map ? [...value] : value));

test('7 days and 30 days include their first day and nothing earlier', async () => {
  const { groupId, token } = await newGroup();
  // Today is 2026-06-15: 7 days start on 06-09, 30 days on 05-17.
  await put(token, [
    row('2026-06-15', 1),
    row('2026-06-09', 10),
    row('2026-06-08', 100),
    row('2026-05-17', 1000),
    row('2026-05-16', 10000),
    row('2020-01-01', 100000),
  ]);
  assert.deepEqual(await tokensOf(groupId), [1, 11, 1111, 111111]);
  const { history } = await member(groupId);
  assert.equal(history.claude.tokens[0], 1000);
  assert.equal(history.claude.tokens.reduce((sum, n) => sum + n), 1111);
});

for (const [zone, instant, today, why] of [
  ['Pacific/Kiritimati', '2026-06-15T09:59:00Z', '2026-06-15', 'before midnight, 14 hours ahead of UTC'],
  ['Pacific/Kiritimati', '2026-06-15T10:00:00Z', '2026-06-16', 'after midnight, a day ahead of UTC'],
  ['Pacific/Pago_Pago', '2026-06-15T10:59:00Z', '2026-06-14', 'before midnight, a day behind UTC'],
  ['Pacific/Pago_Pago', '2026-06-15T11:00:00Z', '2026-06-15', 'after midnight, 11 hours behind UTC'],
  ['America/New_York', '2026-03-08T04:59:00Z', '2026-03-07', 'the night the US clocks go forward'],
  ['America/New_York', '2026-03-09T03:59:00Z', '2026-03-08', 'the evening after they went forward'],
  ['America/New_York', '2026-03-09T04:00:00Z', '2026-03-09', 'midnight is now an hour earlier in UTC'],
  ['America/New_York', '2026-11-02T04:59:00Z', '2026-11-01', 'the evening after they went back'],
  ['America/New_York', '2026-11-02T05:00:00Z', '2026-11-02', 'midnight is an hour later again'],
]) {
  test(`today in ${zone} at ${instant}: ${why}`, async () => {
    setNow(instant);
    const { groupId, token } = await newGroup(zone);
    const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const sent = await put(token, [row(day(0), 1), row(day(-6), 10), row(day(-7), 100), row(day(1), 1000)]);
    assert.deepEqual([sent.stored, sent.skipped], [4, 0]);
    assert.equal((await board(groupId)).today, today);
    assert.deepEqual(await tokensOf(groupId), [1, 11, 111, 111]);
    assert.ok((await (await send('GET', `/board/${groupId}`)).text()).includes(`>${today}</span>`));
  });
}

// 20:00 UTC on the 14th is already the 15th in Kuala Lumpur, and 04:00 UTC on
// the 15th is still the 14th in Pago Pago: UTC would get both cutoffs wrong.
for (const [zone, instant, today, yesterday, before] of [
  ['Asia/Kuala_Lumpur', '2026-06-14T20:00:00Z', '2026-06-15', '2026-06-14', '2026-06-13'],
  ['Pacific/Pago_Pago', '2026-06-15T04:00:00Z', '2026-06-14', '2026-06-13', '2026-06-12'],
]) {
  test(`${zone}: today and yesterday are replaced, older days only grow`, async () => {
    setNow(instant);
    const { groupId, token } = await newGroup(zone);
    const upload = (n) => put(token, [row(today, n), row(yesterday, n), row(before, n)]);
    const figures = async () => {
      const { tokens } = (await member(groupId)).history.claude;
      return [tokens[29], tokens[28], tokens[27]];
    };
    await upload(500);
    await upload(20);
    assert.deepEqual(await figures(), [20, 20, 500]);
    await upload(900);
    assert.deepEqual(await figures(), [900, 900, 900]);
  });
}

test('a row dated tomorrow is stored and counts once that day comes', async () => {
  const { groupId, token } = await newGroup();
  const sent = await put(token, [row('2026-06-16', 5), row('2026-06-17', 7)]);
  assert.deepEqual([sent.status, sent.stored, sent.skipped], [200, 1, 1]);
  assert.deepEqual(await tokensOf(groupId), [0, 0, 0, 0]);
  setNow('2026-06-16T04:00:00Z');
  assert.deepEqual(await tokensOf(groupId), [5, 5, 5, 5]);
});

test('the streak counts a day that was uploaded a day early', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-15', 1), row('2026-06-16', 1)]);
  assert.equal((await member(groupId)).streak, 1);
  // No new sync: the board alone must notice that the 16th has arrived.
  setNow('2026-06-16T04:00:00Z');
  assert.equal((await member(groupId)).streak, 2);
  setNow('2026-06-17T04:00:00Z');
  assert.equal((await member(groupId)).streak, 2);
});

test('a group holds 50 members', async () => {
  const { groupId, code } = await newGroup();
  for (let i = 1; i < 50; i += 1) assert.equal((await join(code, `m${i}`)).status, 201, `member ${i + 1}`);
  const extra = await join(code, 'extra');
  assert.deepEqual([extra.status, extra.error], [409, 'group is full']);
  assert.equal(MAX_MEMBERS, 50);
  assert.equal((await board(groupId)).members.length, 50);
  // A place opens again, and a rejoin needs no free place.
  await manage(groupId, 'rejoin', { name: 'm1' });
  assert.equal((await join(code, 'm1')).status, 201);
  await manage(groupId, 'remove', { name: 'm2' });
  assert.equal((await join(code, 'extra')).status, 201);
});

test('two joins at once never exceed 50 members or leave anything behind', async () => {
  const { groupId, code } = await newGroup();
  for (let i = 1; i < 49; i += 1) await join(code, `m${i}`);
  const results = await Promise.all([join(code, 'one'), join(code, 'two')]);
  const joined = results.filter((r) => r.status === 201).length;
  assert.ok(joined <= 1, 'only one place was left');
  for (const r of results) if (r.status !== 201) assert.deepEqual([r.status, r.error], [409, 'group is full']);
  assert.equal((await board(groupId)).members.length, 49 + joined);
  const stored = [...redis.data.keys()].filter((key) => key.startsWith('ta:token:')).length;
  assert.equal(stored, 49 + joined);
});

test('a rejoin with other capitals gets the name the board shows', async () => {
  const { groupId, code } = await newGroup();
  assert.equal((await join(code, 'Bob')).name, 'Bob');
  const taken = await join(code, 'bob');
  assert.equal(taken.status, 409);
  assert.match(taken.error, /already taken.*Add another computer/);
  assert.ok(taken.error.length <= 200, 'clients cut longer texts');
  await manage(groupId, 'rejoin', { name: 'bob' });
  assert.equal((await join(code, 'bob')).name, 'Bob');
});

test('an old token stays out after a rejoin and a sign-out', async () => {
  const { groupId, code } = await newGroup();
  const old = await join(code, 'Bob');
  // As stored before 0.2.2: nothing says which token is Bob's.
  const [[, { gid, uid }]] = [...redis.data].filter(([key]) => key === `ta:token:${sha256(old.token)}`);
  await redis.set(`ta:token:${sha256(old.token)}`, { gid, uid });
  await redis.hset(`ta:members:${groupId}`, { 'n:bob': { uid, name: 'Bob' } });
  await manage(groupId, 'rejoin', { name: 'Bob' });
  const fresh = (await join(code, 'Bob')).token;
  const second = (await addComputer(fresh)).token;
  await reset(second);
  for (const token of [old.token, fresh]) assert.equal((await put(token, [row('2026-06-15', 1)])).status, 401);
  assert.equal((await put(second, [row('2026-06-15', 1)])).status, 200);
});

test('made-up tools cannot swell the board', async () => {
  const { token } = await newGroup();
  const tools = (n) => Array.from({ length: n }, (_, i) => row('2026-06-15', 1, { tool: `t${i}` }));
  assert.equal((await put(token, tools(50))).status, 200);
  const more = await put(token, tools(51));
  assert.deepEqual([more.status, more.error], [400, 'too many different tools']);
});

test('a signed-out computer that comes back keeps its place', async () => {
  const { groupId, code } = await newGroup();
  const first = (await join(code, 'Bob')).token;
  const second = (await addComputer(first)).token;
  await put(first, [row('2026-06-15', 40)]);
  await put(second, [row('2026-06-15', 100)]);
  // The second one is signed out, works on, and returns.
  await reset(first);
  const back = await api('POST', '/api/devices/join', { code: await deviceCode(first), old: second });
  assert.equal(back.status, 201);
  await put(back.token, [row('2026-06-15', 150)]);
  assert.equal((await member(groupId, 'Bob')).today.tokens, 190);
  // The first computer has its place in the members hash.
  await reset(back.token);
  const firstBack = await api('POST', '/api/devices/join', { code: await deviceCode(back.token), old: first });
  await put(firstBack.token, [row('2026-06-15', 60)]);
  assert.equal((await member(groupId, 'Bob')).today.tokens, 210);
  assert.equal((await put(second, [row('2026-06-15', 1)])).status, 401);
});

test("someone else's old token gives no place", async () => {
  const { groupId, code } = await newGroup();
  const bob = (await join(code, 'Bob')).token;
  const eve = (await join(code, 'Eve')).token;
  await put(bob, [row('2026-06-15', 10)]);
  const joined = await api('POST', '/api/devices/join', { code: await deviceCode(eve), old: bob });
  assert.equal(joined.name, 'Eve');
  assert.equal((await put(bob, [row('2026-06-15', 11)])).status, 200);
  assert.equal((await member(groupId, 'Bob')).today.tokens, 11);
  assert.equal((await api('POST', '/api/devices/join', { code: await deviceCode(eve), old: 'x' })).status, 400);
});

test('names that older servers took can be managed', async () => {
  for (const [stored, typed] of [['Dana  Lee', 'Dana Lee'], ['Ｄａｎａ', 'dana'], ['Dаna', 'Dаna']]) {
    const { groupId, code } = await newGroup();
    await redis.hset(`ta:members:${groupId}`, { [`n:${stored.toLowerCase()}`]: { uid: `old-${groupId}`, name: stored } });
    assert.equal((await manage(groupId, 'rejoin', { name: typed })).status, 200, stored);
    if (stored !== typed) {
      const joined = await join(code, typed);
      assert.equal(joined.name, stored, JSON.stringify(joined));
    }
    assert.equal((await manage(groupId, 'remove', { name: stored })).status, 200, stored);
    assert.equal((await manage(groupId, 'remove', { name: stored })).status, 404, stored);
  }
});

test('a member removed during a request stays removed', async () => {
  const requests = {
    sync: ({ token }) => () => put(token, [row('2026-06-15', 5)]),
    'first request of an old token': async ({ token, groupId }) => {
      const key = `ta:token:${sha256(token)}`;
      const { v, ...old } = redis.data.get(key);
      redis.data.set(key, old);
      redis.data.get(`ta:members:${groupId}`).set('n:bob', { uid: old.uid, name: 'Bob' });
      return () => put(token, [row('2026-06-15', 5)]);
    },
    'sign out others': ({ token }) => () => reset(token),
    'add a computer': async ({ token }) => {
      const code = await deviceCode(token);
      return () => joinDevice(code);
    },
    rejoin: async ({ groupId, code }) => {
      await manage(groupId, 'rejoin', { name: 'Bob' });
      return () => join(code, 'Bob');
    },
  };
  for (const [what, prepare] of Object.entries(requests)) {
    // The removal happens right before command number n of the request.
    for (let n = 1, done = true; done; n += 1) {
      const { groupId, code } = await newGroup();
      const { token } = await join(code, 'Bob');
      const second = (await addComputer(token)).token;
      const request = await prepare({ token, groupId, code });
      done = false;
      let count = 0;
      redis.before = async () => {
        count += 1;
        if (count !== n) return;
        redis.before = undefined;
        done = true;
        await manage(groupId, 'remove', { name: 'Bob' });
      };
      const answer = await request();
      redis.before = undefined;
      if (!done) break;
      const where = `${what}, command ${n}`;
      // A rejoin that starts after the removal is a new member, which is fine.
      if (what === 'rejoin' && answer.status === 201 && (await put(answer.token, [row('2026-06-15', 1)])).status === 200) continue;
      assert.equal(redis.data.get(`ta:members:${groupId}`).size, 1, where);
      assert.equal(redis.data.get(`ta:devices:${groupId}`)?.size ?? 0, 0, where);
      assert.equal(redis.data.get(`ta:summary:${groupId}`)?.size ?? 0, 0, where);
      assert.deepEqual([...redis.data.keys()].filter((key) => key.startsWith(`ta:usage:${groupId}`)), [], where);
      for (const t of [token, second, answer.token].filter(Boolean)) {
        assert.equal((await put(t, [row('2026-06-15', 5)])).status, 401, where);
      }
    }
  }
});

test('a copied log without prices does not hide the cost', async () => {
  const { groupId, code } = await newGroup();
  const first = (await join(code, 'Bob')).token;
  const second = (await addComputer(first)).token;
  await put(first, [row('2026-06-15', 100, { costUSD: 0 })]);
  await put(second, [row('2026-06-15', 100, { costUSD: 5 })]);
  const { today } = await member(groupId, 'Bob');
  assert.deepEqual([today.tokens, today.costUSD], [100, 5]);
  // Same counts from another model are other work.
  await put(second, [row('2026-06-15', 100, { model: 'another', costUSD: 5 })]);
  assert.equal((await member(groupId, 'Bob')).today.tokens, 200);
});

test('a sync writes only the days that changed', async () => {
  const { token } = await newGroup();
  const days = [row('2026-06-13', 1), row('2026-06-14', 2), row('2026-06-15', 3)];
  await put(token, days);
  const written = [];
  redis.before = (name, [key, fields]) => {
    if (name === 'hset' && key.startsWith('ta:usage')) written.push(...Object.keys(fields));
  };
  await put(token, [...days.slice(0, 2), row('2026-06-15', 4)]);
  redis.before = undefined;
  assert.deepEqual(written.sort(), ['2026-06-15:claude', 'synced']);
});

test('two computers added at once never exceed five', async () => {
  const { token } = await newGroup();
  for (let i = 0; i < 3; i += 1) await addComputer(token);
  const codes = [await deviceCode(token), await deviceCode(token)];
  const results = await Promise.all(codes.map(joinDevice));
  const joined = results.filter((r) => r.status === 201).length;
  assert.ok(joined <= 1, 'only one place was left');
  for (const r of results) if (r.status !== 201) assert.deepEqual([r.status, r.error], [409, 'too many computers']);
  // A refused computer leaves no token and no place behind.
  const tokens = [...redis.data.keys()].filter((key) => key.startsWith('ta:token:')).length;
  assert.equal(tokens, 4 + joined);
  const slots = [...redis.data].filter(([key]) => key.startsWith('ta:devices:')).reduce((n, [, hash]) => n + hash.size, 0);
  assert.equal(slots, 3 + joined);
});

test('signing the others out frees all their places, also from a second computer', async () => {
  const { token } = await newGroup();
  const second = (await addComputer(token)).token;
  assert.equal((await reset(second)).signedOut, 1);
  const statuses = [];
  for (let i = 0; i < 4; i += 1) statuses.push((await addComputer(second)).status);
  assert.deepEqual(statuses, [201, 201, 201, 201], 'one computer can sync, so four more fit');
  assert.equal((await addComputer(second)).status, 409);
});

test('signing the others out also ends a link one of them made', async () => {
  const { token } = await newGroup();
  const lost = (await addComputer(token)).token;
  const pending = await deviceCode(lost);
  await reset(token);
  assert.equal((await joinDevice(pending)).status, 404);
});

const many = (date, n, from = 0) => Array.from({ length: n }, (_, i) => row(date, 1, { model: `m${from + i}` }));

test('an upload holds at most 5000 rows', async () => {
  const { groupId, token } = await newGroup();
  assert.equal(MAX_ROWS, 5000);
  assert.equal((await put(token, many('2026-06-15', 5001))).status, 400);
  assert.equal((await member(groupId)).total.tokens, 0);
  assert.equal((await put(token, many('2026-06-15', 5000))).stored, 5000);
});

test('one computer stores at most 20000 rows', async () => {
  const { groupId, token } = await newGroup();
  assert.equal(MAX_STORED_ROWS, 20_000);
  for (const date of ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04']) {
    assert.equal((await put(token, many(date, 5000))).status, 200);
  }
  const more = await put(token, [row('2026-06-05', 1)]);
  assert.deepEqual([more.status, more.error], [400, 'too much history for one computer']);
  assert.equal((await member(groupId)).total.tokens, 20_000, 'nothing of the refused upload is kept');
  assert.equal((await put(token, many('2026-06-04', 5000))).status, 200, 'sending a day again is no growth');
  const second = (await addComputer(token)).token;
  assert.equal((await put(second, [row('2026-06-05', 1)])).status, 200, 'the cap is per computer');
});

test('without a create key nobody can create or manage', async () => {
  const { groupId } = await newGroup();
  for (const createKey of [undefined, '']) {
    app = createRoutes({ redis, createKey });
    for (const headers of [{}, { 'x-create-key': '' }, { 'x-create-key': 'undefined' }, owner]) {
      const body = { groupName: 'Crew', memberName: 'owner', timezone: 'Etc/UTC' };
      assert.equal((await api('POST', '/api/groups', body, headers)).status, 403);
      assert.equal((await manage(groupId, 'invite', {}, headers)).status, 403);
    }
  }
});

test('the database holds tokens and codes only as hashes', async () => {
  const { groupId, code, token } = await newGroup();
  const friend = await join(code, 'friend');
  const unused = await deviceCode(token);
  const second = await addComputer(token);
  const next = (await manage(groupId, 'invite')).code;
  await put(second.token, [row('2026-06-15', 1)]);
  const stored = dump();
  for (const secret of [code, next, unused, token, friend.token, second.token, KEY]) {
    assert.ok(!stored.includes(secret));
  }
  for (const secret of [next, unused, token, friend.token, second.token]) {
    assert.ok(stored.includes(sha256(secret)), 'the dump must see what is stored');
  }
});

test('the board gives away no code, token or hash', async () => {
  const { groupId, code, token } = await newGroup();
  const second = await addComputer(token);
  const unused = await deviceCode(token);
  await put(second.token, [row('2026-06-15', 1)]);
  for (const path of [`/api/board/${groupId}`, `/board/${groupId}`, `/api/stats/${groupId}`]) {
    const body = await (await send('GET', path)).text();
    for (const secret of [code, token, second.token, unused, KEY]) {
      assert.ok(!body.includes(secret), path);
      assert.ok(!body.includes(sha256(secret)), path);
    }
  }
});

// The headers every answer carries; pages add the policy that forbids scripts.
function checkHeaders(res, what) {
  assert.equal(res.headers.get('cache-control'), 'no-store', what);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer', what);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', what);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex', what);
  if (res.headers.get('content-type').startsWith('text/html')) {
    const policy = res.headers.get('content-security-policy');
    assert.match(policy, /^default-src 'none'; style-src 'unsafe-inline'(; img-src data:)?$/, what);
  }
}

test('security headers are on every route and every kind of answer', async () => {
  const { groupId, code, token } = await newGroup();
  const zero = '0'.repeat(32);
  const pending = await deviceCode(token);
  const big = 'x'.repeat(2 * 1024 * 1024 + 1);
  const cases = [
    [200, 'GET', '/'],
    [200, 'GET', '/join'],
    [200, 'GET', '/device'],
    [200, 'GET', '/privacy'],
    [200, 'GET', `/board/${groupId}`],
    [200, 'GET', `/api/board/${groupId}`],
    [200, 'GET', `/api/stats/${groupId}`],
    [200, 'GET', '/api/devices', undefined, bearer(token)],
    [404, 'POST', '/api/devices/sign-out', { id: 'first' }, bearer(token)],
    [404, 'GET', `/board/${zero}`],
    [404, 'GET', `/api/board/${zero}`],
    [404, 'GET', '/nothing'],
    [404, 'GET', '/api/nothing'],
    [201, 'POST', '/api/groups', { groupName: 'B', memberName: 'b', timezone: 'Etc/UTC' }, owner],
    [403, 'POST', '/api/groups', {}],
    [201, 'POST', '/api/join', { code, name: 'friend' }],
    [409, 'POST', '/api/join', { code, name: 'friend' }],
    [200, 'PUT', '/api/usage', { rows: [] }, bearer(token)],
    [400, 'PUT', '/api/usage', 'not json', bearer(token)],
    [401, 'PUT', '/api/usage', { rows: [] }],
    [413, 'PUT', '/api/usage', big, bearer(token)],
    [201, 'POST', '/api/devices', undefined, bearer(token)],
    [201, 'POST', '/api/devices/join', { code: pending }],
    [200, 'POST', '/api/devices/reset', undefined, bearer(token)],
    [200, 'POST', `/api/groups/${groupId}/rename`, { groupName: 'New' }, owner],
    [200, 'POST', `/api/groups/${groupId}/rejoin`, { name: 'friend' }, owner],
    [200, 'POST', `/api/groups/${groupId}/remove`, { name: 'friend' }, owner],
    [201, 'POST', `/api/groups/${groupId}/invite`, {}, owner],
  ];
  for (const [status, method, path, body, headers] of cases) {
    const res = await send(method, path, body, headers);
    assert.equal(res.status, status, `${method} ${path}`);
    checkHeaders(res, `${method} ${path} ${status}`);
  }
  for (const path of ['/', '/join', '/device', '/privacy', `/board/${groupId}`, '/nothing']) {
    const res = await send('GET', path);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/, path);
  }
  const address = { 'x-real-ip': '203.0.113.9' };
  for (let i = 0; i < 120; i += 1) await send('GET', '/', undefined, address);
  checkHeaders(await send('GET', '/', undefined, address), '429');
});

test('a server error says nothing about its cause, a used up quota answers 503', async (t) => {
  const { groupId, token } = await newGroup();
  const logged = t.mock.method(console, 'error', () => {});
  let message;
  redis.get = redis.hgetall = async () => {
    throw new Error(message);
  };
  for (const [status, text, shown] of [
    [500, 'connection to 10.0.0.1 refused', /server error|went wrong/],
    [503, 'ERR max requests limit exceeded. Limit: 500000, Usage: 500000', /quota/],
    [503, 'ERR max daily request limit exceeded', /quota/],
    [503, 'ERR max monthly bandwidth limit exceeded', /quota/],
  ]) {
    message = `${text}, command was: ["hset","private"]`;
    for (const [method, path, body, headers] of [
      ['GET', `/api/board/${groupId}`],
      ['GET', `/board/${groupId}`],
      ['PUT', '/api/usage', { rows: [] }, bearer(token)],
    ]) {
      const res = await send(method, path, body, headers);
      assert.equal(res.status, status, `${text} ${path}`);
      checkHeaders(res, `${path} ${status}`);
      const answer = await res.text();
      assert.match(answer, shown);
      assert.ok(!answer.includes('10.0.0.1'));
      assert.ok(!String(logged.mock.calls.at(-1).arguments).includes('private'));
    }
  }
});

test('expiry: a rejoin lasts 7 days and a computer link 1 hour, each for one use', async () => {
  const { groupId, code, token } = await newGroup();
  await join(code, 'Bob');
  const week = 7 * 24 * 60 * 60;

  await manage(groupId, 'rejoin', { name: 'Bob' });
  pass(week - 1);
  assert.equal((await join(code, 'Bob')).status, 201);
  assert.equal((await join(code, 'Bob')).status, 409);
  await manage(groupId, 'rejoin', { name: 'Bob' });
  pass(week);
  assert.equal((await join(code, 'Bob')).status, 409);

  const early = await deviceCode(token);
  pass(60 * 60 - 1);
  assert.equal((await joinDevice(early)).status, 201);
  const late = await deviceCode(token);
  pass(60 * 60);
  assert.equal((await joinDevice(late)).status, 404);
});

const from = (address, extra = {}) => ({ 'x-real-ip': address, ...extra });
const statuses = async (n, request) => {
  const seen = [];
  for (let i = 0; i < n; i += 1) seen.push((await request()).status);
  return seen;
};

test('one address gets 120 requests a minute, others are not affected', async () => {
  const get = (headers) => () => send('GET', '/', undefined, headers);
  assert.deepEqual(new Set(await statuses(120, get(from('198.51.100.1')))), new Set([200]));
  const refused = await get(from('198.51.100.1'))();
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '60');
  assert.match(await refused.text(), /too many requests/i);
  assert.equal((await get(from('198.51.100.2'))()).status, 200);

  pass(59);
  assert.equal((await get(from('198.51.100.1'))()).status, 429);
  pass(1);
  assert.equal((await get(from('198.51.100.1'))()).status, 200, 'a new minute starts over');
});

test('guessing codes and the create key gets 20 tries a minute', async () => {
  const wrong = [
    ['/api/join', { code: '0'.repeat(32), name: 'x' }, {}, 404],
    ['/api/devices/join', { code: '0'.repeat(32) }, {}, 404],
    ['/api/devices', undefined, bearer('0'.repeat(64)), 401],
    ['/api/devices/reset', undefined, bearer('0'.repeat(64)), 401],
    ['/api/groups', {}, { 'x-create-key': 'guess' }, 403],
    [`/api/groups/${'0'.repeat(32)}/invite`, {}, { 'x-create-key': 'guess' }, 403],
  ];
  for (const [i, [path, body, headers, status]] of wrong.entries()) {
    const request = () => send('POST', path, body, from(`192.0.2.${i}`, headers));
    assert.deepEqual(await statuses(21, request), [...Array(20).fill(status), 429], path);
  }
});

test('without an address header there is no limit, and a proxy chain counts by its first', async () => {
  const get = (headers) => () => send('GET', '/', undefined, headers);
  assert.deepEqual(new Set(await statuses(130, get({}))), new Set([200]));
  const guess = () => send('POST', '/api/join', { code: '0'.repeat(32), name: 'x' });
  assert.deepEqual(new Set(await statuses(30, guess)), new Set([404]));

  await statuses(120, get({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }));
  assert.equal((await get({ 'x-forwarded-for': '203.0.113.5, 10.0.0.2' })()).status, 429);
});

test('the owner can rename a group', async () => {
  const { groupId, code, token } = await newGroup();
  const rename = (groupName, headers = owner, gid = groupId) => manage(gid, 'rename', { groupName }, headers);
  assert.deepEqual(await rename('  Night   shift '), { status: 200, groupName: 'Night shift' });
  assert.equal((await board(groupId)).groupName, 'Night shift');
  assert.match(await (await send('GET', `/board/${groupId}`)).text(), /Night shift/);
  assert.equal((await rename('<b>')).status, 400);
  assert.equal((await rename('x'.repeat(41))).status, 400);
  assert.equal((await rename('x'.repeat(40))).status, 200);
  assert.equal((await rename('Other', bearer(token))).status, 403);
  assert.equal((await rename('Other', owner, '0'.repeat(32))).status, 404);
  const added = await join(code, 'late');
  assert.deepEqual([added.status, added.groupName], [201, 'x'.repeat(40)], 'the invite still works');
});

test('names are folded, and look-alike or invisible ones are refused', async () => {
  const { groupId, code } = await newGroup();
  const stored = async (name) => {
    const res = await join(code, name);
    assert.equal(res.status, 201, JSON.stringify(name));
  };
  const refused = async (name, status = 400) => assert.equal((await join(code, name)).status, status, JSON.stringify(name));

  // Full-width letters are the same name as plain ones.
  await stored('\uFF21\uFF4C\uFF49\uFF43\uFF45');
  await refused('alice', 409);
  await refused('ALICE', 409);
  await stored('\u5C0F\u660E');
  await stored('Jos\u00E9 Mu\u00F1oz');
  // The same letters written as two code points.
  await refused('Jose\u0301 Mun\u0303oz', 409);
  await stored('\u0418\u0432\u0430\u043D');
  await stored('a.b_c-1 2');
  await stored('x'.repeat(24));

  for (const bad of [
    'Al\u200Bice2', // zero-width space
    'bob\u200D', // zero-width joiner
    'bo\u00ADb', // soft hyphen
    'bob\u3164', // Hangul filler
    'bob\uFE0F', // variation selector
    'bob\u202Eeve', // right-to-left override
    '\u0410lice', // Cyrillic A, Latin rest
    'P\u03B1ul', // Greek alpha
    'x'.repeat(25),
    '',
    '   ',
    '.hidden',
    'tab\tname',
    '<script>',
    7,
  ]) {
    await refused(bad);
  }
  assert.ok((await board(groupId)).members.some((m) => m.name === 'Alice'));
});

test('tools are shown by name, unknown ones by id, and only those in use', async () => {
  const { groupId, token } = await newGroup();
  assert.deepEqual((await board(groupId)).labels, {});
  const tools = ['claude', 'codex', 'copilot', 'gemini', 'pi', 'opencode', 'newtool'];
  await put(token, tools.map((tool) => row('2026-06-15', 1, { tool })));
  const names = ['Claude Code', 'Codex', 'GitHub Copilot', 'Gemini CLI', 'pi-agent', 'OpenCode', 'newtool'];
  assert.deepEqual((await board(groupId)).labels, Object.fromEntries(tools.map((tool, i) => [tool, names[i]])));
  const page = await (await send('GET', `/board/${groupId}`)).text();
  for (const name of names) assert.ok(page.includes(name), name);
});

test('two groups stay apart', async () => {
  const a = await newGroup();
  const b = await newGroup();
  const inA = await join(a.code, 'sam');
  const inB = await join(b.code, 'sam');
  await put(inA.token, [row('2026-06-15', 5)]);
  await put(inB.token, [row('2026-06-15', 9, { tool: 'codex' })]);
  assert.equal((await member(a.groupId, 'sam')).total.tokens, 5);
  assert.equal((await member(b.groupId, 'sam')).total.tokens, 9);
  assert.deepEqual(Object.keys((await board(a.groupId)).labels), ['claude']);

  await manage(a.groupId, 'rejoin', { name: 'sam' });
  assert.equal((await join(b.code, 'sam')).status, 409, 'a permit holds in its own group only');
  await manage(a.groupId, 'remove', { name: 'sam' });
  assert.equal((await put(inB.token, [row('2026-06-15', 10, { tool: 'codex' })])).status, 200);
  assert.equal((await member(b.groupId, 'sam')).total.tokens, 10);
  await manage(a.groupId, 'invite');
  assert.equal((await join(b.code, 'pat')).status, 201);
  await manage(a.groupId, 'rename', { groupName: 'Only A' });
  assert.equal((await board(b.groupId)).groupName, 'Crew');
});

test('a removed member cannot sync or come back into the old history', async () => {
  const { groupId, code } = await newGroup();
  const bob = await join(code, 'Bob');
  await put(bob.token, [row('2026-06-15', 5)]);
  await manage(groupId, 'remove', { name: 'bob' });
  const refused = await put(bob.token, [row('2026-06-15', 6)]);
  assert.deepEqual([refused.status, refused.error], [401, 'not authorized']);
  assert.equal((await api('POST', '/api/devices', undefined, bearer(bob.token))).status, 401);
  assert.equal(await member(groupId, 'Bob'), undefined);
  await join(code, 'Bob');
  assert.equal((await member(groupId, 'Bob')).total.tokens, 0);
  assert.equal((await put(bob.token, [])).status, 401);
});

const RANGE_KEYS = ['yesterday', 'thisWeek', 'thisMonth'];
const rangesOf = async (gid) => {
  const m = await member(gid);
  return RANGE_KEYS.map((key) => m[key].tokens);
};

// Each day holds its own power of ten, so a sum shows which days are in it.
for (const [today, why, rows, want] of [
  ['2026-06-15', 'a Monday', { '2026-06-15': 1, '2026-06-14': 10, '2026-06-01': 100, '2026-05-31': 1000 }, [10, 1, 111]],
  ['2026-06-14', 'a Sunday', { '2026-06-14': 1, '2026-06-08': 10, '2026-06-07': 100 }, [0, 11, 111]],
  ['2026-07-01', 'the 1st', { '2026-07-01': 1, '2026-06-30': 10, '2026-06-29': 100, '2026-06-28': 1000 }, [10, 111, 1]],
  ['2026-05-31', 'the 31st', { '2026-05-31': 1, '2026-05-01': 10, '2026-04-30': 100 }, [0, 1, 11]],
  ['2026-01-01', 'new year', { '2026-01-01': 1, '2025-12-31': 10, '2025-12-29': 100, '2025-12-28': 1000 }, [10, 111, 1]],
]) {
  test(`yesterday, this week and this month on ${today}: ${why}`, async () => {
    setNow(`${today}T04:00:00Z`);
    const { groupId, token } = await newGroup();
    await put(token, Object.entries(rows).map(([date, n]) => row(date, n)));
    assert.deepEqual(await rangesOf(groupId), want);
  });
}

test('the new ranges follow the group zone, without a new upload', async () => {
  setNow('2026-05-31T15:59:00Z'); // 23:59 on Sunday the 31st in Kuala Lumpur.
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-05-31', 1), row('2026-05-30', 10), row('2026-05-01', 100)]);
  assert.deepEqual(await rangesOf(groupId), [10, 11, 111]);
  setNow('2026-05-31T16:00:00Z');
  assert.deepEqual(await rangesOf(groupId), [1, 0, 0]);
});

test('tokens without a price are counted, free models are not', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [
    row('2026-06-15', 100, { costUSD: 2 }),
    row('2026-06-15', 30, { model: 'mystery', costUSD: 0 }),
    row('2026-06-15', 500, { tool: 'opencode', model: 'some-model-free', costUSD: 0 }),
    row('2026-06-15', 500, { tool: 'opencode', model: 'vendor/model:free', costUSD: 0 }),
    row('2026-06-15', 500, { tool: 'dsh', model: 'Local-IQ3_S.gguf', costUSD: 0 }),
    row('2026-04-01', 7, { model: 'mystery', costUSD: 0 }),
  ]);
  const m = await member(groupId);
  assert.deepEqual([m.today.tokens, m.today.unpriced, m.total.unpriced], [1630, 30, 37]);
  assert.deepEqual([m.today.tools.claude.unpriced, m.today.tools.opencode.unpriced], [30, 0]);
  assert.equal(m.history.claude.unpriced[29], 30);
  assert.equal(m.history.opencode.unpriced, undefined);
});

test('a price from the other computer also ends the missing price', async () => {
  const { groupId, token } = await newGroup();
  const second = (await addComputer(token)).token;
  await put(token, [row('2026-06-15', 100, { costUSD: 0 })]);
  assert.equal((await member(groupId)).today.unpriced, 100);
  await put(second, [row('2026-06-15', 100, { costUSD: 5 })]);
  const { today } = await member(groupId);
  assert.deepEqual([today.tokens, today.costUSD, today.unpriced], [100, 5, 0]);
});

test('a summary from before 0.4.0 still adds up', async () => {
  const { groupId, token } = await newGroup();
  await put(token, []);
  const key = `ta:summary:${groupId}`;
  const [uid] = Object.keys(await redis.hgetall(key));
  const old = { at: NOON, days: { '2026-06-15': { claude: [5, 5, 1] } }, older: { claude: [7, 7, 1] }, run: { end: '2026-06-15', days: 1 } };
  await redis.hset(key, { [uid]: old });
  const m = await member(groupId);
  assert.deepEqual([m.today.unpriced, m.total.tokens, m.total.unpriced], [0, 12, 0]);
});

const stats = (gid) => api('GET', `/api/stats/${gid}`);

test('stats: models per period, records and the year', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [
    row('2026-06-15', 5, { model: 'opus', cacheReadTokens: 95, costUSD: 1.23456 }),
    row('2026-06-15', 40, { model: 'mystery', costUSD: 0 }),
    row('2026-06-14', 30, { model: 'opus', tool: 'opencode' }),
    row('2026-06-13', 900, { model: 'opus' }),
    row('2026-06-02', 1, { model: 'opus' }),
    row('2024-01-03', 1), row('2024-01-02', 1), row('2024-01-01', 1), row('2023-12-31', 1),
    row('2026-06-16', 9999), // Not here yet.
  ]);
  const { today, from, members: [m] } = await stats(groupId);
  assert.deepEqual([today, m.name], ['2026-06-15', 'owner']);
  assert.deepEqual(m.models.today, [['claude', 'opus', 100, 5, 1.2346, 0], ['claude', 'mystery', 40, 40, 0, 40]]);
  assert.deepEqual(m.models.yesterday, [['opencode', 'opus', 30, 30, 1, 0]]);
  assert.equal(m.models.total.find(([, model]) => model === 'm')[2], 4);
  assert.deepEqual(m.best, { date: '2026-06-13', tokens: 900 });
  assert.deepEqual(m.streak, { days: 4, end: '2024-01-03' });
  assert.equal(m.active, 8);
  // 53 weeks from a Monday, and 2026-06-15 is a Monday itself.
  assert.equal(from, '2025-06-16');
  assert.equal(new Date(from).getUTCDay(), 1);
  assert.equal(m.year.length, 52 * 7 + 1);
  assert.deepEqual(m.year.slice(-3), [900, 30, 140]);
});

test('stats add computers up, but not copied logs', async () => {
  const { groupId, token } = await newGroup();
  const second = (await addComputer(token)).token;
  await put(token, [row('2026-06-15', 100, { costUSD: 0 }), row('2026-06-14', 1)]);
  await put(second, [row('2026-06-15', 100, { costUSD: 5 }), row('2026-06-14', 2)]);
  const [m] = (await stats(groupId)).members;
  assert.deepEqual(m.models.today, [['claude', 'm', 100, 100, 5, 0]]);
  assert.deepEqual(m.year.slice(-2), [3, 100]);
});

test('stats are kept for ten minutes, but not past midnight or for a removed member', async () => {
  const { groupId, code, token } = await newGroup();
  const pal = await join(code, 'pal');
  await put(token, [row('2026-06-15', 1)]);
  await put(pal.token, [row('2026-06-15', 2)]);
  await stats(groupId);
  await put(token, [row('2026-06-15', 50)]);
  const before = redis.calls;
  const kept = await stats(groupId);
  assert.equal(redis.calls - before, 3, 'a kept result costs three commands');
  assert.equal(kept.members.find((m) => m.name === 'owner').best.tokens, 1);

  await manage(groupId, 'remove', { name: 'pal' });
  assert.deepEqual((await stats(groupId)).members.map((m) => m.name), ['owner']);
  pass(601);
  assert.equal((await stats(groupId)).members[0].best.tokens, 50);

  setNow('2026-06-15T15:59:59Z');
  await stats(groupId);
  setNow('2026-06-15T16:00:00Z');
  const next = await stats(groupId);
  assert.deepEqual([next.today, next.members[0].models.yesterday.length], ['2026-06-16', 1]);
});

test('stats of nobody, of nothing and with made-up models', async () => {
  assert.equal((await stats('0'.repeat(32))).status, 404);
  const { groupId, token } = await newGroup();
  const [empty] = (await stats(groupId)).members;
  assert.deepEqual([empty.best, empty.streak, empty.active, empty.models.total], [null, null, 0, []]);
  pass(601);
  await put(token, Array.from({ length: 500 }, (_, i) => row('2026-06-15', i + 1, { model: `made up ${i}` })));
  const [m] = (await stats(groupId)).members;
  assert.equal(m.models.total.length, 30);
  assert.equal(m.models.total[0][1], 'made up 499');
});

test('a member sees their computers and can sign one out', async () => {
  const { groupId, code, token } = await newGroup();
  const second = (await addComputer(token)).token;
  const third = (await addComputer(token)).token;
  await put(token, []);
  pass(60);
  await put(second, []);
  const list = async (t) => (await api('GET', '/api/devices', undefined, bearer(t))).devices;
  const mine = await list(token);
  assert.deepEqual(mine.map((d) => [d.current, d.syncedAt]), [
    [true, NOON.replace('Z', '.000Z')],
    [false, '2026-06-15T04:01:00.000Z'],
    [false, null],
  ]);
  assert.equal(mine[0].id, 'first');
  assert.equal((await list(second))[0].id, mine[1].id, 'each computer sees itself first');

  const out = (t, id) => api('POST', '/api/devices/sign-out', { id }, bearer(t));
  assert.equal((await out(token, 'first')).status, 404, 'not this one');
  assert.equal((await out(token, mine[1].id)).status, 200);
  assert.equal((await out(token, mine[1].id)).status, 404, 'gone already');
  assert.equal((await put(second, [])).status, 401);
  assert.equal((await put(third, [])).status, 200);
  for (const id of ['x', '', null, '__proto__']) assert.equal((await out(token, id)).status, 400, String(id));

  // The first computer can be signed out from another one.
  assert.equal((await out(third, 'first')).status, 200);
  assert.equal((await put(token, [])).status, 401);
  assert.equal((await list(third)).length, 1);

  // Nobody reaches the computers of someone else.
  const pal = (await join(code, 'pal')).token;
  assert.equal((await out(pal, (await list(third))[0].id)).status, 404);
  assert.equal((await put(third, [])).status, 200);
  assert.equal((await api('GET', '/api/devices')).status, 401);
  assert.equal((await member(groupId)).name, 'owner');
});
