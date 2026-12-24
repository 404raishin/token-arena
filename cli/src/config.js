// ~/.token-arena/config.json holds the server URL and this member's token.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const configPath = () => join(homedir(), '.token-arena', 'config.json');

export const isId = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

export function serverUrl(value) {
  if (!value) throw new Error('--server <url> is required');
  if (!URL.canParse(value)) throw new Error('the server is not a web address like https://...');
  const url = new URL(value);
  if (url.username || url.password) throw new Error('the server address must not hold a user name or password');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('the server must use https (http is allowed only for localhost)');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// Every membership passes here, on its way into the file and out of it.
function checkMembership(config, problem) {
  const bad = (field) => new Error(`${problem}: ${field} is missing or invalid`);
  // It becomes an argument of ccusage.
  if (typeof config?.timezone !== 'string' || !/^[A-Za-z][\w+/-]{0,63}$/.test(config.timezone)) throw bad('timezone');
  // It becomes a part of addresses.
  if (!isId(config.groupId)) throw bad('groupId');
  if (typeof config.token !== 'string' || !/^[0-9a-f]{64}$/.test(config.token)) throw bad('token');
  for (const field of ['server', 'groupName', 'name']) if (typeof config[field] !== 'string') throw bad(field);
  return { ...config, server: serverUrl(config.server) };
}

export async function readConfig() {
  let config;
  try {
    config = JSON.parse(await readFile(configPath(), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    // A parse error quotes the file, which holds the token.
    throw new Error(`cannot read ${configPath()}: ${err.code ?? 'it is not valid JSON'}`);
  }
  return checkMembership(config, `cannot use ${configPath()}`);
}

// The membership that was moved to config-old.json after this computer was
// signed out. Its token no longer works, but shows the server that the same
// computer is coming back, so its days are not counted twice.
export async function oldMembership(server) {
  try {
    const old = JSON.parse(await readFile(join(dirname(configPath()), 'config-old.json'), 'utf8'));
    return old.server === server && /^[0-9a-f]{64}$/.test(old.token) ? old : undefined;
  } catch {
    return undefined;
  }
}

// Renamed into place, so a crash cannot leave a half-written token behind.
const tempPath = () => `${configPath()}.tmp`;

// Joining spends the name or the link on the server, so check first that the
// membership can be saved.
export async function checkWritable() {
  try {
    await mkdir(dirname(configPath()), { recursive: true, mode: 0o700 });
    await writeFile(tempPath(), '', { mode: 0o600 });
    await rm(tempPath());
  } catch (err) {
    throw new Error(`cannot save ${configPath()}: ${err.message}`);
  }
}

export async function writeConfig(config) {
  const checked = checkMembership(config, 'unexpected server reply');
  await mkdir(dirname(configPath()), { recursive: true, mode: 0o700 });
  await writeFile(tempPath(), `${JSON.stringify(checked, null, 2)}\n`, { mode: 0o600 });
  await rename(tempPath(), configPath());
}

// What was sent last, as a hash, so that the timer does not send it again and
// use up the server's free database quota. The app does the same. Once an hour
// it is sent anyway: the board shows when each computer last synced.
const sentPath = () => join(dirname(configPath()), 'last-sync.json');
const RESEND_MS = 55 * 60 * 1000;
const sentHash = (config, body) => createHash('sha256').update(`${config.server} ${config.token} ${body}`).digest('hex');

export async function recentlySent(config, body) {
  try {
    const { hash, at } = JSON.parse(await readFile(sentPath(), 'utf8'));
    const age = Date.now() - at;
    return hash === sentHash(config, body) && age >= 0 && age < RESEND_MS;
  } catch {
    return false;
  }
}

export const writeSent = (config, body) =>
  writeFile(sentPath(), JSON.stringify({ hash: sentHash(config, body), at: Date.now() }), { mode: 0o600 });
