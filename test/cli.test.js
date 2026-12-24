// The CLI against a small fake server, without Docker or Redis. Every run gets
// its own home folder. Needs `npm run setup` first.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveCliRuntime } from '../cli/node_modules/ccusage/src/cli.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'cli', 'bin', 'token-arena.js');
const USAGE = pathToFileURL(join(root, 'cli', 'src', 'usage.js')).href;

const KEY = 'secret-create-key';
const GID = '1'.repeat(32);
const TOKEN = '2'.repeat(64);
const CODE = '3'.repeat(32);
const NEW_CODE = '4'.repeat(32);
const ESC = '\u001b';

let web;
let server;
let home;
let replies; // 'METHOD /path' -> body, or [status, body]
let requests;

before(async () => {
  web = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ call: `${req.method} ${req.url}`, headers: req.headers, body });
    const reply = replies[`${req.method} ${req.url}`] ?? [404, { error: 'not in this test' }];
    const [status, data] = Array.isArray(reply) ? reply : [200, reply];
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
  server = `http://127.0.0.1:${web.address().port}`;
});
after(() => web.close());

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'token-arena-cli-'));
  replies = {};
  requests = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));

// Only what a program needs to start. The rest of the real environment could
// point ccusage at real logs.
function env(extra) {
  const kept = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR'];
  return {
    ...Object.fromEntries(kept.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    DO_NOT_TRACK: '1',
    ...extra,
  };
}

const run = (file, args, extra) =>
  new Promise((resolve) => {
    execFile(file, args, { cwd: home, env: env(extra) }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code : 0, stdout, stderr, all: stdout + stderr }),
    );
  });
const cli = (args, extra) => run(process.execPath, [CLI, ...args], extra);
const asOwner = (args) => cli(args, { TOKEN_ARENA_CREATE_KEY: KEY });
async function ok(promise) {
  const result = await promise;
  assert.equal(result.code, 0, result.stderr);
  return result.stdout;
}

const configFile = () => join(home, '.token-arena', 'config.json');
const config = () => JSON.parse(readFileSync(configFile(), 'utf8'));
function joined(extra) {
  mkdirSync(dirname(configFile()), { recursive: true });
  const membership = { server, groupId: GID, groupName: 'Crew', timezone: 'Asia/Tokyo', name: 'alice', token: TOKEN };
  writeFileSync(configFile(), JSON.stringify({ ...membership, ...extra }));
}
const reply = (extra) => [201, { groupId: GID, token: TOKEN, groupName: 'Crew', timezone: 'Asia/Tokyo', ...extra }];

