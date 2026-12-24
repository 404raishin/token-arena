// Redis layout. Every value is a JSON object or array, so the client's
// auto-deserialization never turns a string into a number or boolean.
//
//   ta:group:{gid}          {name, timezone, invite: sha256 of the valid code}
//   ta:invite:{sha256}      {gid}
//   ta:token:{sha256}       {gid, uid, dev, v}
//   ta:members:{gid}        hash  n:{lowercased name} -> {uid, name, token: sha256}
//                           signed out: token null, was = the hash it had
//   ta:rejoin:{gid}:{lowercased name}   {uid}, expires
//   ta:code:{sha256}        {gid, uid, by}, expires: adds a computer to a member;
//                           by = token hash of the computer that made it
//   ta:devices:{gid}        hash  {uid}:{dev} -> {token, was}, as for members
//   ta:gone:{uid}           {}, expires: this member was removed
//   ta:usage:{gid}:{uid}    hash  {date}:{tool} -> [rows], synced -> {at}
//   ta:usage:{gid}:{uid}:{dev}   the same, for a member's other computers
//   ta:summary:{gid}        hash  {uid} -> what the board needs, see summary.js
//   ta:stats:{gid}          {today, members: {uid: see stats.js}}, expires
//
// A member's first computer has no `dev`. Tokens without `v` were made before
// 0.2.2, when the member did not store the token's hash.
import { createHash, randomBytes } from 'node:crypto';
import { memberStats } from './stats.js';
import { summarize } from './summary.js';
import { Invalid, rowTokens, tidyName } from './validate.js';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomId = (bytes) => randomBytes(bytes).toString('hex');

export const MAX_MEMBERS = 50;
// Computers that can sync now, and all that ever did.
export const MAX_COMPUTERS = 5;
const MAX_SLOTS = 20;
// What a member's first computer is called outside, where it needs a name.
const FIRST = 'first';
// Per computer. Years of heavy use stay far below it.
export const MAX_STORED_ROWS = 20_000;
const NAME_TAKEN =
  'name already taken in this group. Is it yours? Use "Add another computer" on the computer that has it, or ask the group owner to let you rejoin';
// ccusage knows about 20. A made-up flood of them would make the board too big.
export const MAX_TOOLS = 50;
const REJOIN_SECONDS = 7 * 24 * 60 * 60;
const DEVICE_SECONDS = 60 * 60;
// Stats read every stored row of the group, so many readers share one result.
const STATS_SECONDS = 10 * 60;
// Far longer than any request takes.
const GONE_SECONDS = 60 * 60;

const groupKey = (gid) => `ta:group:${gid}`;
const membersKey = (gid) => `ta:members:${gid}`;
const devicesKey = (gid) => `ta:devices:${gid}`;
const summaryKey = (gid) => `ta:summary:${gid}`;
const statsKey = (gid) => `ta:stats:${gid}`;
const usageKey = (gid, uid, dev) => `ta:usage:${gid}:${uid}${dev ? `:${dev}` : ''}`;
const tokenKey = (hash) => `ta:token:${hash}`;
const inviteKey = (hash) => `ta:invite:${hash}`;
const codeKey = (hash) => `ta:code:${hash}`;
const goneKey = (uid) => `ta:gone:${uid}`;
const rejoinKey = (gid, name) => `ta:rejoin:${gid}:${name.toLowerCase()}`;
const memberField = (name) => `n:${name.toLowerCase()}`;
const sumTokens = (rows) => rows.reduce((sum, r) => sum + rowTokens(r), 0);

