#!/usr/bin/env node
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { configPath, readConfig, writeConfig } from '../src/config.js';
import { collectRows, SYNC_DAYS } from '../src/usage.js';

// The published name, so printed commands stay right if it changes.
const NPX = `npx ${createRequire(import.meta.url)('../package.json').name}`;

const HELP = `token-arena: a token usage leaderboard for friend groups

  create --server <url> --name <you> [--group <group name>] [--timezone <zone>]
         needs the create key in TOKEN_ARENA_CREATE_KEY (or --key)
  join <code> --server <url> --name <you>
  sync [--dry-run]     upload the last ${SYNC_DAYS} days of usage
  board                show the leaderboard`;

const OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  group: { type: 'string' },
  timezone: { type: 'string' },
  key: { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const boardUrl = (c) => `${c.server}/board/${c.groupId}`;

function serverUrl(value) {
  if (!value) throw new Error('--server <url> is required');
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('--server must use https (http is allowed only for localhost)');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

async function call(server, path, { method = 'GET', headers = {}, body } = {}) {
  let res;
  try {
    res = await fetch(server + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body,
      // Never forward a token or key to wherever a redirect points.
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(`cannot reach ${server}: ${err.cause?.message ?? err.message}`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(`server said ${res.status}: ${data?.error ?? 'not a token-arena response'}`);
  return data;
}

// One membership per machine. Overwriting would lose the old token.
async function ensureNotJoined() {
  const config = await readConfig();
  if (config) throw new Error(`already in "${config.groupName}". To switch, delete ${configPath()}`);
}

async function create(values) {
  await ensureNotJoined();
  const server = serverUrl(values.server);
  const key = values.key ?? process.env.TOKEN_ARENA_CREATE_KEY;
  if (!key) throw new Error('set TOKEN_ARENA_CREATE_KEY (or pass --key)');
  if (!values.name) throw new Error('--name <you> is required');
  const body = JSON.stringify({
    groupName: values.group ?? 'token arena',
    memberName: values.name,
    timezone: values.timezone ?? localZone(),
  });
  const data = await call(server, '/api/groups', { method: 'POST', headers: { 'x-create-key': key }, body });
  const config = {
    server,
    groupId: data.groupId,
    groupName: data.groupName,
    timezone: data.timezone,
    name: values.name,
    token: data.token,
    inviteCode: data.code,
  };
  await writeConfig(config);
  console.log(`Created "${data.groupName}" (days follow ${data.timezone}).

Friends join with:
  ${NPX} join ${data.code} --server ${server} --name <name>

Board: ${boardUrl(config)}
Next: ${NPX} sync`);
}

async function join(values, code) {
  await ensureNotJoined();
  const server = serverUrl(values.server);
  if (!code) throw new Error('usage: join <code> --server <url> --name <you>');
  if (!values.name) throw new Error('--name <you> is required');
  const body = JSON.stringify({ code, name: values.name });
  const data = await call(server, '/api/join', { method: 'POST', body });
  const config = {
    server,
    groupId: data.groupId,
    groupName: data.groupName,
    timezone: data.timezone,
    name: values.name,
    token: data.token,
  };
  await writeConfig(config);
  console.log(`Joined "${data.groupName}".\nBoard: ${boardUrl(config)}\nNext: ${NPX} sync`);
}

async function sync(values) {
  const dryRun = values['dry-run'];
  const config = await readConfig();
  if (!config && !dryRun) throw new Error('not in a group yet. Run create or join first');
  const rows = await collectRows(config?.timezone ?? localZone());
  // The dry run prints this very string, so it is what gets sent.
  const body = JSON.stringify({ rows }, null, 2);
  if (dryRun) return console.log(body);
  const { stored } = await call(config.server, '/api/usage', {
    method: 'PUT',
    headers: { authorization: `Bearer ${config.token}` },
    body,
  });
  console.log(`Synced ${stored} rows (last ${SYNC_DAYS} days).\nBoard: ${boardUrl(config)}`);
}

async function board() {
  const config = await readConfig();
  if (!config) throw new Error('not in a group yet. Run create or join first');
  const data = await call(config.server, `/api/board/${config.groupId}`);
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  console.log(`${data.groupName}  ${data.today} (${data.timezone})`);
  for (const [key, label] of [['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Last 30 days']]) {
    console.log(`\n${label}`);
    [...data.members]
      .sort((a, b) => b[key].tokens - a[key].tokens)
      .forEach((m, i) => {
        const tokens = compact.format(m[key].tokens).padStart(8);
        const cost = `$${m[key].costUSD.toFixed(2)}`.padStart(10);
        // Name goes last: wide characters would break column padding.
        console.log(`  ${String(i + 1).padStart(2)}. ${tokens} ${cost}  ${m.name}`);
      });
  }
  console.log(`\nWeb: ${boardUrl(config)}`);
}

try {
  const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [command, argument] = positionals;
  const commands = { create, join, sync, board };
  if (values.help || !Object.hasOwn(commands, command ?? '')) {
    console.log(HELP);
    process.exitCode = values.help || !command ? 0 : 1;
  } else {
    await commands[command](values, argument);
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
}