function claudeLog() {
  const dir = join(home, '.claude', 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  const message = { id: 'm', model: 'claude-sonnet-4-5-20250929', usage: { input_tokens: 100, output_tokens: 50 } };
  const line = { type: 'assistant', timestamp: new Date(Date.now() - 1000).toISOString(), sessionId: 's', requestId: 'r', message };
  writeFileSync(join(dir, 's.jsonl'), `${JSON.stringify(line)}\n`);
}

// collectRows in its own process, with a script in place of ccusage.
function collectWith(script, options = {}) {
  const fake = join(home, 'fake-ccusage.cjs');
  writeFileSync(fake, script);
  const given = JSON.stringify({ command: [process.execPath, fake], ...options });
  const code = `import { collectRows } from ${JSON.stringify(USAGE)};
    console.log(JSON.stringify(await collectRows('Asia/Tokyo', ${given})));`;
  return run(process.execPath, ['--input-type=module', '-e', code]);
}

test("the user's own ccusage config is ignored", async () => {
  claudeLog();
  writeFileSync(join(home, '.claude', 'ccusage.json'), JSON.stringify({ defaults: { until: '2000-01-01' } }));
  const { command } = resolveCliRuntime({ argv: [] });
  const plain = JSON.parse(await ok(run(command, ['daily', '--json', '--by-agent'])));
  assert.deepEqual(plain.daily, [], 'this config does hide the usage from ccusage itself');

  const { rows } = JSON.parse(await ok(cli(['sync', '--dry-run'])));
  assert.deepEqual(rows.map((r) => [r.tool, r.inputTokens, r.outputTokens]), [['claude', 100, 50]]);
  assert.ok(!existsSync(join(home, '.token-arena')), 'a dry run leaves nothing behind');
});

test('a hung ccusage is stopped', async () => {
  const script = "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000);";
  const { code, stderr } = await collectWith(script, { limitMs: 1500 });
  assert.equal(code, 1);
  assert.match(stderr, /ccusage took longer than 1\.5 seconds and was stopped/);
  const pid = Number(readFileSync(join(home, 'pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('ccusage is called as agreed, and its warnings stay out of the rows', async () => {
  const { stdout, stderr } = await collectWith(`
    const fs = require('fs');
    const args = process.argv.slice(2);
    fs.writeFileSync('call.json', JSON.stringify({ args, config: fs.readFileSync(args.at(-1), 'utf8'), track: process.env.DO_NOT_TRACK }));
    console.error('WARN no prices');
    console.log('{"daily":[]}');`);
  assert.equal(stdout.trim(), '[]');
  assert.match(stderr, /WARN no prices/);
  const { args, config: used, track } = JSON.parse(readFileSync(join(home, 'call.json'), 'utf8'));
  assert.deepEqual(args.slice(0, -1), ['daily', '--json', '--by-agent', '--timezone=Asia/Tokyo', '--config']);
  assert.deepEqual([used, track], ['{}', '1']);
  assert.ok(!existsSync(args.at(-1)), 'the temporary config is removed');
});

test('a failing ccusage is explained by its own words', async () => {
  const { code, stderr } = await collectWith("console.error('broken log'); process.exitCode = 2;");
  assert.equal(code, 1);
  assert.match(stderr, /ccusage failed: broken log/);
  assert.match((await collectWith('process.exitCode = 3;')).stderr, /ccusage failed: it ended with 3/);
});

test('the row cap keeps the newest rows', async () => {
  // Oldest first, like ccusage: 6 days with 1000 models each.
  const rows = JSON.parse(
    await ok(
      collectWith(`
        const model = (_, i) => ({ modelName: 'm' + i, inputTokens: 1, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0 });
        const day = (_, i) => ({ period: '2026-01-0' + (i + 1), agents: [{ agent: 'claude', modelBreakdowns: Array.from({ length: 1000 }, model) }] });
        console.log(JSON.stringify({ daily: Array.from({ length: 6 }, day) }));`),
    ),
  );
  assert.equal(rows.length, 5000);
  assert.deepEqual([rows[0].date, rows.at(-1).date], ['2026-01-06', '2026-01-02']);
});

test('join takes a whole invite link, or the code and --server', async () => {
  replies['POST /api/join'] = reply();
  for (const args of [[`${server}/join#${CODE}`], [CODE, '--server', server]]) {
    const out = await ok(cli(['join', ...args, '--name', '  alice ']));
    assert.match(out, /Joined "Crew"/);
    assert.deepEqual(JSON.parse(requests.at(-1).body), { code: CODE, name: 'alice' });
    assert.deepEqual(config(), { server, groupId: GID, groupName: 'Crew', timezone: 'Asia/Tokyo', name: 'alice', token: TOKEN });
    rmSync(configFile());
  }
  replies['POST /api/join'] = reply({ name: 'Alice' });
  await ok(cli(['join', `${server}/join#${CODE}`, '--name', 'alice']));
  assert.equal(config().name, 'Alice', 'the name the server accepted is kept');
});

test('a device link needs no name', async () => {
  replies['POST /api/devices/join'] = reply({ name: 'Alice' });
  const out = await ok(cli(['join', `${server}/device#${CODE}`]));
  assert.match(out, /Joined "Crew" as another computer of "Alice"/);
  assert.deepEqual(JSON.parse(requests[0].body), { code: CODE });
  assert.deepEqual(config(), { server, groupId: GID, groupName: 'Crew', timezone: 'Asia/Tokyo', name: 'Alice', token: TOKEN });
});

test('a wrong link or a missing name asks the server nothing', async () => {
  for (const [args, message] of [
    [[], /usage: join/],
    [['nonsense'], /usage: join/],
    [[`${server}/join#short`], /usage: join/],
    [[`${server}/board#${CODE}`], /usage: join/],
    [[CODE], /--server/],
    [[`${server}/join#${CODE}`], /--name/],
    [[`${server}/join#${CODE}`, '--name', '  '], /--name/],
    [[`http://arena.example/join#${CODE}`, '--name', 'a'], /must use https/],
  ]) {
    const { code, stderr } = await cli(['join', ...args]);
    assert.equal(code, 1);
    assert.match(stderr, message);
  }
  assert.deepEqual(requests, []);
});

test('addresses with a password are refused without repeating it', async () => {
  const address = 'https://user:hunter2@arena.example';
  for (const args of [
    ['join', `${address}/join#${CODE}`, '--name', 'a'],
    ['join', CODE, '--server', address, '--name', 'a'],
    ['create', '--server', address, '--name', 'a'],
    ['invite', '--board', `${address}/board/${GID}`],
  ]) {
    const { code, all } = await asOwner(args);
    assert.equal(code, 1);
    assert.match(all, /must not hold a user name or password/);
    assert.ok(!all.includes('hunter2'));
  }
  joined({ server: address });
  assert.match((await cli(['board'])).stderr, /must not hold a user name or password/);
});

test('create and join refuse an existing config, also a damaged one', async () => {
  const attempts = [
    ['create', '--server', server, '--name', 'a'],
    ['join', `${server}/join#${CODE}`, '--name', 'a'],
    ['join', `${server}/device#${CODE}`],
  ];
  joined();
  const before = readFileSync(configFile(), 'utf8');
  for (const args of attempts) assert.match((await asOwner(args)).stderr, /already in "Crew"/);
  assert.equal(readFileSync(configFile(), 'utf8'), before);

  const damaged = `{"token":"${TOKEN}" oops`;
  writeFileSync(configFile(), damaged);
  for (const args of attempts) {
    const { code, all } = await asOwner(args);
    assert.equal(code, 1);
    assert.match(all, /cannot read .*config\.json/);
    assert.ok(!all.includes('222'), 'the token is not quoted');
  }
  assert.equal(readFileSync(configFile(), 'utf8'), damaged);
  assert.deepEqual(requests, []);
});

test('a config that cannot be written is found before the server is asked', async () => {
  // A file where the folder should be.
  writeFileSync(join(home, '.token-arena'), '');
  for (const args of [
    ['create', '--server', server, '--name', 'a'],
    ['join', `${server}/join#${CODE}`, '--name', 'a'],
    ['join', `${server}/device#${CODE}`],
  ]) {
    const { code, stderr } = await asOwner(args);
    assert.equal(code, 1);
    assert.match(stderr, /config\.json/);
  }
  assert.deepEqual(requests, []);
});

test('a time zone, group id or token of the wrong form is refused', async () => {
  for (const wrong of [{ timezone: '--config=x' }, { timezone: 'A B' }, { groupId: '../../x' }, { token: 'x\ny' }]) {
    const field = Object.keys(wrong)[0];
    replies['POST /api/join'] = reply(wrong);
    const { code, stderr } = await cli(['join', `${server}/join#${CODE}`, '--name', 'a']);
    assert.equal(code, 1);
    assert.match(stderr, new RegExp(`unexpected server reply: ${field}`));
    assert.ok(!existsSync(configFile()));
  }
  requests = [];
  for (const wrong of [{ timezone: '+08:00' }, { groupId: `${GID}/x` }, { token: 'x\ny' }]) {
    joined(wrong);
    for (const args of [['sync'], ['sync', '--dry-run'], ['board'], ['device']]) {
      assert.match((await cli(args)).stderr, new RegExp(`cannot use .*${Object.keys(wrong)[0]} is missing or invalid`));
    }
  }
  assert.deepEqual(requests, []);
});

const figures = (tokens, fresh, costUSD) => ({ tokens, fresh, costUSD, tools: {} });
const always = (f) => ({ today: f, week: f, month: f, total: f });
const yesterday = (tokens, fresh, costUSD) => {
  const day = (n) => Array(30).fill(0).with(28, n);
  return { claude: { tokens: day(tokens), fresh: day(fresh), costUSD: day(costUSD) } };
};
const boardOf = (members, extra) => ({ groupName: 'Crew', timezone: 'Asia/Tokyo', today: '2026-06-15', members, ...extra });
const orderOf = (out) => {
  const names = out.split('\n').flatMap((line) => line.match(/^ +\d+\. +\S+ +\S+  (\w+)/)?.[1] ?? []);
  assert.equal(names.length % 4, 0);
  return names.slice(0, names.length / 4);
};

test('board ranks by tokens, tokens without cache or cost', async () => {
  joined({ groupName: 'Old name', name: ' ALICE' });
  replies[`GET /api/board/${GID}`] = boardOf([
    { name: 'bob', streak: 0, history: yesterday(5000, 9, 1.5), ...always(figures(3000, 10, 2)) },
    { name: 'alice', streak: 4, history: yesterday(6000, 8, 1), ...always(figures(2000, 30, 2)) },
    { name: 'Zoe', streak: 1, history: {}, ...always(figures(1000, 20, 9)) },
  ]);
  const plain = await ok(cli(['board']));
  assert.match(plain, /^Crew  2026-06-15/, "the server's group name, not the saved one");
  assert.deepEqual(orderOf(plain), ['bob', 'alice', 'Zoe']);
  assert.match(plain, /Yesterday's winner: alice, 6K tokens/);
  assert.match(plain, /alice \(you\)  4 days in a row\n/);
  assert.equal(plain.match(/\(you\)/g).length, 4);
  assert.equal(await ok(cli(['board', '--by', 'tokens'])), plain);

  const fresh = await ok(cli(['board', '--by', 'no-cache']));
  assert.deepEqual(orderOf(fresh), ['alice', 'Zoe', 'bob']);
  assert.match(fresh, /Yesterday's winner: bob, 9 tokens/);
  assert.match(fresh, /1\. +30 +\$2\.00  alice/);

  const cost = await ok(cli(['board', '--by', 'cost']));
  assert.deepEqual(orderOf(cost), ['Zoe', 'alice', 'bob'], 'equal figures go by name');
  assert.match(cost, /Yesterday's winner: bob, \$1\.50/);

  requests = [];
  for (const by of ['fresh', 'constructor']) assert.match((await cli(['board', '--by', by])).stderr, /--by must be one of/);
  assert.deepEqual(requests, []);
});

test('board copes with a server older than 0.3.0', async () => {
  joined();
  const old = (tokens, costUSD) => always({ tokens, costUSD, tools: {} });
  replies[`GET /api/board/${GID}`] = boardOf([
    { name: 'bob', syncedAt: null, ...old(1, 5) },
    { name: 'alice', syncedAt: null, ...old(2, 3) },
  ]);
  const out = await ok(cli(['board']));
  assert.deepEqual(orderOf(out), ['alice', 'bob']);
  assert.doesNotMatch(out, /winner|in a row|NaN|undefined/);
  assert.deepEqual(orderOf(await ok(cli(['board', '--by', 'cost']))), ['bob', 'alice']);
  assert.match((await cli(['board', '--by', 'no-cache'])).stderr, /too old to rank/);
});

test('hostile text from the server is cleaned', async () => {
  const nasty = `${ESC}]0;owned\u0007${ESC}[2J\r\nerror: \u202eevil\u009b1m`;
  const harmless = (text) => assert.doesNotMatch(text, /[^\P{C}\n]|\r/u);
  joined();
  replies[`GET /api/board/${GID}`] = [500, { error: nasty + 'x'.repeat(10_000) }];
  const { stderr } = await cli(['board']);
  assert.match(stderr, /server said 500: .*evil/);
  harmless(stderr);
  assert.equal(stderr.trim().split('\n').length, 1);
  assert.ok(stderr.length < 300);

  replies[`GET /api/board/${GID}`] = boardOf([{ name: `bob${nasty}`, ...always(figures(1, 1, 1)) }], {
    groupName: nasty,
    timezone: nasty,
    today: nasty,
  });
  const board = await ok(cli(['board']));
  harmless(board);
  assert.match(board, /1\. .*bob.*evil/);

  replies[`POST /api/groups/${GID}/remove`] = { name: nasty };
  harmless(await ok(asOwner(['remove', 'bob'])));
  replies['PUT /api/usage'] = { stored: nasty, skipped: nasty };
  harmless(await ok(cli(['sync'])));
  replies['POST /api/devices'] = { code: nasty };
  const device = await cli(['device']);
  assert.equal(device.code, 1);
  harmless(device.all);

  rmSync(configFile());
  replies['POST /api/join'] = reply({ groupName: nasty, name: nasty });
  harmless(await ok(cli(['join', `${server}/join#${CODE}`, '--name', 'a'])));
  harmless(config().groupName + config().name);
  joined({ groupName: nasty });
  harmless((await cli(['join', `${server}/join#${CODE}`, '--name', 'a'])).stderr);
});

test('device prints a link that works once, with the double count warning', async () => {
  joined();
  replies['POST /api/devices'] = [201, { code: NEW_CODE }];
  const out = await ok(cli(['device']));
  assert.ok(out.includes(`${server}/device#${NEW_CODE}`));
  assert.match(out, /counted twice/);
  assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(requests[0].body, '');
  replies['POST /api/devices/reset'] = { signedOut: 1 };
  assert.match(await ok(cli(['sign-out-others'])), /Signed out 1 other computer\./);
});

test('rename updates the saved name of the own group only', async () => {
  joined({ inviteCode: CODE });
  replies[`POST /api/groups/${GID}/rename`] = { groupName: 'New crew' };
  const other = '9'.repeat(32);
  replies[`POST /api/groups/${other}/rename`] = { groupName: 'Others' };

  assert.match((await cli(['rename', 'New crew'])).stderr, /TOKEN_ARENA_CREATE_KEY/);
  assert.match((await asOwner(['rename'])).stderr, /usage: rename/);
  assert.match((await asOwner(['rename', 'New', 'crew'])).stderr, /quotes/);
  assert.deepEqual(requests, []);

  const link = ['--board', `${server}/board/${other}?by=costUSD`];
  assert.match(await ok(asOwner(['rename', 'Others', ...link])), /now called "Others"/);
  assert.equal(config().groupName, 'Crew');
  assert.match(await ok(asOwner(['rename', 'New crew'])), /now called "New crew"/);
  assert.deepEqual(JSON.parse(requests.at(-1).body), { groupName: 'New crew' });
  assert.equal(requests.at(-1).headers['x-create-key'], KEY);
  assert.equal(config().groupName, 'New crew');
  assert.deepEqual([config().token, config().inviteCode], [TOKEN, CODE]);
});

test('no command prints a token, a create key or a code it should not', async () => {
  const secrets = { token: TOKEN, key: KEY, code: CODE, newCode: NEW_CODE };
  const shows = async (promise, ...allowed) => {
    const { code, all } = await promise;
    assert.equal(code, 0, all);
    for (const [what, value] of Object.entries(secrets)) assert.equal(all.includes(value), allowed.includes(what), what);
  };
  const group = `/api/groups/${GID}`;
  replies = {
    'POST /api/groups': reply({ code: CODE }),
    'POST /api/join': reply(),
    'POST /api/devices/join': reply({ name: 'alice' }),
    'PUT /api/usage': { stored: 0, skipped: 0 },
    [`GET /api/board/${GID}`]: boardOf([{ name: 'alice', ...always(figures(1, 1, 1)) }]),
    'POST /api/devices': { code: NEW_CODE },
    'POST /api/devices/reset': { signedOut: 0 },
    [`POST ${group}/rejoin`]: { name: 'bob' },
    [`POST ${group}/remove`]: { name: 'bob' },
    [`POST ${group}/rename`]: { groupName: 'Crew' },
    [`POST ${group}/invite`]: { code: NEW_CODE },
  };
  await shows(asOwner(['join', `${server}/join#${CODE}`, '--name', 'alice']));
  rmSync(configFile());
  await shows(asOwner(['join', `${server}/device#${CODE}`]));
  rmSync(configFile());
  await shows(asOwner(['create', '--server', server, '--name', 'alice']), 'code');
  assert.ok(!readFileSync(configFile(), 'utf8').includes(KEY));
  for (const args of [['sync'], ['sync', '--dry-run'], ['board'], ['sign-out-others'], ['rejoin', 'bob'], ['remove', 'bob'], ['rename', 'Crew']]) {
    await shows(asOwner(args));
  }
  await shows(asOwner(['device']), 'newCode');
  await shows(asOwner(['invite']), 'newCode');

  // fetch quotes a header it refuses.
  const { code, all } = await cli(['invite'], { TOKEN_ARENA_CREATE_KEY: `${KEY}\n${KEY}` });
  assert.equal(code, 1);
  assert.ok(!all.includes(KEY), all);

  replies = {};
  for (const args of [['sync'], ['board'], ['device'], ['invite'], ['rename', 'x']]) {
    const failed = await asOwner(args);
    assert.equal(failed.code, 1);
    for (const value of Object.values(secrets)) assert.ok(!failed.all.includes(value));
  }
});

test('--if-changed sends the same usage once an hour', async () => {
  claudeLog();
  joined();
  replies['PUT /api/usage'] = { stored: 1, skipped: 0 };
  const uploads = async (...args) => {
    requests = [];
    await ok(cli(['sync', ...args]));
    return requests.length;
  };
  assert.equal(await uploads('--if-changed'), 1);
  assert.equal(await uploads('--if-changed'), 0);
  assert.equal(await uploads(), 1, 'a plain sync always sends');

  const file = join(home, '.token-arena', 'last-sync.json');
  const last = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...last, at: Date.now() - 60 * 60 * 1000 }));
  assert.equal(await uploads('--if-changed'), 1, 'an hour later');

  await ok(cli(['computer', ' laptop ']));
  assert.equal(await uploads('--if-changed'), 1, 'the name is news too');
  assert.equal(JSON.parse(requests[0].body).computer, 'laptop');
  assert.match((await cli(['computer', '<b>'])).stderr, /1-24 letters/);
});

test('autosync sets up a systemd timer and takes it away', async () => {
  assert.match((await cli(['autosync', 'on'])).stderr, /not in a group yet/);
  joined();
  if (process.platform !== 'linux') {
    assert.match((await cli(['autosync', 'on'])).stderr, /needs Linux/);
    return;
  }
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> "${home}/calls"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'loginctl'), '#!/bin/sh\necho Linger=no\n', { mode: 0o755 });
  const extra = { PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: '/data/50% "x"', SECRET_KEY: 'hidden' };
  assert.match(await ok(cli(['autosync', 'on'], extra)), /every 15 minutes[^]*enable-linger/);

  const units = join(home, '.config', 'systemd', 'user');
  const service = readFileSync(join(units, 'token-arena.service'), 'utf8');
  assert.ok(service.includes(`ExecStart="${process.execPath}" "${CLI}" sync --if-changed\n`), service);
  assert.ok(service.includes('Environment="CODEX_HOME=/data/50%% \\"x\\""\n'), service);
  assert.ok(!service.includes('hidden') && !service.includes(TOKEN));
  assert.match(readFileSync(join(units, 'token-arena.timer'), 'utf8'), /OnCalendar=\*:0\/15\n/);
  assert.match(readFileSync(join(home, 'calls'), 'utf8'), /--user enable token-arena\.timer\n--user restart token-arena\.timer\n/);

  await ok(cli(['autosync', 'off'], extra));
  assert.ok(!existsSync(join(units, 'token-arena.service')) && !existsSync(join(units, 'token-arena.timer')));
});

test('a model named by a path is cut to its file name', async () => {
  const { publicModel } = await import('../cli/src/usage.js');
  for (const path of ['C:\\Users\\x\\a.gguf', 'local/C:/Users/x/a.gguf', '/home/x/a.gguf', '~/a.gguf', 'file:///home/x/a.gguf', '[pi] /home/x/a.gguf', 'local//home/x/a.gguf', './x/a.gguf']) {
    assert.equal(publicModel(path), 'a.gguf', path);
  }
  for (const name of ['openai/gpt-5', '[pi] gpt-5', 'claude-opus-4-5', '@cf/meta/llama-3', 'hf.co/org/model:Q4']) {
    assert.equal(publicModel(name), name);
  }
});