export function createStore(redis) {
  const findMember = async (gid, uid) =>
    Object.entries((await redis.hgetall(membersKey(gid))) ?? {}).find(([, m]) => m.uid === uid);

  // Names stored before 0.3.0 can hold double spaces or full-width letters.
  const findByName = async (gid, name) => {
    const members = (await redis.hgetall(membersKey(gid))) ?? {};
    const field = memberField(name);
    if (members[field]) return [field, members[field]];
    const wanted = tidyName(name).toLowerCase();
    return Object.entries(members).find(([, m]) => tidyName(m.name).toLowerCase() === wanted);
  };

  const devicesOf = async (gid, uid) =>
    Object.entries((await redis.hgetall(devicesKey(gid))) ?? {})
      .filter(([field]) => field.startsWith(`${uid}:`))
      .map(([field, device]) => ({ field, dev: field.slice(uid.length + 1), ...device }));

  // Deletes everything a member has here.
  const erase = async ({ gid, uid, dev = '', hash }) => {
    const [field, member] = (await findMember(gid, uid)) ?? [];
    const devices = await devicesOf(gid, uid);
    if (field) await redis.hdel(membersKey(gid), field);
    if (devices.length) await redis.hdel(devicesKey(gid), ...devices.map((d) => d.field));
    await redis.hdel(summaryKey(gid), uid);
    const devs = new Set(['', dev, ...devices.map((d) => d.dev)]);
    const hashes = [hash, member?.token, ...devices.map((d) => d.token)].filter(Boolean);
    await redis.del(...[...devs].map((d) => usageKey(gid, uid, d)), ...hashes.map(tokenKey));
  };

  // For after a write: a request that was under way while the member was removed
  // must not leave anything behind.
  const wasRemoved = async (who) => {
    if (!(await redis.get(goneKey(who.uid)))) return false;
    await erase(who);
    return true;
  };

  // Computers that can sync. The first one counts until it is signed out (null).
  const activeCount = (member, devices) =>
    devices.filter(({ token }) => token).length + (member.token === null ? 0 : 1);

  const addMember = async (gid, name) => {
    const members = membersKey(gid);
    const field = memberField(name);
    const taken = { error: NAME_TAKEN };
    const token = randomId(32);
    const hash = sha256(token);

    const [oldField, existing] = (await findByName(gid, name)) ?? [];
    if (existing) {
      if (!(await redis.getdel(rejoinKey(gid, existing.name)))) return taken;
      const { uid } = existing;
      // The same place as before, so a reinstall never counts twice.
      await redis.set(tokenKey(hash), { gid, uid, v: 1 });
      await redis.hset(members, { [oldField]: { uid, name: existing.name, token: hash } });
      if (existing.token) await redis.del(tokenKey(existing.token));
      if (await wasRemoved({ gid, uid, hash })) return taken;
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

  // The stored usage of these computers of a member.
  const slotsOf = (gid, uid, devs, known = {}) =>
    Promise.all(devs.map(async (dev) => known[dev] ?? (await redis.hgetall(usageKey(gid, uid, dev))) ?? {}));

  // Works out the member's line on the board from everything stored for them.
  const makeSummary = async (gid, uid, today, known) => {
    const devs = ['', ...(await devicesOf(gid, uid)).map(({ dev }) => dev)];
    return summarize(await slotsOf(gid, uid, devs, known), today);
  };

  // Ends the access of these places. What they uploaded stays.
  const signOut = async (gid, uid, { member, devices }) => {
    const [field, current] = (member && (await findMember(gid, uid))) || [];
    const tokens = devices.map(({ token }) => token);
    if (devices.length) {
      await redis.hset(devicesKey(gid), Object.fromEntries(devices.map((d) => [d.field, { token: null, was: d.token }])));
    }
    if (current?.token) {
      tokens.push(current.token);
      await redis.hset(membersKey(gid), { [field]: { ...current, token: null, was: current.token } });
    }
    if (tokens.length) await redis.del(...tokens.map(tokenKey));
    return tokens.length;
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
      const [, member] = (await findByName(gid, name)) ?? [];
      if (!member) return null;
      // First, so that requests under way see it, see wasRemoved().
      await redis.set(goneKey(member.uid), {}, { ex: GONE_SECONDS });
      await erase({ gid, uid: member.uid });
      await redis.del(rejoinKey(gid, member.name));
      return member.name;
    },

    async rejoin(gid, name) {
      const [, member] = (await findByName(gid, name)) ?? [];
      if (!member) return null;
      await redis.set(rejoinKey(gid, member.name), { uid: member.uid }, { ex: REJOIN_SECONDS });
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

    // `old`: the token this computer had before it was signed out, if any.
    async joinDevice({ code, old }) {
      const unknown = { error: 'unknown or used link' };
      const target = await redis.getdel(codeKey(sha256(code)));
      if (!target) return unknown;
      const { gid, uid, by } = target;
      // Signing a computer out ends the links it made.
      if (!(await redis.get(tokenKey(by)))) return unknown;
      const group = await redis.get(groupKey(gid));
      const [field, member] = (await findMember(gid, uid)) ?? [];
      if (!group || !member) return unknown;
      const devices = await devicesOf(gid, uid);
      const full = { error: 'too many computers' };
      // A computer that comes back gets its own place, or its last day would
      // count twice.
      const was = old && sha256(old);
      const back = was && [{ ...member, dev: '' }, ...devices].find((d) => d.token === null && d.was === was);
      if (activeCount(member, devices) >= MAX_COMPUTERS || (!back && devices.length + 1 >= MAX_SLOTS)) return full;
      const token = randomId(32);
      const hash = sha256(token);
      const dev = back ? back.dev : randomId(4);
      const place = (value) =>
        dev
          ? redis.hset(devicesKey(gid), { [`${uid}:${dev}`]: value })
          : redis.hset(membersKey(gid), { [field]: { uid, name: member.name, ...value } });
      await redis.set(tokenKey(hash), { gid, uid, ...(dev && { dev }), v: 1 });
      await place({ token: hash });
      if (await wasRemoved({ gid, uid, dev, hash })) return unknown;
      // Two computers at once can both pass the first check.
      const [, memberNow] = (await findMember(gid, uid)) ?? [];
      const devicesNow = await devicesOf(gid, uid);
      if (!memberNow || activeCount(memberNow, devicesNow) > MAX_COMPUTERS) {
        if (back) await place({ token: null, was });
        else await redis.hdel(devicesKey(gid), `${uid}:${dev}`);
        await redis.del(tokenKey(hash));
        return full;
      }
      return { gid, token, group, name: member.name };
    },

    // Only the calling computer keeps its access. What the others uploaded stays.
    async signOutOthers({ gid, uid, dev }) {
      if (!(await findMember(gid, uid))) return 0;
      const devices = (await devicesOf(gid, uid)).filter((d) => d.token && d.dev !== dev);
      const count = await signOut(gid, uid, { member: !!dev, devices });
      return (await wasRemoved({ gid, uid, dev })) ? 0 : count;
    },

    // The computers that can sync, the calling one first, then the newest sync.
    // Their names are not known here: nobody uploads them.
    async devices({ gid, uid, dev = '' }) {
      const [, member] = (await findMember(gid, uid)) ?? [];
      if (!member) return [];
      const places = [
        ...(member.token === null ? [] : [{ dev: '' }]),
        ...(await devicesOf(gid, uid)).filter(({ token }) => token),
      ];
      const list = await Promise.all(
        places.map(async (place) => ({
          id: place.dev || FIRST,
          current: place.dev === dev,
          syncedAt: (await redis.hget(usageKey(gid, uid, place.dev), 'synced'))?.at ?? null,
        })),
      );
      return list.sort((a, b) => b.current - a.current || ((a.syncedAt ?? '') < (b.syncedAt ?? '') ? 1 : -1));
    },

    // One other computer. False if it is this one, or not there any more.
    async signOutOne({ gid, uid, dev = '' }, id) {
      if (id === (dev || FIRST)) return false;
      const devices = (await devicesOf(gid, uid)).filter((d) => d.token && d.dev === id);
      const count = await signOut(gid, uid, { member: id === FIRST, devices });
      return !(await wasRemoved({ gid, uid, dev })) && count > 0;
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
        if (await wasRemoved({ ...who, hash })) return null;
      }
      return who && { ...who, hash };
    },

    group: (gid) => redis.get(groupKey(gid)),

    // Replaces each uploaded day+tool as a whole, so repeat syncs never add up.
    // Days missing from the upload are kept, and days older than `replaceFrom`
    // never shrink: local logs get cleaned up. False if the member is gone.
    async saveUsage({ gid, uid, dev, hash }, rows, { replaceFrom, today }) {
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
      // Most syncs change one day of hundreds, and traffic is limited too.
      const changed = Object.entries(fields).filter(([f, list]) => JSON.stringify(list) !== JSON.stringify(stored[f]));
      await redis.hset(key, { ...Object.fromEntries(changed), synced });
      const summary = await makeSummary(gid, uid, today, { [dev ?? '']: { ...days, synced } });
      await redis.hset(summaryKey(gid), { [uid]: summary });
      return !(await wasRemoved({ gid, uid, dev, hash }));
    },

    // Members' names come from the live list, so someone who was removed or
    // renamed does not stay in the kept result.
    async stats(gid, today) {
      const [group, members, kept] = await Promise.all([
        redis.get(groupKey(gid)),
        redis.hgetall(membersKey(gid)),
        redis.get(statsKey(gid)),
      ]);
      if (!group) return null;
      const list = Object.values(members ?? {});
      const day = today(group.timezone);
      let stats = kept?.today === day ? kept.members : null;
      if (!stats) {
        const devices = Object.keys((await redis.hgetall(devicesKey(gid))) ?? {});
        const one = async ({ uid }) => {
          const devs = ['', ...devices.filter((f) => f.startsWith(`${uid}:`)).map((f) => f.slice(uid.length + 1))];
          return [uid, memberStats(await slotsOf(gid, uid, devs), day)];
        };
        stats = Object.fromEntries(await Promise.all(list.map(one)));
        await redis.set(statsKey(gid), { today: day, members: stats }, { ex: STATS_SECONDS });
      }
      return {
        today: day,
        members: list.filter(({ uid }) => stats[uid]).map(({ uid, name }) => ({ name, ...stats[uid] })),
      };
    },

    // Three commands, whatever the size of the group.
    async board(gid, today) {
      const [group, members, summaries] = await Promise.all([
        redis.get(groupKey(gid)),
        redis.hgetall(membersKey(gid)),
        redis.hgetall(summaryKey(gid)),
      ]);
      if (!group) return null;
      // Missing for usage stored before 0.3.0. A sync may write it at this moment,
      // and knows better.
      const first = async (uid) => {
        const summary = await makeSummary(gid, uid, today(group.timezone));
        await redis.hsetnx(summaryKey(gid), uid, summary);
        return summary;
      };
      return {
        group,
        members: await Promise.all(
          Object.values(members ?? {}).map(async ({ uid, name }) => ({ name, summary: summaries?.[uid] ?? (await first(uid)) })),
        ),
      };
    },
  };
}
