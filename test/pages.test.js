// The web pages, without Docker: the real routes on an in-memory Redis.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { boardPage } from '../server/src/board-page.js';
import { buildBoard } from '../server/src/board.js';
import { createRoutes } from '../server/src/routes.js';
import { sha256 } from '../server/src/store.js';
import { createFakeRedis } from './fake-redis.js';

const KEY = 'create-key';
const NOW = new Date('2026-06-15T04:00:00Z'); // 12:00 in Kuala Lumpur
const owner = { 'x-create-key': KEY };
const bearer = (token) => ({ authorization: `Bearer ${token}` });

let redis;
let app;
beforeEach(() => {
  redis = createFakeRedis();
  app = createRoutes({ redis, createKey: KEY, now: () => NOW });
});

async function api(method, path, body, headers = {}) {
  const res = await app.request(path, { method, headers, body: body && JSON.stringify(body) });
  assert.ok(res.ok, `${method} ${path}: ${res.status}`);
  return res.json();
}
async function get(path) {
  const res = await app.request(path);
  return { status: res.status, headers: res.headers, body: await res.text() };
}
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
const newGroup = () =>
  api('POST', '/api/groups', { groupName: 'Crew', memberName: 'owner', timezone: 'Asia/Kuala_Lumpur' }, owner);
const put = (token, rows) => api('PUT', '/api/usage', { rows }, bearer(token));

// The part of a board page for one period.
const panel = (body, id) => body.split(`id="${id}">`)[1].split('</section>')[0];
const names = (part) => [...part.matchAll(/<div class="who">([^<]*)<small>/g)].map((m) => m[1]);

