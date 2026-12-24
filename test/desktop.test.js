// The desktop app's backend against the CLI, real server and real Redis.
// Needs `npm run redis:up`, then in desktop/src-tauri:
// `cargo build --example driver`.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'cli', 'bin', 'token-arena.js');
const DRIVER = join(root, 'desktop', 'src-tauri', 'target', 'debug', 'examples', 'driver.exe');
const CCUSAGE = join(root, 'desktop', 'src-tauri', 'binaries', 'ccusage-x86_64-pc-windows-msvc.exe');
const PORT = process.env.TEST_PORT ?? '18788';
const SERVER = `http://127.0.0.1:${PORT}`;
const ZONE = 'Asia/Kuala_Lumpur';

let server;
let owner;
let friend;
const homes = [];

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'token-arena-desktop-'));
  homes.push(home);
  return home;
}

const envFor = (home, extra = {}) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, DO_NOT_TRACK: '1', ...extra };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  // Some tools keep logs under AppData: keep the real ones out of the test.
  env.APPDATA = join(home, 'AppData', 'Roaming');
  env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  if (!extra.TOKEN_ARENA_CREATE_KEY) delete env.TOKEN_ARENA_CREATE_KEY;
  return env;
};
const cli = async (home, args, extra) => (await run(process.execPath, [CLI, ...args], { env: envFor(home, extra) })).stdout;
const app = async (home, ...args) => (await run(DRIVER, [CCUSAGE, ...args], { env: envFor(home) })).stdout.trim();
const appError = (home, ...args) => app(home, ...args).then(() => assert.fail('expected an error'), (e) => e.stderr);
const config = (home) => JSON.parse(readFileSync(join(home, '.token-arena', 'config.json'), 'utf8'));
const sorted = (rows) => rows.map((r) => JSON.stringify(r)).sort().map((r) => JSON.parse(r));

function logs(home, tokens) {
  const at = new Date(Date.now() - 1000).toISOString();
  const claude = join(home, '.claude', 'projects', 'secret-project');
  mkdirSync(claude, { recursive: true });
  const message = {
    id: `msg-${tokens}`,
    model: 'claude-sonnet-4-5-20250929',
    content: [{ type: 'text', text: 'SECRET-PROMPT-TEXT' }],
    usage: { input_tokens: tokens, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000 },
  };
  writeFileSync(
    join(claude, 's.jsonl'),
    JSON.stringify({ type: 'assistant', timestamp: at, sessionId: 's', requestId: `req-${tokens}`, message }) + '\n',
  );
  // One session, also when a test writes the logs again a second later.
  rmSync(join(home, '.codex'), { recursive: true, force: true });
  const codex = join(home, '.codex', 'sessions', ...at.slice(0, 10).split('-'));
  mkdirSync(codex, { recursive: true });
  const usage = { input_tokens: 200, cached_input_tokens: 80, output_tokens: 40, reasoning_output_tokens: 15, total_tokens: 240 };
  const lines = [
    { timestamp: at, type: 'session_meta', payload: { id: 'c', timestamp: at } },
    { timestamp: at, type: 'turn_context', payload: { model: 'gpt-5.1-codex' } },
    { timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } },
  ];
  writeFileSync(join(codex, `rollout-${at.slice(0, 19).replaceAll(':', '-')}-c.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

before(async () => {
  for (const file of [DRIVER, CCUSAGE]) assert.ok(existsSync(file), `build first: ${file}`);
  server = spawn(process.execPath, [join(root, 'server', 'dev.js')], {
    env: {
      ...process.env,
      PORT,
      CREATE_KEY: 'test-create-key',
      UPSTASH_REDIS_REST_URL: 'http://127.0.0.1:18079',
      UPSTASH_REDIS_REST_TOKEN: 'local-test-token',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.once('data', resolve);
    server.once('exit', (code) => reject(new Error(`server exited with ${code}`)));
  });
  owner = makeHome();
  friend = makeHome();
  logs(owner, 100);
  logs(friend, 7000);
  await cli(owner, ['create', '--server', SERVER, '--name', 'owner', '--group', 'App crew', '--timezone', ZONE], {
    TOKEN_ARENA_CREATE_KEY: 'test-create-key',
  });
});

after(() => {
  server?.kill();
  for (const home of homes) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

test('the app builds the same payload as the CLI', async () => {
  const fromApp = JSON.parse(await app(owner, 'payload'));
  const fromCli = JSON.parse(await cli(owner, ['sync', '--dry-run']));
  assert.ok(fromCli.rows.length >= 2);
  assert.deepEqual(sorted(fromApp.rows), sorted(fromCli.rows));
  assert.deepEqual(Object.keys(fromApp.rows[0]), Object.keys(fromCli.rows[0]));
});

test('a CLI membership works in the app', async () => {
  assert.equal(await app(owner, 'sync'), String(JSON.parse(await cli(owner, ['sync', '--dry-run'])).rows.length));
});

test('join by invite link, sync twice, the CLI reads the config', async () => {
  const link = `${SERVER}/join#${config(owner).inviteCode}`;
  assert.match(await appError(friend, 'join', 'not a link', 'friend'), /invite link/);
  assert.equal(await app(friend, 'join', link, ' friend '), 'App crew');
  assert.match(await appError(friend, 'join', link, 'again'), /already belongs/);
  await app(friend, 'sync');
  await app(friend, 'sync');

  const joined = config(friend);
  assert.equal(joined.name, 'friend');
  assert.equal(joined.timezone, ZONE);
  assert.ok(!('inviteCode' in joined));

  const board = await (await fetch(`${SERVER}/api/board/${joined.groupId}`)).json();
  const tokens = Object.fromEntries(board.members.map((m) => [m.name, m.total.tokens]));
  assert.ok(tokens.friend > tokens.owner && tokens.owner > 0, JSON.stringify(tokens));
  assert.match(await cli(friend, ['board']), /friend/);
});

