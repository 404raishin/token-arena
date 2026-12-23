// Redis layout. Every value is a JSON object or array, so the client's
// auto-deserialization never turns a string into a number or boolean.
//
//   ta:group:{gid}          {name, timezone, invite: sha256 of the valid code}
//   ta:invite:{sha256}      {gid}
//   ta:token:{sha256}       {gid, uid}
//   ta:members:{gid}        hash  n:{lowercased name} -> {uid, name, token: sha256}
//   ta:rejoin:{gid}:{lowercased name}   {uid}, expires
//   ta:usage:{gid}:{uid}    hash  {date}:{tool} -> [rows], synced -> {at}
//
// Groups and members made before 0.2.2 have no `invite` or `token`.
import { createHash, randomBytes } from 'node:crypto';
import { rowTokens } from './validate.js';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomId = (bytes) => randomBytes(bytes).toString('hex');

export const MAX_MEMBERS = 50;
const REJOIN_SECONDS = 7 * 24 * 60 * 60;

const membersKey = (gid) => `ta:members:${gid}`;
const usageKey = (gid, uid) => `ta:usage:${gid}:${uid}`;
const tokenKey = (hash) => `ta:token:${hash}`;
const inviteKey = (hash) => `ta:invite:${hash}`;
const rejoinKey = (gid, name) => `ta:rejoin:${gid}:${name.toLowerCase()}`;
const memberField = (name) => `n:${name.toLowerCase()}`;
const sumTokens = (rows) => rows.reduce((sum, r) => sum + rowTokens(r), 0);

export function createStore(redis) {
  const addMember = async (gid, name) => {
    const members = membersKey(gid);
    const field = memberField(name);
    const taken = { error: 'name already taken in this group' };
    const token = randomId(32);
    const hash = sha256(token);

    const existing = await redis.hget(members, field);
    if (existing) {
      if (!(await redis.getdel(rejoinKey(gid, name)))) return taken;
      await redis.set(tokenKey(hash), { gid, uid: existing.uid });
      await redis.hset(members, { [field]: { ...existing, token: hash } });
      if (existing.token) await redis.del(tokenKey(existing.token));
      return { token };
    }

    if ((await redis.hlen(members)) >= MAX_MEMBERS) return { error: 'group is full' };
    const uid = randomId(8);
    // The token goes first, so a failure in between never blocks the name.
    await redis.set(tokenKey(hash), { gid, uid });
    if (!(await redis.hsetnx(members, field, { uid, name, token: hash }))) {
      // The client retries lost replies, so the name may be taken by this very call.
      if ((await redis.hget(members, field))?.token !== hash) {
        await redis.del(tokenKey(hash));
        return taken;
      }
    }
    return { token };
  };

  return {
    async createGroup({ groupName, memberName, timezone }) {
      const gid = randomId(16);
      const code = randomId(16);
      await redis.set(`ta:group:${gid}`, { name: groupName, timezone, invite: sha256(code) });
      const { token } = await addMember(gid, memberName);
      await redis.set(inviteKey(sha256(code)), { gid });
      return { gid, code, token };
    },

    async join({ code, name }) {
      const hash = sha256(code);
      const invite = await redis.get(inviteKey(hash));
      const group = invite && (await redis.get(`ta:group:${invite.gid}`));
      if (!group || (group.invite && group.invite !== hash)) return { error: 'unknown invite code' };
      const { token, error } = await addMember(invite.gid, name);
      return error ? { error } : { gid: invite.gid, token, group };
    },

    async remove(gid, name) {
      const member = await redis.hget(membersKey(gid), memberField(name));
      if (!member) return null;
      await redis.hdel(membersKey(gid), memberField(name));
      const keys = [usageKey(gid, member.uid), rejoinKey(gid, name)];
      if (member.token) keys.push(tokenKey(member.token));
      await redis.del(...keys);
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
      const group = await redis.get(`ta:group:${gid}`);
      await redis.set(inviteKey(hash), { gid });
      await redis.set(`ta:group:${gid}`, { ...group, invite: hash });
      if (group.invite) await redis.del(inviteKey(group.invite));
      return code;
    },

    auth: (token) => redis.get(tokenKey(sha256(token))),
    group: (gid) => redis.get(`ta:group:${gid}`),

    // Replaces each uploaded day+tool as a whole, so repeat syncs never add up.
    // Days missing from the upload are kept, and days older than `replaceFrom`
    // never shrink: local logs get cleaned up.
    async saveUsage({ gid, uid }, rows, replaceFrom) {
      const key = usageKey(gid, uid);
      const fields = {};
      for (const { date, tool, ...rest } of rows) {
        (fields[`${date}:${tool}`] ??= []).push(rest);
      }
      const names = Object.keys(fields);
      const stored = (names.length && (await redis.hmget(key, ...names))) || {};
      for (const field of names) {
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
      await redis.hset(key, { ...fields, synced: { at: new Date().toISOString() } });
    },

    async members(gid) {
      const members = Object.values((await redis.hgetall(membersKey(gid))) ?? {});
      return Promise.all(
        members.map(async ({ uid, name }) => {
          const { synced, ...days } = (await redis.hgetall(usageKey(gid, uid))) ?? {};
          return { name, syncedAt: synced?.at ?? null, days };
        }),
      );
    },
  };
}
