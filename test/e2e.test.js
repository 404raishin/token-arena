// End to end: real CLI processes, separate home folders, real server, real Redis.
// Needs `npm run setup` and `npm run redis:up` first.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = process.env.TOKEN_ARENA_CLI ?? join(root, 'cli', 'bin', 'token-arena.js');
const CCUSAGE = createRequire(join(root, 'cli', 'package.json')).resolve('ccusage/src/cli.js');
const PORT = Number(process.env.TEST_PORT ?? 18787);
const SERVER = `http://127.0.0.1:${PORT}`;
const CREATE_KEY = 'test-create-key';
const SECRET = 'SECRET-PROMPT-TEXT';
// Never taken from the environment: the cleanup deletes keys there.
const REDIS = { url: 'http://127.0.0.1:18079', token: 'local-test-token' };
const { Redis } = createRequire(join(root, 'server', 'package.json'))('@upstash/redis');

// The group's zone. It is near noon there now, so no run crosses its midnight,
// and it is not this machine's zone, so a client that ignores it is caught.
// Etc/GMT zones have no summer time and their sign is reversed.
const MACHINE_OFFSET = -new Date().getTimezoneOffset() / 60;
const OFFSET = Array.from({ length: 24 }, (_, i) => i - 11).find((offset) => {
  const hour = (new Date().getUTCHours() + offset + 24) % 24;
  return hour >= 9 && hour <= 15 && Math.abs(offset - MACHINE_OFFSET) >= 2;
});
const ZONE = OFFSET === 0 ? 'Etc/GMT' : `Etc/GMT${OFFSET > 0 ? '-' : '+'}${Math.abs(OFFSET)}`;

let server;
let alice;
let bob;
// Removed and cleaned up at the end, also when a test fails.
const homes = [];
const groups = new Set();

const dayInZone = (ms) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
// A time of day in the test zone, so many days ago. Just after and just before
// midnight are another date in other zones.
const at = (daysAgo, time) =>
  new Date(Date.parse(`${dayInZone(Date.now() - daysAgo * 86_400_000)}T${time}:00Z`) - OFFSET * 3_600_000);

function claudeLog(home, id, daysAgo, input, time = '00:30') {
  const dir = join(home, '.claude', 'projects', 'secret-project');
  mkdirSync(dir, { recursive: true });
  const timestamp = at(daysAgo, time).toISOString();
  const lines = [
    { type: 'user', timestamp, sessionId: id, cwd: '/secret/path', message: { role: 'user', content: SECRET } },
    {
      type: 'assistant',
      timestamp,
      sessionId: id,
      cwd: '/secret/path',
      requestId: `req-${id}`,
      message: {
        id: `msg-${id}`,
        model: 'claude-sonnet-4-5-20250929',
        content: [{ type: 'text', text: SECRET }],
        usage: { input_tokens: input, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000 },
      },
    },
  ];
  writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

function codexLog(home, id, daysAgo, model, input) {
  const timestamp = at(daysAgo, '00:30').toISOString();
  const [y, m, d] = timestamp.slice(0, 10).split('-');
  const dir = join(home, '.codex', 'sessions', y, m, d);
  mkdirSync(dir, { recursive: true });
  const usage = {
    input_tokens: input,
    cached_input_tokens: 80,
    output_tokens: 40,
    reasoning_output_tokens: 15,
    total_tokens: input + 40,
  };
  const lines = [
    { timestamp, type: 'session_meta', payload: { id, timestamp, cwd: '/secret/path' } },
    { timestamp, type: 'turn_context', payload: { model } },
    {
      timestamp,
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } },
    },
  ];
  writeFileSync(join(dir, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

function openCodeLog(home, id, daysAgo, input) {
  const dir = join(home, '.local', 'share', 'opencode', 'storage', 'message', `ses_${id}`);
  mkdirSync(dir, { recursive: true });
  const message = {
    id: `msg_${id}`,
    sessionID: `ses_${id}`,
    role: 'assistant',
    time: { created: at(daysAgo, '00:30').getTime() },
    modelID: 'claude-sonnet-4-5-20250929',
    providerID: 'anthropic',
    tokens: { input, output: 20, reasoning: 0, cache: { read: 5, write: 0 } },
  };
  writeFileSync(join(dir, `msg_${id}.json`), JSON.stringify(message));
}

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'token-arena-home-'));
  homes.push(home);
  return home;
}