function assertSafe(res, path) {
  const { headers, body } = res;
  assert.equal(headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; img-src data:", path);
  assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
  assert.equal(headers.get('referrer-policy'), 'no-referrer', path);
  assert.equal(headers.get('cache-control'), 'no-store', path);
  assert.equal(headers.get('x-robots-tag'), 'noindex', path);
  assert.match(headers.get('content-type'), /^text\/html/, path);
  assert.ok(!/<script|<img|\son\w+=/i.test(body), `${path} holds no script or image`);
  assert.match(body, /<link rel="icon" href="data:image\/svg\+xml,/, path);
  for (const name of ['og:title', 'og:description', 'og:type']) assert.ok(body.includes(`property="${name}"`), `${path} ${name}`);
  assert.match(body, /<meta name="description"/, path);
}

test('a hostile name is written as text', () => {
  const evil = `<img src=x onerror=alert(1)>"'&</style><script>`;
  const summary = { at: null, days: { '2026-06-14': { [evil]: [5, 5, 1] } }, older: {}, run: { end: null, days: 0 } };
  const board = buildBoard({ name: evil, timezone: 'UTC' }, [{ name: evil, summary }], NOW);
  for (const by of ['tokens', 'fresh', 'costUSD']) {
    const body = String(boardPage(board, { by }));
    assert.ok(!body.includes('<img') && !body.includes('<script'), by);
    assert.ok(body.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'), by);
    assert.equal(body.split('</style>').length, 2);
  }
});

test('every page has the security headers, the icon and preview tags', async () => {
  const { groupId } = await newGroup();
  const pages = ['/', '/join', '/device', '/privacy', `/board/${groupId}`];
  for (const path of pages) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assertSafe(res, path);
  }
  const join = (await get('/join')).body;
  assert.ok(join.indexOf('You need a Windows or Linux PC') < join.indexOf('class="button"'));
  for (const text of ['<b>Link</b>', 'Run anyway', 'Smart App Control', 'href="/privacy"', '-setup.exe"', '/releases/tag/']) {
    assert.ok(join.includes(text), text);
  }
});

test('the join and device pages show the Linux command', async () => {
  const command = 'curl -fsSL https://raw.githubusercontent.com/404raishin/token-arena/main/install.sh | sh -s -- "&lt;this address&gt;"';
  assert.ok((await get('/join')).body.includes(`${command} --name yourname</pre>`));
  assert.ok((await get('/device')).body.includes(`${command}</pre>`));
});

test('the board page lists the computers of a member who has several', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-15', 1000)]);
  assert.ok(!(await get(`/board/${groupId}`)).body.includes('Computers of'));

  const { code } = await api('POST', '/api/devices', undefined, bearer(token));
  const second = await api('POST', '/api/devices/join', { code });
  await api('PUT', '/api/usage', { rows: [row('2026-06-15', 5000), row('2026-06-10', 70_000)], computer: 'laptop' }, bearer(second.token));
  const { body } = await get(`/board/${groupId}`);
  const list = (id) => [...panel(body, id).matchAll(/<li><span>([^·]*) · [^<]*<\/span><b>([^<]*)<\/b>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(list('today'), [['laptop', '5K'], ['Computer 1', '1K']]);
  assert.deepEqual(list('week'), [['laptop', '75K'], ['Computer 1', '1K']]);
  assert.deepEqual(names(panel(body, 'today')), ['owner']);
});

test('a board preview shows no names or figures', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-15', 123456)]);
  const { body } = await get(`/board/${groupId}`);
  const preview = body.match(/<meta (name="description"|property="og:)[^>]*>/g).join(' ');
  assert.ok(!/owner|123/.test(preview), preview);
});

test('by= changes order, totals and figures; an unknown value means tokens', async () => {
  const { groupId, code, token } = await newGroup();
  const other = await api('POST', '/api/join', { code, name: 'pal' });
  await put(token, [row('2026-06-15', 10, { cacheReadTokens: 1000, costUSD: 2 }), row('2026-06-14', 30), row('2026-06-05', 20)]);
  await put(other.token, [row('2026-06-15', 500, { costUSD: 9 }), row('2026-06-14', 50)]);
  const board = async (query) => (await get(`/board/${groupId}${query}`)).body;

  const cases = { tokens: ['owner', 'pal', '1,510'], fresh: ['pal', 'owner', '510'], costUSD: ['pal', 'owner', '$11.00'] };
  for (const [by, [first, second, total]] of Object.entries(cases)) {
    const body = await board(`?by=${by}`);
    const today = panel(body, 'today');
    assert.deepEqual(names(today), [first, second], by);
    assert.ok(today.includes(`<div class="total">${total}</div>`), `${by} total`);
    assert.match(today, new RegExp(`href="\\?by=${by}&period=today" aria-current="true"`));
    assert.equal(today.match(/aria-current/g).length, 1);
    assert.ok(today.includes('width: 100.00%'), by);
  }

  const today = panel(await board(''), 'today');
  assert.ok(today.includes('Yesterday: 80'));
  assert.ok(today.includes("Yesterday's winner: <b>pal</b> · 50"));
  assert.ok(today.includes('2-day streak'));
  // 1,590 in the last 7 days against 20 before them; only the owner has those.
  const week = panel(await board(''), 'week');
  assert.ok(week.includes('+7,850% vs the 7 days before'));
  assert.equal(week.match(/vs the 7 days before/g).length, 2, 'the group and the owner, not pal');
  assert.ok((await board('')).includes('Best day <span class="nowrap">2026-06-15</span> with 1,510.'));

  for (const query of ['?by=nonsense', '?by=__proto__', '?by=']) assert.equal(await board(query), await board(''), query);
});

test('a tiny drop reads 0%, not -0%', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [row('2026-06-05', 1000), row('2026-06-14', 998)]);
  const week = panel((await get(`/board/${groupId}`)).body, 'week');
  assert.ok(week.includes('>0% vs the 7 days before'));
  assert.ok(!week.includes('-0%'));
});

test('equal figures are ranked by name', async () => {
  const { groupId, code, token } = await newGroup();
  const zed = await api('POST', '/api/join', { code, name: 'Zed' });
  await put(token, [row('2026-06-14', 5)]);
  await put(zed.token, [row('2026-06-14', 5, { tool: 'codex' })]);
  const today = panel((await get(`/board/${groupId}`)).body, 'today');
  assert.deepEqual(names(today), ['Zed', 'owner']);
  assert.ok(today.includes("Yesterday's winner: <b>Zed</b>"));
});

test('an empty board says so', async () => {
  const { groupId } = await newGroup();
  const before = (await get(`/board/${groupId}`)).body;
  assert.ok(before.includes('No usage yet.') && before.includes('No usage in the last 30 days.'));
  assert.ok(!before.includes('NaN') && !before.includes("Yesterday's winner"));
  assert.ok(!before.includes('class="spark"'), 'nothing to draw');
  await api('POST', `/api/groups/${groupId}/remove`, { name: 'owner' }, owner);
  assert.ok((await get(`/board/${groupId}`)).body.includes('No members yet.'));
});

test('no invite code, token or device code anywhere', async () => {
  const { groupId, code, token } = await newGroup();
  await put(token, [row('2026-06-15', 5)]);
  const device = await api('POST', '/api/devices', undefined, bearer(token));
  const second = await api('POST', '/api/devices/join', { code: device.code });
  const pending = await api('POST', '/api/devices', undefined, bearer(token));
  const secrets = [code, token, device.code, second.token, pending.code, KEY];
  const all = secrets.concat(secrets.map(sha256));
  const paths = ['/', '/join', '/device', '/privacy', `/board/${groupId}`, `/board/${groupId}?by=fresh`, `/api/board/${groupId}`, `/board/${code}`];
  for (const path of paths) {
    const { body } = await get(path);
    for (const secret of all) assert.ok(!body.includes(secret), `${path} holds ${secret}`);
  }
});

test('50 busy members stay well under 500 KB', async () => {
  const { groupId, code, token } = await newGroup();
  const tokens = [token];
  for (let i = 1; i < 50; i += 1) {
    tokens.push((await api('POST', '/api/join', { code, name: `member with a long nam${String(i).padStart(2, '0')}` })).token);
  }
  const rows = [];
  for (let day = 0; day < 30; day += 1) {
    const date = new Date(NOW.getTime() - day * 86_400_000).toISOString().slice(0, 10);
    for (const tool of ['claude', 'codex', 'opencode', 'antigravity']) {
      rows.push(row(date, 987_654_321 + day, { tool, cacheReadTokens: 1e9, costUSD: 1234.5678 }));
    }
  }
  for (const t of tokens) await put(t, rows);
  for (const by of ['tokens', 'costUSD']) {
    const { body } = await get(`/board/${groupId}?by=${by}`);
    assert.equal(names(panel(body, 'total')).length, 50);
assert.ok(Buffer.byteLength(body) < 400_000, `${Buffer.byteLength(body)} bytes`);
  }
});

test('missing pages and groups get a page with a way home', async () => {
  const cases = [
    ['/nowhere', 'Page not found'],
    ['/board/nope', 'No such group'],
    [`/board/${'0'.repeat(32)}`, 'No such group'],
  ];
  for (const [path, title] of cases) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assertSafe(res, path);
    assert.ok(res.body.includes(`<h1>${title}</h1>`), path);
    assert.ok(res.body.includes('href="/"'), path);
  }
});

test('server errors get their own page', async (t) => {
  t.mock.method(console, 'error', () => {});
  const cases = [
    ['boom', 500, 'Something went wrong', 'The fault is on our side.'],
    ['ERR max requests limit exceeded', 503, 'Out of free quota', 'until the next day or month'],
  ];
  for (const [error, status, title, hint] of cases) {
    const broken = createRoutes({
      redis: { get: async () => Promise.reject(new Error(error)), hgetall: async () => null },
      createKey: KEY,
    });
    const res = await broken.request(`/board/${'0'.repeat(32)}`);
    const body = await res.text();
    assert.equal(res.status, status);
    assertSafe({ headers: res.headers, body }, `${status}`);
    assert.ok(body.includes(`<h1>${title}</h1>`) && body.includes(hint), body.slice(-600));
  }
});

test('the ranking links keep the period, and an unknown one means today', async () => {
  const { groupId } = await newGroup();
  const checked = async (query) =>
    (await (await app.request(`/board/${groupId}${query}`)).text()).match(/id="pick-(\w+)"[^>]*checked/g)?.join();
  assert.match(await checked('?by=fresh&period=month'), /^id="pick-month"/);
  assert.match(await checked('?period=nope'), /^id="pick-today"/);
});