test('a taken name is refused and nothing is saved', async () => {
  const other = makeHome();
  const link = `${SERVER}/join#${config(owner).inviteCode}`;
  assert.match(await appError(other, 'join', link, 'OWNER'), /409/);
  assert.ok(!existsSync(join(other, '.token-arena', 'config.json')));
});

test("the app's board call returns the group", async () => {
  const board = JSON.parse(await app(owner, 'board'));
  assert.equal(board.groupName, 'App crew');
  assert.equal(board.timezone, ZONE);
  assert.ok(board.members.some((m) => m.name === 'owner'));
  assert.match(await appError(makeHome(), 'board'), /not in a group/);
});

test('only the group creator can copy an invite message', async () => {
  const message = await app(owner, 'invite-message');
  assert.ok(message.includes('"App crew"') && message.endsWith(`${SERVER}/join#${config(owner).inviteCode}`), message);
  assert.match(await appError(friend, 'invite-message'), /only the group creator/);
});

test("the user's own ccusage settings are ignored", async () => {
  const home = makeHome();
  logs(home, 300);
  mkdirSync(join(home, '.token-arena'));
  writeFileSync(join(home, '.token-arena', 'config.json'), JSON.stringify(config(owner)));
  const before = JSON.parse(await app(home, 'payload'));
  const settings = join(home, '.claude', 'ccusage.json');
  writeFileSync(settings, '{"defaults":{"until":"2000-01-01"}}');

  // Without our own --config these settings do hide everything.
  const plain = await run(CCUSAGE, ['daily', '--json', '--by-agent'], { env: envFor(home), cwd: home });
  assert.deepEqual(JSON.parse(plain.stdout).daily, []);

  const after = JSON.parse(await app(home, 'payload'));
  assert.ok(after.rows.length >= 2);
  assert.deepEqual(sorted(after.rows), sorted(before.rows));
  assert.equal(readFileSync(settings, 'utf8'), '{"defaults":{"until":"2000-01-01"}}');
});

test('a config with an odd time zone or group id is refused', async () => {
  const home = makeHome();
  mkdirSync(join(home, '.token-arena'));
  for (const [change, error] of [
    [{ timezone: '--config=x' }, /time zone is not valid/],
    [{ groupId: '../usage' }, /group id is not valid/],
    [{ server: 'https://me:pw@arena.example' }, /user name or password/],
  ]) {
    writeFileSync(join(home, '.token-arena', 'config.json'), JSON.stringify({ ...config(owner), ...change }));
    assert.match(await appError(home, 'sync'), error);
  }
});

