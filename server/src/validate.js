// All input checks. Each parser returns the clean value or throws Invalid.
export class Invalid extends Error {}

export const MAX_ROWS = 5000;
// ccusage's name for a tool. No colon: it is part of a `{date}:{tool}` field.
const TOOL = /^[a-z0-9][a-z0-9-]{0,31}$/;
const COUNTS = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens'];
const ROW_KEYS = ['date', 'tool', 'model', ...COUNTS, 'costUSD'];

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

function name(value, max, what) {
  const s = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  const ok = s.length <= max && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u.test(s);
  return ok ? s : fail(`${what} must be 1-${max} letters, digits, spaces, _ . -`);
}

function timezone(value) {
  if (typeof value !== 'string' || value.length > 64) fail('timezone is invalid');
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

export function parseJoin(body) {
  const b = object(body, ['code', 'name'], 'body');
  if (typeof b.code !== 'string' || !/^[0-9a-f]{32}$/.test(b.code)) fail('invite code is invalid');
  return { code: b.code, name: name(b.name, 24, 'name') };
}

function row(value, oldest, newest) {
  const r = object(value, ROW_KEYS, 'row');
  const d = r.date;
  const realDate =
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    !Number.isNaN(Date.parse(d)) &&
    new Date(d).toISOString().startsWith(d);
  if (!realDate || d < oldest || d > newest) fail(`date must be between ${oldest} and ${newest}`);
  if (typeof r.tool !== 'string' || !TOOL.test(r.tool)) fail('tool is invalid');
  if (typeof r.model !== 'string' || !/^[^\p{C}]{1,128}$/u.test(r.model)) fail('model is invalid');
  for (const k of COUNTS) {
    if (!Number.isSafeInteger(r[k]) || r[k] < 0 || r[k] > 1e13) fail(`${k} is invalid`);
  }
  if (!Number.isFinite(r.costUSD) || r.costUSD < 0 || r.costUSD > 1e7) fail('costUSD is invalid');
  return Object.fromEntries(ROW_KEYS.map((k) => [k, r[k]]));
}

export function parseUpload(body, { oldest, newest }) {
  const b = object(body, ['rows'], 'body');
  if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS) fail(`rows must be a list of at most ${MAX_ROWS}`);
  const rows = b.rows.map((r) => row(r, oldest, newest));
  const unique = new Set(rows.map((r) => JSON.stringify([r.date, r.tool, r.model])));
  if (unique.size !== rows.length) fail('duplicate date/tool/model rows');
  return rows;
}
