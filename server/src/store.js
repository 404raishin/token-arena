// Redis layout. Every value is a JSON object or array, so the client's
// auto-deserialization never turns a string into a number or boolean.
//
//   ta:group:{gid}          {name, timezone, invite: sha256 of the valid code}
//   ta:invite:{sha256}      {gid}
//   ta:token:{sha256}       {gid, uid, dev, v}
//   ta:members:{gid}        hash  n:{lowercased name} -> {uid, name, token: sha256}
//   ta:rejoin:{gid}:{lowercased name}   {uid}, expires
//   ta:code:{sha256}        {gid, uid, by}, expires: adds a computer to a member;
//                           by = token hash of the computer that made it
//   ta:devices:{gid}        hash  {uid}:{dev} -> {token: sha256 or null}
//   ta:usage:{gid}:{uid}    hash  {date}:{tool} -> [rows], synced -> {at}
//   ta:usage:{gid}:{uid}:{dev}   the same, for a member's other computers
//   ta:summary:{gid}        hash  {uid} -> what the board needs, see summary.js
//
// A member's first computer has no `dev`. Tokens without `v` were made before
// 0.2.2, when the member did not store the token's hash.
import { createHash, randomBytes } from 'node:crypto';
import { summarize } from './summary.js';
import { Invalid, rowTokens } from './validate.js';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomId = (bytes) => randomBytes(bytes).toString('hex');

export const MAX_MEMBERS = 50;
// Computers that can sync now, and all that ever did.
export const MAX_COMPUTERS = 5;
const MAX_SLOTS = 20;
// Per computer. Years of heavy use stay far below it.
export const MAX_STORED_ROWS = 20_000;
const NAME_TAKEN =
  'name already taken in this group. Is it yours? Use "Add another computer" on the computer that has it, or ask the group owner to let you rejoin';
// ccusage knows about 20. A made-up flood of them would make the board too big.
export const MAX_TOOLS = 50;
const REJOIN_SECONDS = 7 * 24 * 60 * 60;
const DEVICE_SECONDS = 60 * 60;

const groupKey = (gid) => `ta:group:${gid}`;
const membersKey = (gid) => `ta:members:${gid}`;
const devicesKey = (gid) => `ta:devices:${gid}`;
const summaryKey = (gid) => `ta:summary:${gid}`;
const usageKey = (gid, uid, dev) => `ta:usage:${gid}:${uid}${dev ? `:${dev}` : ''}`;
const tokenKey = (hash) => `ta:token:${hash}`;
const inviteKey = (hash) => `ta:invite:${hash}`;
const codeKey = (hash) => `ta:code:${hash}`;
const rejoinKey = (gid, name) => `ta:rejoin:${gid}:${name.toLowerCase()}`;
const memberField = (name) => `n:${name.toLowerCase()}`;
const sumTokens = (rows) => rows.reduce((sum, r) => sum + rowTokens(r), 0);

