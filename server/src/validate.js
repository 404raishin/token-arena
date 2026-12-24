// All input checks. Each parser returns the clean value or throws Invalid.
export class Invalid extends Error {}

export const MAX_ROWS = 5000;
// ccusage's name for a tool. No colon: it is part of a `{date}:{tool}` field.
const TOOL = /^[a-z0-9][a-z0-9-]{0,31}$/;
const COUNTS = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens'];
const ROW_KEYS = ['date', 'tool', 'model', ...COUNTS, 'costUSD'];

export const rowTokens = (r) => COUNTS.reduce((sum, k) => sum + r[k], 0);

const fail = (message) => {
  throw new Invalid(message);
};

// Exactly these keys, nothing extra.
function object(value, keys, what) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${what} must be an object`);
  const extra = Object.keys(value).find((k) => !keys.includes(k));
  if (extra !== undefined) fail(`${what} has unknown field "${extra.slice(0, 40)}"`);
  return value;
}

// Alphabets whose letters look alike. A name may use one of them, so nobody can
// pose as "Alice" with a Cyrillic "A".
const LOOKALIKES = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u];

// NFKC also turns full-width letters into plain ones.
export const tidyName = (s) => s.normalize('NFKC').replace(/ +/g, ' ').trim();

function name(value, max, what) {
  const s = typeof value === 'string' ? tidyName(value) : '';
  const ok =
    s.length <= max &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u.test(s) &&
    // Letters that draw nothing, such as the Hangul filler.
    !/\p{Default_Ignorable_Code_Point}/u.test(s);
  if (!ok) fail(`${what} must be 1-${max} letters, digits, spaces, _ . -`);
  if (LOOKALIKES.filter((script) => script.test(s)).length > 1) fail(`${what} mixes alphabets that look alike`);
  return s;
}

function timezone(value) {
  // A name such as Asia/Tokyo: Intl also takes +08:00, but ccusage does not.
  if (typeof value !== 'string' || !/^[A-Za-z][\w+/-]{0,63}$/.test(value)) fail('timezone is invalid');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    fail('timezone is invalid');
  }
  return value;
}

export function parseCreate(body) {
  const b = object(body, ['groupName', 'memberName', 'timezone'], 'body');
  return {
    groupName: name(b.groupName, 40, 'group name'),
    memberName: name(b.memberName, 24, 'name'),
    timezone: timezone(b.timezone),
  };
}

// The name of someone who is already in. Older servers took names that a new
// member could not choose now, so this only has to be a text.
export function parseMember(body) {
  const { name: value } = object(body, ['name'], 'body');
  return typeof value === 'string' && value.trim() && value.length <= 100 ? value : fail('name is invalid');
}

export function parseRename(body) {
  return name(object(body, ['groupName'], 'body').groupName, 40, 'group name');
}

function code(value) {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : fail('code is invalid');
}

export function parseJoin(body) {
  const b = object(body, ['code', 'name'], 'body');
  return { code: code(b.code), name: name(b.name, 24, 'name') };
}

export function parseDeviceId(body) {
  const { id } = object(body, ['id'], 'body');
  return typeof id === 'string' && /^(first|[0-9a-f]{8})$/.test(id) ? id : fail('id is invalid');
}

export function parseDeviceJoin(body) {
  const b = object(body, ['code', 'old'], 'body');
  if (b.old !== undefined && !/^[0-9a-f]{64}$/.test(b.old)) fail('old is invalid');
  return { code: code(b.code), old: b.old };
}

// Names come from local tools: tidy an odd one instead of losing its tokens.
const cleanModel = (s) => [...s.replace(/\p{C}/gu, '').trim()].slice(0, 128).join('') || 'unknown';

function row(r, oldest, newest) {
  const d = r.date;
  const realDate =
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    !Number.isNaN(Date.parse(d)) &&
    new Date(d).toISOString().startsWith(d);
  if (!realDate || d < oldest || d > newest) fail(`date must be between ${oldest} and ${newest}`);
  if (typeof r.tool !== 'string' || !TOOL.test(r.tool)) fail('tool is invalid');
  if (typeof r.model !== 'string') fail('model is invalid');
  for (const k of COUNTS) {
    if (!Number.isSafeInteger(r[k]) || r[k] < 0 || r[k] > 1e13) fail(`${k} is invalid`);
  }
  if (!Number.isFinite(r.costUSD) || r.costUSD < 0 || r.costUSD > 1e7) fail('costUSD is invalid');
  return { ...Object.fromEntries(ROW_KEYS.map((k) => [k, r[k]])), model: cleanModel(r.model) };
}

// Clients resend everything each time, so one odd row (a wrong clock, a damaged
// log) must not block the rest: it is skipped and counted. An unknown field
// still refuses the whole upload.
export function parseUpload(body, { oldest, newest }) {
  const b = object(body, ['rows'], 'body');
  if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS) fail(`rows must be a list of at most ${MAX_ROWS}`);
  for (const r of b.rows) object(r, ROW_KEYS, 'row');
  const rows = new Map();
  let skipped = 0;
  let reason;
  for (const value of b.rows) {
    try {
      const r = row(value, oldest, newest);
      // Two models can share a name once it is shortened: add them up.
      const key = JSON.stringify([r.date, r.tool, r.model]);
      const same = rows.get(key);
      if (same) for (const k of [...COUNTS, 'costUSD']) same[k] += r[k];
      else rows.set(key, r);
    } catch (err) {
      if (!(err instanceof Invalid)) throw err;
      skipped += 1;
      reason ??= err.message;
    }
  }
  if (reason && !rows.size) fail(reason);
  return { rows: [...rows.values()], skipped };
}
