// Redis layout. Every value is a JSON object or array, so the client's
// auto-deserialization never turns a string into a number or boolean.
//
//   ta:group:{gid}          {name, timezone}
//   ta:invite:{sha256}      {gid}
//   ta:token:{sha256}       {gid, uid}
//   ta:members:{gid}        hash  n:{lowercased name} -> {uid, name}
//   ta:usage:{gid}:{uid}    hash  {date}:{tool} -> [rows], synced -> {at}
import { createHash, randomBytes } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const randomId = (bytes) => randomBytes(bytes).toString('hex');

export const MAX_MEMBERS = 50;

export function createStore(redis) {
  const addMember = async (gid, name) => {
    const uid = randomId(8);
    const members = `ta:members:${gid}`;
    if ((await redis.hlen(members)) >= MAX_MEMBERS) return { error: 'group is full' };
    const added = await redis.hsetnx(members, `n:${name.toLowerCase()}`, { uid, name });
    if (!added) return { error: 'name already taken in this group' };
    const token = randomId(32);
    await redis.set(`ta:token:${sha256(token)}`, { gid, uid });
    return { token };
  };

  return {
    async createGroup({ groupName, memberName, timezone }) {
      const gid = randomId(16);
      const code = randomId(16);
      await redis.set(`ta:group:${gid}`, { name: groupName, timezone });
      const { token } = await addMember(gid, memberName);
      await redis.set(`ta:invite:${sha256(code)}`, { gid });
      return { gid, code, token };
    },

    async join({ code, name }) {
      const invite = await redis.get(`ta:invite:${sha256(code)}`);
      if (!invite) return { error: 'unknown invite code' };
      const group = await redis.get(`ta:group:${invite.gid}`);
      const { token, error } = await addMember(invite.gid, name);
      return error ? { error } : { gid: invite.gid, token, group };
    },

    auth: (token) => redis.get(`ta:token:${sha256(token)}`),
    group: (gid) => redis.get(`ta:group:${gid}`),

    // Replaces each uploaded day+tool as a whole, so repeat syncs never add up.
    // Days missing from the upload are kept, and so are stored days older than
    // `replaceFrom`: local logs get cleaned up.
    async saveUsage({ gid, uid }, rows, replaceFrom) {
      const key = `ta:usage:${gid}:${uid}`;
      const fields = {};
      for (const { date, tool, ...rest } of rows) {
        (fields[`${date}:${tool}`] ??= []).push(rest);
      }
      const stored = new Set(await redis.hkeys(key));
      for (const field of Object.keys(fields)) {
        if (field.slice(0, 10) < replaceFrom && stored.has(field)) delete fields[field];
      }
      await redis.hset(key, { ...fields, synced: { at: new Date().toISOString() } });
    },

    async members(gid) {
      const members = Object.values((await redis.hgetall(`ta:members:${gid}`)) ?? {});
      return Promise.all(
        members.map(async ({ uid, name }) => {
          const { synced, ...days } = (await redis.hgetall(`ta:usage:${gid}:${uid}`)) ?? {};
          return { name, syncedAt: synced?.at ?? null, days };
        }),
      );
    },
  };
}
