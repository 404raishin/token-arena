#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { configPath, readConfig, writeConfig } from '../src/config.js';
import { collectRows } from '../src/usage.js';

// Not on npm: an `npx` line would run whatever someone else publishes there.
const SELF = `node "${fileURLToPath(import.meta.url)}"`;

const HELP = `token-arena: a token usage leaderboard for friend groups

  create --server <url> --name <you> [--group <group name>] [--timezone <zone>]
         needs the create key in TOKEN_ARENA_CREATE_KEY (or --key)
  join <code> --server <url> --name <you>
  sync [--dry-run]     upload your usage from every AI tool found here
  board                show the leaderboard

For the group owner, with the create key in TOKEN_ARENA_CREATE_KEY. On another
computer add --board <board link>:
  rejoin <name>        let someone who lost their membership join again under
                       the same name, once, within 7 days
  remove <name>        delete a member and their usage
  invite               make a new invite link; the old one stops working`;

const OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  group: { type: 'string' },
  timezone: { type: 'string' },
  key: { type: 'string' },
  board: { type: 'string' },
  'dry-run': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

const inviteLink = (server, code) => `${server}/join#${code}`;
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
  if (config) throw new Error(`already in "${config.groupName}". To switch, move ${configPath()} somewhere safe: it is your only proof of membership`);
}

function createKey(values) {
  const key = values.key ?? process.env.TOKEN_ARENA_CREATE_KEY;
  if (!key) throw new Error('set TOKEN_ARENA_CREATE_KEY (or pass --key)');
  return key;
}

async function create(values) {
  await ensureNotJoined();
  const server = serverUrl(values.server);
  const key = createKey(values);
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

Send friends this invite link, for the Windows app:
  ${inviteLink(server, data.code)}
Without Windows, from a copy of this repository:
  node cli/bin/token-arena.js join ${data.code} --server ${server} --name <name>

Board: ${boardUrl(config)}
Next: ${SELF} sync`);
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
  console.log(`Joined "${data.groupName}".\nBoard: ${boardUrl(config)}\nNext: ${SELF} sync`);
}

async function sync(values) {
  const dryRun = values['dry-run'];
  const config = await readConfig();
  if (!config && !dryRun) throw new Error('not in a group yet. Run create or join first');
  const rows = await collectRows(config?.timezone ?? localZone());
  // The dry run prints this very string, so it is what gets sent.
  const body = JSON.stringify({ rows }, null, 2);
  if (dryRun) return console.log(body);
  const { stored, skipped } = await call(config.server, '/api/usage', {
    method: 'PUT',
    headers: { authorization: `Bearer ${config.token}` },
    body,
  });
  const note = skipped ? ` Skipped ${skipped} with an impossible date or count.` : '';
  console.log(`Synced ${stored} rows.${note}\nBoard: ${boardUrl(config)}`);
}

async function board() {
  const config = await readConfig();
  if (!config) throw new Error('not in a group yet. Run create or join first');
  const data = await call(config.server, `/api/board/${config.groupId}`);
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  console.log(`${data.groupName}  ${data.today} (${data.timezone})`);
  for (const [key, label] of [['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Last 30 days'], ['total', 'All time']]) {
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

// The group to manage: --board <link>, or the one this computer belongs to.
async function managed(values, action, body = {}) {
  const key = createKey(values);
  const config = await readConfig();
  let server = config?.server;
  let groupId = config?.groupId;
  if (values.board) {
    const link = values.board.match(/^(.+)\/board\/([0-9a-f]{32})\/?$/);
    if (!link) throw new Error('--board needs a link like https://.../board/<id>');
    server = serverUrl(link[1]);
    groupId = link[2];
  }
  if (!server) throw new Error('not in a group here. Add --board <board link>');
  const data = await call(server, `/api/groups/${groupId}/${action}`, {
    method: 'POST',
    headers: { 'x-create-key': key },
    body: JSON.stringify(body),
  });
  return { data, server, own: config?.server === server && config.groupId === groupId ? config : null };
}

async function rejoin(values, name) {
  if (!name) throw new Error('usage: rejoin <name>');
  const { data } = await managed(values, 'rejoin', { name });
  console.log(`"${data.name}" can join again with the invite link and that same name, once, within 7 days.`);
}

async function remove(values, name) {
  if (!name) throw new Error('usage: remove <name>');
  const { data } = await managed(values, 'remove', { name });
  console.log(`Removed "${data.name}" and their usage. They can still join again until you run invite.`);
}

async function invite(values) {
  const { data, server, own } = await managed(values, 'invite');
  if (own) await writeConfig({ ...own, inviteCode: data.code });
  console.log(`New invite link (the old one no longer works, members stay):\n  ${inviteLink(server, data.code)}`);
}

try {
  const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [command, argument] = positionals;
  const commands = { create, join, sync, board, rejoin, remove, invite };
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
