#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { autosyncOff, autosyncOn } from '../src/autosync.js';
import { boardText, RANKINGS } from '../src/board.js';
import { checkWritable, configPath, isId, oldMembership, readConfig, recentlySent, serverUrl, writeConfig, writeSent } from '../src/config.js';
import { clean } from '../src/text.js';
import { collectRows } from '../src/usage.js';

// Not on npm: an `npx` line would run whatever someone else publishes there.
const SELF = `node "${fileURLToPath(import.meta.url)}"`;

const HELP = `token-arena: a token usage leaderboard for friend groups

  create --server <url> --name <you> [--group <group name>] [--timezone <zone>]
         needs the create key in TOKEN_ARENA_CREATE_KEY (or --key)
  join <invite link> --name <you>      or: join <code> --server <url> --name <you>
  join <device link>   add this computer to your own membership
  sync [--dry-run]     upload your usage from every AI tool found here
       [--if-changed]  not when the same was sent less than an hour ago
  autosync on|off      sync every 15 minutes in the background (Linux)
  computer <name>      what the board calls this computer, if you have several
  board [--by tokens|no-cache|cost]
                       show the leaderboard, ranked by all tokens, by tokens
                       without cache reads and writes, or by cost
  device               make a link that adds another computer of yours
  sign-out-others      end the access of your other computers

For the group owner, with the create key in TOKEN_ARENA_CREATE_KEY. On another
computer add --board <board link>:
  rejoin <name>        let someone who lost their membership join again under
                       the same name, once, within 7 days
  remove <name>        delete a member and their usage
  invite               make a new invite link; the old one stops working
  rename <group name>  give the group another name`;

const OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  group: { type: 'string' },
  timezone: { type: 'string' },
  key: { type: 'string' },
  board: { type: 'string' },
  by: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'if-changed': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

const inviteLink = (server, code) => `${server}/join#${code}`;
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const boardUrl = (c) => `${c.server}/board/${c.groupId}`;

// A board of 50 members stays far below this.
const MAX_REPLY = 10 * 1024 * 1024;

async function limited(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_REPLY) throw new Error('reply too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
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
    throw new Error(`cannot reach ${server}: ${clean(err.cause?.message ?? err.message)}`);
  }
  // Every text in the reply is cleaned here, so none can be forgotten later.
  const tidy = (_, value) => (typeof value === 'string' ? clean(value) : value);
  const data = await limited(res).then((text) => JSON.parse(text, tidy)).catch(() => null);
  if (!res.ok || !data) {
    const reason = typeof data?.error === 'string' ? data.error : 'not a token-arena response';
    const help = res.status === 401
      ? `\nThis computer was signed out or removed. To join again,\nrename ${configPath()} to config-old.json first`
      : '';
    throw new Error(`server said ${res.status}: ${reason}${help}`);
  }
  return data;
}

// One membership per machine. Overwriting would lose the old token.
async function ensureNotJoined() {
  const config = await readConfig();
  if (config) throw new Error(`already in "${clean(config.groupName)}". To switch, move ${configPath()} somewhere safe: it is your only proof of membership`);
}

function createKey(values) {
  const key = (values.key ?? process.env.TOKEN_ARENA_CREATE_KEY)?.trim();
  if (!key) throw new Error('set TOKEN_ARENA_CREATE_KEY (or pass --key)');
  // fetch would refuse such a key with an error that quotes it.
  if (!/^[\x20-\x7e]+$/.test(key)) throw new Error('the create key holds a line break or an unusual character');
  return key;
}

function newName(values) {
  const name = values.name?.trim();
  if (!name) throw new Error('--name <you> is required');
  return name;
}

function serverCode(code) {
  if (!isId(code)) throw new Error('unexpected server reply: no valid code');
  return code;
}

// The config made from the server's reply. `name` is what was asked for, the
// server may have corrected it.
async function saveMembership(server, data, name, extra) {
  const { groupId, groupName, timezone, token } = data;
  const config = { server, groupId, groupName, timezone, name: data.name ?? name, token, ...extra };
  await writeConfig(config);
  return config;
}

async function create(values) {
  await ensureNotJoined();
  const server = serverUrl(values.server);
  const key = createKey(values);
  const name = newName(values);
  const body = JSON.stringify({
    groupName: values.group ?? 'token arena',
    memberName: name,
    timezone: values.timezone ?? localZone(),
  });
  await checkWritable();
  const data = await call(server, '/api/groups', { method: 'POST', headers: { 'x-create-key': key }, body });
  const code = serverCode(data.code);
  const config = await saveMembership(server, data, name, { inviteCode: code });
  console.log(`Created "${config.groupName}" (days follow ${config.timezone}).

Send friends this invite link, for the Windows app:
  ${inviteLink(server, code)}
On Linux they run:
  curl -fsSL https://raw.githubusercontent.com/404raishin/token-arena/main/install.sh | sh -s -- "${inviteLink(server, code)}" --name <name>

Board: ${boardUrl(config)}
Next: ${SELF} sync`);
}