export function createStore(redis) {
  const findMember = async (gid, uid) =>
    Object.entries((await redis.hgetall(membersKey(gid))) ?? {}).find(([, m]) => m.uid === uid);

  const devicesOf = async (gid, uid) =>
    Object.entries((await redis.hgetall(devicesKey(gid))) ?? {})
      .filter(([field]) => field.startsWith(`${uid}:`))
      .map(([field, { token }]) => ({ field, dev: field.slice(uid.length + 1), token }));

  // Computers that can sync. The first one counts until it is signed out (null).
  const activeCount = (member, devices) =>
    devices.filter(({ token }) => token).length + (member.token === null ? 0 : 1);

  const addMember = async (gid, name) => {
    const members = membersKey(gid);
    const field = memberField(name);
    const taken = { error: NAME_TAKEN };
    const token = randomId(32);
    const hash = sha256(token);

    const existing = await redis.hget(members, field);
    if (existing) {
      if (!(await redis.getdel(rejoinKey(gid, name)))) return taken;
      // The same place as before, so a reinstall never counts twice.
      await redis.set(tokenKey(hash), { gid, uid: existing.uid, v: 1 });
      await redis.hset(members, { [field]: { ...existing, token: hash } });
      if (existing.token) await redis.del(tokenKey(existing.token));
      // Typed as "bob", the board still says "Bob".
      return { token, name: existing.name };
    }

    const full = { error: 'group is full' };
    if ((await redis.hlen(members)) >= MAX_MEMBERS) return full;
    const uid = randomId(8);
    // The token goes first, so a failure in between never blocks the name.
    await redis.set(tokenKey(hash), { gid, uid, v: 1 });
    if (!(await redis.hsetnx(members, field, { uid, name, token: hash }))) {
      // The client retries lost replies, so the name may be taken by this very call.
      if ((await redis.hget(members, field))?.token !== hash) {
        await redis.del(tokenKey(hash));
        return taken;
      }
    }
    // Two joins at once can both pass the first check.
    if ((await redis.hlen(members)) > MAX_MEMBERS) {
      await redis.hdel(members, field);
      await redis.del(tokenKey(hash));
      return full;
    }
    return { token, name };
  };

  // Rewrites the member's line on the board from everything stored for them.
  const writeSummary = async (gid, uid, today, known = {}) => {
    const devs = ['', ...(await devicesOf(gid, uid)).map(({ dev }) => dev)];
    const slots = await Promise.all(
      devs.map(async (dev) => known[dev] ?? (await redis.hgetall(usageKey(gid, uid, dev))) ?? {}),
    );
    const summary = summarize(slots, today);
    await redis.hset(summaryKey(gid), { [uid]: summary });
    return summary;
  };

  return {
    async createGroup({ groupName, memberName, timezone }) {
      const gid = randomId(16);
      const code = randomId(16);
      await redis.set(groupKey(gid), { name: groupName, timezone, invite: sha256(code) });
      const { token } = await addMember(gid, memberName);
      await redis.set(inviteKey(sha256(code)), { gid });
      return { gid, code, token };
    },

    async join({ code, name }) {
      const hash = sha256(code);
      const invite = await redis.get(inviteKey(hash));
      const group = invite && (await redis.get(groupKey(invite.gid)));
      if (!group || (group.invite && group.invite !== hash)) return { error: 'unknown invite code' };
      const { error, ...added } = await addMember(invite.gid, name);
      return error ? { error } : { gid: invite.gid, group, ...added };
    },

    async remove(gid, name) {
      const member = await redis.hget(membersKey(gid), memberField(name));
      if (!member) return null;
      const { uid } = member;
      const devices = await devicesOf(gid, uid);
      await redis.hdel(membersKey(gid), memberField(name));
      await redis.hdel(summaryKey(gid), uid);
      if (devices.length) await redis.hdel(devicesKey(gid), ...devices.map(({ field }) => field));
      const tokens = [member.token, ...devices.map(({ token }) => token)].filter(Boolean);
      await redis.del(
        rejoinKey(gid, name),
        usageKey(gid, uid),
        ...devices.map(({ dev }) => usageKey(gid, uid, dev)),
        ...tokens.map(tokenKey),
      );
      return member.name;
    },

    async rejoin(gid, name) {
      const member = await redis.hget(membersKey(gid), memberField(name));
      if (!member) return null;
      await redis.set(rejoinKey(gid, name), { uid: member.uid }, { ex: REJOIN_SECONDS });
      return member.name;
    },

    async newInvite(gid) {
      const code = randomId(16);
      const hash = sha256(code);
      const group = await redis.get(groupKey(gid));
      await redis.set(inviteKey(hash), { gid });
      await redis.set(groupKey(gid), { ...group, invite: hash });
      if (group.invite) await redis.del(inviteKey(group.invite));
      return code;
    },

    async rename(gid, name) {
      await redis.set(groupKey(gid), { ...(await redis.get(groupKey(gid))), name });
      return name;
    },

    // A code that adds one more computer to this member.
    async deviceCode({ gid, uid, hash }) {
      const code = randomId(16);
      await redis.set(codeKey(sha256(code)), { gid, uid, by: hash }, { ex: DEVICE_SECONDS });
      return code;
    },

    async joinDevice(code) {
      const unknown = { error: 'unknown or used link' };
      const target = await redis.getdel(codeKey(sha256(code)));
      if (!target) return unknown;
      const { gid, uid, by } = target;
      // Signing a computer out ends the links it made.
      if (!(await redis.get(tokenKey(by)))) return unknown;
      const group = await redis.get(groupKey(gid));
      const member = (await findMember(gid, uid))?.[1];
      if (!group || !member) return unknown;
      const devices = await devicesOf(gid, uid);
      const full = { error: 'too many computers' };
      if (activeCount(member, devices) >= MAX_COMPUTERS || devices.length + 1 >= MAX_SLOTS) return full;
      const token = randomId(32);
      const hash = sha256(token);
      const dev = randomId(4);
      await redis.set(tokenKey(hash), { gid, uid, dev, v: 1 });
      await redis.hset(devicesKey(gid), { [`${uid}:${dev}`]: { token: hash } });
      // Two computers at once can both pass the first check.
      if (activeCount(member, await devicesOf(gid, uid)) > MAX_COMPUTERS) {
        await redis.hdel(devicesKey(gid), `${uid}:${dev}`);
        await redis.del(tokenKey(hash));
        return full;
      }
      return { gid, token, group, name: member.name };
    },

    // Only the calling computer keeps its access. What the others uploaded stays.
    async signOutOthers({ gid, uid, dev }) {
      const [field, member] = (await findMember(gid, uid)) ?? [];
      if (!member) return 0;
      const others = (await devicesOf(gid, uid)).filter((d) => d.token && d.dev !== dev);
      const tokens = others.map(({ token }) => token);
      if (others.length) {
        await redis.hset(devicesKey(gid), Object.fromEntries(others.map((d) => [d.field, { token: null }])));
      }
      if (dev && member.token) {
        tokens.push(member.token);
        await redis.hset(membersKey(gid), { [field]: { ...member, token: null } });
      }
      if (tokens.length) await redis.del(...tokens.map(tokenKey));
      return tokens.length;
    },

    async auth(token) {
      const hash = sha256(token);
      const who = await redis.get(tokenKey(hash));
      if (who && !who.v) {
        // Made before 0.2.2: note the hash, so a rejoin can end this token.
        const [field, member] = (await findMember(who.gid, who.uid)) ?? [];
        // Null means signed out, so only a hash that was never stored may be noted.
        if (!member || (member.token !== undefined && member.token !== hash)) return null;
        await redis.hset(membersKey(who.gid), { [field]: { ...member, token: hash } });
        await redis.set(tokenKey(hash), { ...who, v: 1 });
      }
      return who && { ...who, hash };
    },

    group: (gid) => redis.get(groupKey(gid)),

    // Replaces each uploaded day+tool as a whole, so repeat syncs never add up.
    // Days missing from the upload are kept, and days older than `replaceFrom`
    // never shrink: local logs get cleaned up.
    async saveUsage({ gid, uid, dev }, rows, { replaceFrom, today }) {
      const key = usageKey(gid, uid, dev);
      const fields = {};
      for (const { date, tool, ...rest } of rows) {
        (fields[`${date}:${tool}`] ??= []).push(rest);
      }
      const stored = (await redis.hgetall(key)) ?? {};
      for (const field of Object.keys(fields)) {
        const old = stored[field];
        if (!old) continue;
        if (field.slice(0, 10) < replaceFrom && sumTokens(fields[field]) < sumTokens(old)) {
          delete fields[field];
          continue;
        }
        // ccusage reports $0 when it cannot download prices: keep the known cost.
        for (const r of fields[field]) {
          if (r.costUSD === 0) r.costUSD = old.find((o) => o.model === r.model)?.costUSD ?? 0;
        }
      }
      const { synced: _, ...before } = stored;
      const days = { ...before, ...fields };
      const total = Object.values(days).reduce((sum, list) => sum + list.length, 0);
      if (total > MAX_STORED_ROWS) throw new Invalid('too much history for one computer');
      if (new Set(Object.keys(days).map((field) => field.slice(11))).size > MAX_TOOLS) {
        throw new Invalid('too many different tools');
      }
      const synced = { at: new Date().toISOString() };
      await redis.hset(key, { ...fields, synced });
      await writeSummary(gid, uid, today, { [dev ?? '']: { ...days, synced } });
    },

    // Three commands, whatever the size of the group.
    async board(gid, today) {
      const [group, members, summaries] = await Promise.all([
        redis.get(groupKey(gid)),
        redis.hgetall(membersKey(gid)),
        redis.hgetall(summaryKey(gid)),
      ]);
      if (!group) return null;
      return {
        group,
        members: await Promise.all(
          Object.values(members ?? {}).map(async ({ uid, name }) => ({
            name,
            // Missing for usage stored before 0.3.0.
            summary: summaries?.[uid] ?? (await writeSummary(gid, uid, today(group.timezone))),
          })),
        ),
      };
    },
  };
}