// Only what a process needs to start. Every tool has variables that point
// ccusage at its logs (CODEX_HOME, GEMINI_DATA_DIR, COPILOT_HOME, ...), so
// nothing else is passed on: the real logs stay out of the test.
const PASS = ['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG'];

function envFor(home, extra = {}) {
  const env = Object.fromEntries(PASS.filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  Object.assign(env, { HOME: home, USERPROFILE: home, DO_NOT_TRACK: '1' });
  env.APPDATA = join(home, 'AppData', 'Roaming');
  env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  return Object.assign(env, extra);
}

async function cli(home, args, extra) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], { env: envFor(home, extra) });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

async function ok(home, args, extra) {
  const result = await cli(home, args, extra);
  assert.equal(result.code, 0, `${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

// Independent count: the per-tool ccusage reports, not the one the CLI reads.
async function ccusageTotals(home, days) {
  const since = days ? ['--since', dayInZone(Date.now() - (days - 1) * 86_400_000).replaceAll('-', '')] : [];
  let tokens = 0;
  let costUSD = 0;
  for (const tool of ['claude', 'codex', 'opencode']) {
    const args = [CCUSAGE, tool, 'daily', '--json', ...since, '--timezone', ZONE];
    const { totals } = JSON.parse((await run(process.execPath, args, { cwd: home, env: envFor(home) })).stdout);
    tokens += totals.totalTokens;
    costUSD += totals.totalCost ?? totals.costUSD;
  }
  return { tokens, costUSD };
}

const config = (home) => JSON.parse(readFileSync(join(home, '.token-arena', 'config.json'), 'utf8'));
const getBoard = async () => (await fetch(`${SERVER}/api/board/${config(alice).groupId}`)).json();

// Announces a body without sending it: the server refuses on the size alone,
// and a refused upload would reset the connection at random.
const statusOfBig = (bytes) =>
  new Promise((resolve, reject) => {
    const req = request(`${SERVER}/api/usage`, { method: 'PUT', headers: { 'content-length': bytes }, agent: false });
    req.on('response', (res) => {
      resolve(res.statusCode);
      req.on('error', () => {}).destroy();
    });
    req.on('error', reject);
    req.flushHeaders();
  });

async function assertBoardMatchesCcusage() {
  const board = await getBoard();
  for (const [name, home] of [['alice', alice], ['123', bob]]) {
    const member = board.members.find((m) => m.name === name);
    for (const [range, days] of [['today', 1], ['week', 7], ['month', 30], ['total', 0]]) {
      const expected = await ccusageTotals(home, days);
      assert.equal(member[range].tokens, expected.tokens, `${name} ${range} tokens`);
      assert.ok(Math.abs(member[range].costUSD - expected.costUSD) < 1e-9, `${name} ${range} cost`);
    }
  }
  return board;
}

before(async () => {
  server = spawn(process.execPath, [join(root, 'server', 'dev.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      CREATE_KEY,
      UPSTASH_REDIS_REST_URL: REDIS.url,
      UPSTASH_REDIS_REST_TOKEN: REDIS.token,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.once('data', resolve);
    server.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
  });

  alice = makeHome();
  claudeLog(alice, 'a-today', 0, 100);
  claudeLog(alice, 'a-late', 1, 150, '23:30');
  claudeLog(alice, 'a-3', 3, 200);
  claudeLog(alice, 'a-15', 15, 400, '23:30');
  claudeLog(alice, 'a-40', 40, 800);
  codexLog(alice, 'a-codex', 0, 'gpt-5.1-codex', 200);

  bob = makeHome();
  claudeLog(bob, 'b-3', 3, 7000);
  codexLog(bob, 'b-codex-today', 0, 'gpt-5.1-codex-mini', 900);
  codexLog(bob, 'b-codex-15', 15, 'gpt-5.1-codex', 500);
  openCodeLog(bob, 'b-open', 0, 300);
});

// Deletes what this run stored, and nothing else: others share the database.
async function deleteKeys() {
  const redis = new Redis(REDIS);
  for (const gid of groups) {
    const [group, members, devices] = await Promise.all([
      redis.get(`ta:group:${gid}`),
      redis.hgetall(`ta:members:${gid}`),
      redis.hgetall(`ta:devices:${gid}`),
    ]);
    const tokens = [...Object.values(members ?? {}), ...Object.values(devices ?? {})].map((m) => m.token);
    const keys = tokens.filter(Boolean).map((hash) => `ta:token:${hash}`);
    if (group?.invite) keys.push(`ta:invite:${group.invite}`);
    let cursor = '0';
    do {
      const [next, found] = await redis.scan(cursor, { match: `ta:*:${gid}*`, count: 1000 });
      cursor = String(next);
      keys.push(...found);
    } while (cursor !== '0');
    if (keys.length) await redis.del(...keys);
  }
}

after(async () => {
  server?.kill();
  for (const home of homes) {
    try {
      groups.add(config(home).groupId);
    } catch {
      // This home never joined a group.
    }
  }
  try {
    await deleteKeys();
  } finally {
    for (const home of homes) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('create needs the create key', async () => {
  const args = ['create', '--server', SERVER, '--name', 'alice'];
  assert.match((await cli(alice, args)).stderr, /TOKEN_ARENA_CREATE_KEY/);
  assert.match((await cli(alice, args, { TOKEN_ARENA_CREATE_KEY: 'wrong' })).stderr, /403/);
});

test('invite links land on a page without scripts', async () => {
  const page = await fetch(`${SERVER}/join`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(await page.text(), /<b>Link<\/b>/);
});

test('plain http is refused except for localhost', async () => {
  const result = await cli(alice, ['join', '0'.repeat(32), '--server', 'http://example.com', '--name', 'x']);
  assert.match(result.stderr, /must use https/);
});

test('create, join, sync twice, board matches ccusage', async () => {
  const out = await ok(alice, ['create', '--server', SERVER, '--name', 'alice', '--group', 'Test crew', '--timezone', ZONE], {
    TOKEN_ARENA_CREATE_KEY: CREATE_KEY,
  });
  assert.ok(!readFileSync(join(alice, '.token-arena', 'config.json'), 'utf8').includes(CREATE_KEY));
  const code = out.match(/join ([0-9a-f]{32})/)[1];

  // A name that looks like a number must stay a string.
  await ok(bob, ['join', code, '--server', SERVER, '--name', '123']);
  assert.equal(config(bob).timezone, ZONE);
  assert.match((await cli(bob, ['join', code, '--server', SERVER, '--name', 'again'])).stderr, /already in/);

  for (const home of [alice, bob, alice, bob]) await ok(home, ['sync']);

  const board = await assertBoardMatchesCcusage();
  assert.equal(board.today, dayInZone(Date.now()));
  // Each log lands on its date in the group's zone (index 29 is today).
  const { fresh } = board.members.find((m) => m.name === 'alice').history.claude;
  assert.deepEqual(
    fresh.flatMap((n, i) => (n ? [[29 - i, n]] : [])),
    [[15, 450], [3, 250], [1, 200], [0, 150]],
    'daysAgo and fresh tokens',
  );
  const machineDate = (date) => new Intl.DateTimeFormat('en-CA').format(date);
  assert.notEqual(machineDate(at(1, '23:30')) + machineDate(at(0, '00:30')), dayInZone(at(1, '23:30')) + dayInZone(at(0, '00:30')));
  const month = Object.fromEntries(board.members.map((m) => [m.name, m.month.tokens]));
  assert.ok(month.alice > 0 && month['123'] > 0 && month.alice !== month['123']);

  const text = await ok(alice, ['board']);
  assert.match(text, /Last 30 days/);

  const page = await fetch(`${SERVER}/board/${config(alice).groupId}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const body = await page.text();
  for (const s of ['Test crew', 'alice', '123', 'Today', 'Last 7 days', 'Last 30 days']) assert.ok(body.includes(s), s);
  assert.ok(!body.includes(code), 'board page must not leak the invite code');
});