// An invite link, a device link, or the bare invite code with --server.
function parseLink(text, server) {
  const link = text?.trim().match(/^(.+)\/(join|device)\/?#([0-9a-f]{32})$/);
  if (link) return { server: serverUrl(link[1]), code: link[3], device: link[2] === 'device' };
  if (isId(text)) return { server: serverUrl(server), code: text, device: false };
  throw new Error('usage: join <link> --name <you>, with the whole link, like https://.../join#code');
}

async function join(values, text) {
  await ensureNotJoined();
  const { server, code, device } = parseLink(text, values.server);
  // A device link belongs to a member, so the server knows the name.
  const name = device ? undefined : newName(values);
  await checkWritable();
  const old = await oldMembership(server);
  const body = JSON.stringify(device ? { code, old: old?.token } : { code, name });
  const data = await call(server, device ? '/api/devices/join' : '/api/join', { method: 'POST', body });
  // Only the group's creator has an invite code, and the server never sends it.
  const own = old?.groupId === data.groupId && old.inviteCode ? { inviteCode: old.inviteCode } : {};
  const config = await saveMembership(server, data, name, own);
  const as = device ? ` as another computer of "${config.name}"` : '';
  console.log(`Joined "${config.groupName}"${as}.\nBoard: ${boardUrl(config)}\nNext: ${SELF} sync`);
}

async function membership() {
  const config = await readConfig();
  if (!config) throw new Error('not in a group yet. Run create or join first');
  return config;
}

const signedIn = (config) => ({ authorization: `Bearer ${config.token}` });

async function sync(values) {
  const dryRun = values['dry-run'];
  const config = dryRun ? await readConfig() : await membership();
  const rows = await collectRows(config?.timezone ?? localZone());
  // The dry run prints this very string, so it is what gets sent.
  const body = JSON.stringify({ rows, computer: config?.computer }, null, 2);
  if (dryRun) return console.log(body);
  if (values['if-changed'] && (await recentlySent(config, body))) return console.log('Nothing new since the last sync.');
  const { stored, skipped } = await call(config.server, '/api/usage', {
    method: 'PUT',
    headers: signedIn(config),
    body,
  });
  await writeSent(config, body);
  const note = skipped ? ` Skipped ${skipped} with an impossible date or count.` : '';
  console.log(`Synced ${stored} rows.${note}\nBoard: ${boardUrl(config)}`);
}

async function computer(values, name) {
  const text = name?.trim();
  if (!text) throw new Error('usage: computer <name>');
  // The server's rule. A name it refuses would stop every sync.
  if (text.length > 24 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u.test(text)) {
    throw new Error('the name must be 1-24 letters, digits, spaces, _ . -');
  }
  await writeConfig({ ...(await membership()), computer: text });
  console.log(`From the next sync the board calls this computer "${text}". Everyone with the board link can see it.`);
}

async function autosync(values, state) {
  if (state === 'off') {
    await autosyncOff();
    return console.log('Automatic sync is off.');
  }
  if (state !== 'on') throw new Error('usage: autosync on|off');
  await membership();
  const lingers = await autosyncOn(fileURLToPath(import.meta.url));
  console.log(`This computer now syncs every 15 minutes.${lingers ? '' : '\nOnly while you are logged in. To sync without that: loginctl enable-linger'}
See how it went: journalctl --user -u token-arena`);
}

async function board(values) {
  const by = values.by ?? 'tokens';
  if (!Object.hasOwn(RANKINGS, by)) throw new Error(`--by must be one of: ${Object.keys(RANKINGS).join(', ')}`);
  const config = await membership();
  const data = await call(config.server, `/api/board/${config.groupId}`);
  console.log(`${boardText(data, { by, me: config.name })}\n\nWeb: ${boardUrl(config)}`);
}

async function device() {
  const config = await membership();
  const data = await call(config.server, '/api/devices', { method: 'POST', headers: signedIn(config) });
  console.log(`To add another computer of yours, open this link there in the Windows app,
or run \`join <link>\` with this program. It works once, within an hour:
  ${config.server}/device#${serverCode(data.code)}

Keep it to yourself: it adds usage under your name and can sign out your computers.
The board adds your computers up. A tool that already syncs its logs between
them would be counted twice.`);
}

async function signOutOthers() {
  const config = await membership();
  const { signedOut } = await call(config.server, '/api/devices/reset', { method: 'POST', headers: signedIn(config) });
  console.log(`Signed out ${signedOut} other computer${signedOut === 1 ? '' : 's'}. What they uploaded stays counted.`);
}

// The group to manage: --board <link>, or the one this computer belongs to.
async function managed(values, action, body = {}) {
  const key = createKey(values);
  const config = await readConfig();
  let server = config?.server;
  let groupId = config?.groupId;
  if (values.board) {
    const link = values.board.match(/^(.+)\/board\/([0-9a-f]{32})\/?(?:[?#].*)?$/);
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
  const code = serverCode(data.code);
  if (own) await writeConfig({ ...own, inviteCode: code });
  console.log(`New invite link (the old one no longer works, members stay):\n  ${inviteLink(server, code)}`);
}

async function rename(values, name) {
  if (!name) throw new Error('usage: rename <group name>');
  const { data, own } = await managed(values, 'rename', { groupName: name });
  if (own) await writeConfig({ ...own, groupName: data.groupName });
  console.log(`The group is now called "${data.groupName}".`);
}

try {
  const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [command, argument, ...rest] = positionals;
  const commands = { create, join, sync, autosync, computer, board, device, 'sign-out-others': signOutOthers, rejoin, remove, invite, rename };
  if (values.help || !Object.hasOwn(commands, command ?? '')) {
    console.log(HELP);
    process.exitCode = values.help || !command ? 0 : 1;
  } else {
    // `remove Bob Smith` must not remove Bob.
    if (rest.length) throw new Error('too many words: put quotes around a name with spaces');
    await commands[command](values, argument);
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
}