test('a device link adds a computer to the same member, until it is signed out', async () => {
  const second = makeHome();
  logs(second, 40_000);
  const tokensOf = async () => JSON.parse(await app(owner, 'board')).members.find((m) => m.name === 'owner').total.tokens;
  await app(owner, 'sync');
  const alone = await tokensOf();

  const link = await app(owner, 'device-link');
  assert.match(link, new RegExp(`^${SERVER}/device#[0-9a-f]{32}$`));
  assert.equal(await app(second, 'join', link, 'ignored'), 'App crew');
  const [first, joined] = [config(owner), config(second)];
  assert.equal(joined.name, 'owner');
  assert.equal(joined.groupId, first.groupId);
  assert.equal(joined.timezone, ZONE);
  assert.notEqual(joined.token, first.token);
  assert.deepEqual(Object.keys(joined), Object.keys(config(friend)));
  assert.match(await appError(makeHome(), 'join', link, 'x'), /404/, 'the link works once');

  await app(second, 'sync');
  assert.ok((await tokensOf()) >= alone + 40_000);

  assert.equal(await app(owner, 'sign-out-others'), '1');
  assert.match(await appError(second, 'sync'), /401/);
  await app(owner, 'sync');
  const before = await tokensOf();
  assert.ok(before >= alone + 40_000, 'its usage stays counted');

  // It comes back with 5,000 tokens more. The same day must not count twice.
  const comeBack = async (joinAgain) => {
    renameSync(join(second, '.token-arena', 'config.json'), join(second, '.token-arena', 'config-old.json'));
    await joinAgain(await app(owner, 'device-link'));
  };
  logs(second, 45_000);
  await comeBack((again) => app(second, 'join', again, 'ignored'));
  await app(second, 'sync');
  assert.equal(await tokensOf(), before + 5_000);

  await app(owner, 'sign-out-others');
  logs(second, 48_000);
  await comeBack((again) => cli(second, ['join', again]));
  await cli(second, ['sync']);
  assert.equal(await tokensOf(), before + 8_000);

  // The group's creator can still copy the invite link after a comeback.
  const { inviteCode } = first;
  assert.ok(inviteCode);
  const code = await app(second, 'device-link');
  await app(second, 'sign-out-others');
  renameSync(join(owner, '.token-arena', 'config.json'), join(owner, '.token-arena', 'config-old.json'));
  await app(owner, 'join', code, 'ignored');
  assert.equal(config(owner).inviteCode, inviteCode);
});

test('the timer sends an upload again only when something changed', async () => {
  const home = makeHome();
  logs(home, 1_000);
  await app(home, 'join', await app(owner, 'device-link'), 'ignored');
  const child = spawn(DRIVER, [CCUSAGE, 'syncs'], { env: envFor(home), stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const tick = async () => {
    child.stdin.write('\n');
    return (await lines.next()).value;
  };
  try {
    assert.match(await tick(), /^sent [1-9]/);
    assert.equal(await tick(), 'nothing new');
    assert.equal(await tick(), 'nothing new');
    logs(home, 2_000);
    assert.match(await tick(), /^sent [1-9]/);
    assert.equal(await tick(), 'nothing new');
    // Signed out: every try reaches the server until it is accepted again.
    await app(owner, 'sign-out-others');
    logs(home, 3_000);
    assert.match(await tick(), /401/);
    assert.match(await tick(), /401/);
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test('stats and per-computer sign-out work through the backend', async () => {
  const stats = JSON.parse(await app(owner, 'stats'));
  assert.match(stats.from, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(stats.today, /^\d{4}-\d{2}-\d{2}$/);
  const me = stats.members.find((m) => m.name === 'owner');
  assert.ok(me && me.models.total.length >= 2 && me.best?.tokens > 0 && me.active >= 1);

  const extra = makeHome();
  logs(extra, 500);
  await app(extra, 'join', await app(owner, 'device-link'), 'ignored');
  await app(extra, 'sync');

  const list = JSON.parse(await app(owner, 'devices'));
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((d) => Object.keys(d).sort()), [['current', 'id', 'syncedAt'], ['current', 'id', 'syncedAt']]);
  assert.equal(list.filter((d) => d.current).length, 1);
  const other = list.find((d) => !d.current);
  assert.ok(other && other.id && other.syncedAt);

  await app(owner, 'sign-out-one', other.id);
  const after = JSON.parse(await app(owner, 'devices'));
  assert.equal(after.length, 1);
  assert.equal(after[0].current, true);
  assert.match(await appError(extra, 'sync'), /401/);

  const tools = JSON.parse(await app(owner, 'local-tools'));
  assert.deepEqual(tools.map((t) => t.id), ['claude', 'codex']);
  assert.ok(tools[0].tokens > tools[1].tokens && tools[1].tokens > 0);
  assert.match(tools[0].last, /^\d{4}-\d{2}-\d{2}$/);
});