test('every tool reaches the board, and history outside 30 days stays', async () => {
  const board = await getBoard();
  const bobRow = board.members.find((m) => m.name === '123');
  assert.deepEqual(Object.keys(bobRow.total.tools).sort(), ['claude', 'codex', 'opencode']);
  const aliceRow = board.members.find((m) => m.name === 'alice');
  assert.ok(aliceRow.total.tokens > aliceRow.month.tokens, 'the 40 day old log counts in total only');

  // A later, smaller reading of an old day (cleaned-up logs) changes nothing.
  const old = dayInZone(Date.now() - 40 * 86_400_000);
  const row = { date: old, tool: 'claude', model: 'claude-sonnet-4-5-20250929', inputTokens: 1, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, costUSD: 0 };
  const res = await fetch(`${SERVER}/api/usage`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${config(alice).token}` },
    body: JSON.stringify({ rows: [row] }),
  });
  assert.equal(res.status, 200);
  const after = (await getBoard()).members.find((m) => m.name === 'alice');
  assert.equal(after.total.tokens, aliceRow.total.tokens);
});

test('a later sync replaces totals', async () => {
  claudeLog(alice, 'a-today', 0, 5000);
  await ok(alice, ['sync']);
  await assertBoardMatchesCcusage();
});

test('dry run holds only the listed fields', async () => {
  const output = await ok(alice, ['sync', '--dry-run']);
  const payload = JSON.parse(output);
  assert.deepEqual(Object.keys(payload), ['rows']);
  assert.ok(payload.rows.length >= 4);
  const keys = ['date', 'tool', 'model', 'inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'costUSD'];
  for (const row of payload.rows) assert.deepEqual(Object.keys(row), keys);
  for (const secret of [SECRET, 'secret', config(alice).token, alice]) assert.ok(!output.includes(secret));
});

test('dry run works before joining and with no logs', async () => {
  const empty = makeHome();
  assert.deepEqual(JSON.parse(await ok(empty, ['sync', '--dry-run'])), { rows: [] });
});

test('server rejects bad requests', async () => {
  const { token } = config(alice);
  const send = async (method, path, body, headers = {}) =>
    (await fetch(SERVER + path, { method, headers: { 'content-type': 'application/json', ...headers }, body })).status;
  const auth = { authorization: `Bearer ${token}` };
  const row = {
    date: dayInZone(Date.now()),
    tool: 'claude',
    model: 'm',
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    costUSD: 0,
  };
  const upload = (rows) => send('PUT', '/api/usage', JSON.stringify({ rows }), auth);
  const before = await getBoard();

  assert.equal(await send('PUT', '/api/usage', '{"rows":[]}'), 401);
  assert.equal(await send('PUT', '/api/usage', '{"rows":[]}', { authorization: `Bearer ${'0'.repeat(64)}` }), 401);
  assert.equal(await send('PUT', '/api/usage', 'not json', auth), 400);
  assert.equal(await statusOfBig(2 * 1024 * 1024 + 1024), 413);
  assert.equal(await upload([{ ...row, project: 'x' }]), 400);
  assert.equal(await upload([{ ...row, tool: 'Bad:Tool' }]), 400);
  assert.equal(await upload([{ ...row, inputTokens: -1 }]), 400);
  assert.equal(await upload([{ ...row, inputTokens: '1' }]), 400);
  assert.equal(await upload([{ ...row, date: '2000-01-01' }]), 400);
  assert.equal(await upload([{ ...row, date: '2999-01-01' }]), 400);

  const join = (code, name) => send('POST', '/api/join', JSON.stringify({ code, name }));
  assert.equal(await join('0'.repeat(32), 'carol'), 404);
  const code = config(alice).inviteCode;
  assert.equal(await join(code, 'ALICE'), 409);
  assert.equal(await join(code, '<script>'), 400);
  assert.equal(await send('GET', `/api/board/${'0'.repeat(32)}`), 404);
  assert.equal(await send('GET', '/board/nope'), 404);
  // The invite code is not a board id.
  assert.equal(await send('GET', `/board/${code}`), 404);

  assert.deepEqual((await getBoard()).members, before.members);
});

// The rest uses its own groups through the API.
const api = async (method, path, body, headers = {}) => {
  const res = await fetch(SERVER + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json()) };
};
const asOwner = { 'x-create-key': CREATE_KEY };
const newGroup = async () => {
  const group = await api('POST', '/api/groups', { groupName: 'Own', memberName: 'owner', timezone: ZONE }, asOwner);
  groups.add(group.groupId);
  return group;
};
const put = (token, rows) => api('PUT', '/api/usage', { rows }, { authorization: `Bearer ${token}` });
const usage = (daysAgo, inputTokens, extra = {}) => ({
  date: dayInZone(Date.now() - daysAgo * 86_400_000),
  tool: 'claude',
  model: 'm',
  inputTokens,
  outputTokens: 0,
  cacheCreationTokens: 0,
  cacheReadTokens: 0,
  costUSD: 1,
  ...extra,
});
const memberOf = async (groupId, name) =>
  (await api('GET', `/api/board/${groupId}`)).members.find((m) => m.name === name);

test('one odd row does not block the others', async () => {
  const { groupId, token } = await newGroup();
  const rows = [
    usage(0, 100),
    usage(0, 7, { date: '1970-01-22' }),
    usage(0, 7, { date: '2999-01-01' }),
    usage(1, 20, { model: 'x'.repeat(300) }),
    usage(2, 3, { model: 'line\nbreak' }),
  ];
  const { status, stored, skipped } = await put(token, rows);
  assert.deepEqual({ status, stored, skipped }, { status: 200, stored: 3, skipped: 2 });
  assert.equal((await memberOf(groupId, 'owner')).total.tokens, 123);
  assert.equal((await put(token, [usage(0, 1), { ...usage(1, 1), prompt: 'x' }])).status, 400);
});

test('models that end up with the same name are added up', async () => {
  const { groupId, token } = await newGroup();
  const { status, skipped } = await put(token, [
    usage(0, 100, { model: 'model.gguf' }),
    usage(0, 20, { model: 'model.gguf' }),
    usage(0, 3, { model: 'model.gguf\n' }),
  ]);
  assert.deepEqual([status, skipped], [200, 0]);
  const { today } = await memberOf(groupId, 'owner');
  assert.deepEqual([today.tokens, today.costUSD], [123, 3]);
});

test('a sync without prices keeps the known cost', async () => {
  const { groupId, token } = await newGroup();
  await put(token, [usage(0, 100, { costUSD: 40 }), usage(40, 100, { costUSD: 0 })]);
  await put(token, [usage(0, 150, { costUSD: 0 }), usage(40, 100, { costUSD: 9 })]);
  const { today, total } = await memberOf(groupId, 'owner');
  assert.deepEqual([today.tokens, today.costUSD], [150, 40]);
  assert.equal(total.costUSD, 49, 'a later price fills in an old day');
  await put(token, [usage(0, 150, { costUSD: 60 })]);
  assert.equal((await memberOf(groupId, 'owner')).today.costUSD, 60);
});

test('an old day can grow but not shrink', async () => {
  const { groupId, token } = await newGroup();
  for (const daysAgo of [40, 3]) {
    const before = (await memberOf(groupId, 'owner')).total.tokens;
    for (const [sent, kept] of [[1000, 1000], [5000, 5000], [10, 5000]]) {
      await put(token, [usage(daysAgo, sent)]);
      assert.equal((await memberOf(groupId, 'owner')).total.tokens, before + kept);
    }
  }
  const before = (await memberOf(groupId, 'owner')).total.tokens;
  await put(token, [usage(0, 900)]);
  await put(token, [usage(0, 100)]);
  assert.equal((await memberOf(groupId, 'owner')).total.tokens, before + 100, 'today is replaced');
});

test('a zone that ccusage cannot read is refused', async () => {
  const body = { groupName: 'Own', memberName: 'owner', timezone: '+08:00' };
  assert.equal((await api('POST', '/api/groups', body, asOwner)).status, 400);
});

test('the owner can let a member rejoin, remove them and change the invite', async () => {
  const { groupId, code } = await newGroup();
  const join = (name, using = code) => api('POST', '/api/join', { code: using, name });
  const manage = (action, body = {}, headers = asOwner) => api('POST', `/api/groups/${groupId}/${action}`, body, headers);
  const first = await join('Bob');
  await put(first.token, [usage(40, 500)]);

  for (const action of ['rejoin', 'remove', 'invite']) {
    assert.equal((await manage(action, { name: 'Bob' }, {})).status, 403);
    assert.equal((await manage(action, { name: 'Bob' }, { authorization: `Bearer ${first.token}` })).status, 403);
  }
  assert.equal((await manage('rejoin', { name: 'nobody' })).status, 404);

  // Rejoining keeps the history, works once and ends the lost token.
  assert.equal((await join('Bob')).status, 409);
  assert.equal((await manage('rejoin', { name: 'bob' })).name, 'Bob');
  const again = await join('Bob');
  assert.equal(again.status, 201);
  assert.equal((await join('Bob')).status, 409);
  assert.equal((await put(first.token, [])).status, 401);
  assert.equal((await put(again.token, [usage(0, 1)])).status, 200);
  assert.equal((await memberOf(groupId, 'Bob')).total.tokens, 501);

  const fresh = await manage('invite');
  assert.equal((await join('Carol')).status, 404, 'the old invite is dead');
  assert.equal((await join('Carol', fresh.code)).status, 201);
  assert.equal((await put(again.token, [])).status, 200, 'members stay');

  assert.equal((await manage('remove', { name: 'Bob' })).status, 200);
  assert.equal(await memberOf(groupId, 'Bob'), undefined);
  assert.equal((await put(again.token, [])).status, 401);
  assert.equal((await join('Bob', fresh.code)).status, 201);
  assert.equal((await memberOf(groupId, 'Bob')).total.tokens, 0);
});

test('the owner commands work from the CLI, also from another computer', async () => {
  const key = { TOKEN_ARENA_CREATE_KEY: CREATE_KEY };
  const { groupId, inviteCode } = config(alice);
  assert.match((await cli(alice, ['invite'])).stderr, /TOKEN_ARENA_CREATE_KEY/);
  assert.match(await ok(alice, ['invite'], key), /\/join#[0-9a-f]{32}/);
  assert.notEqual(config(alice).inviteCode, inviteCode);
  await ok(alice, ['sync']);

  const other = makeHome();
  const board = ['--board', `${SERVER}/board/${groupId}`];
  assert.match((await cli(other, ['rejoin', '123'], key)).stderr, /--board/);
  assert.match(await ok(other, ['rejoin', '123', ...board], key), /"123" can join again/);
  await ok(other, ['join', config(alice).inviteCode, '--server', SERVER, '--name', '123']);
  assert.match((await cli(bob, ['sync'])).stderr, /401/);
  assert.match(await ok(alice, ['remove', '123'], key), /Removed "123"/);
});
