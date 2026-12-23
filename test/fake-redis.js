// The few Redis commands the server uses, in memory. Values are copied in and
// out as JSON, like the real client does. `calls` counts commands. `now` is the
// clock that keys set with `ex` expire by. `before(command, args)`, if set, runs
// before each command.
export function createFakeRedis(now = () => Date.now()) {
  const data = new Map();
  const expires = new Map();
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const remove = (key) => {
    expires.delete(key);
    return data.delete(key);
  };
  // Every command reads through this, so an expired key is gone for all of them.
  const read = (key) => {
    if (expires.get(key) <= now()) remove(key);
    return data.get(key);
  };
  const hash = (key) => read(key) ?? data.set(key, new Map()).get(key);
  const redis = {
    data,
    calls: 0,
    async get(key) {
      const value = read(key);
      return value === undefined ? null : copy(value);
    },
    async set(key, value, options = {}) {
      const { ex, ...other } = options;
      if (Object.keys(other).length) throw new Error(`the fake has no set option ${Object.keys(other)}`);
      remove(key);
      data.set(key, copy(value));
      if (ex !== undefined) expires.set(key, now() + ex * 1000);
      return 'OK';
    },
    async getdel(key) {
      const value = read(key);
      remove(key);
      return value === undefined ? null : copy(value);
    },
    async del(...keys) {
      return keys.filter((key) => read(key) !== undefined && remove(key)).length;
    },
    async hget(key, field) {
      const value = read(key)?.get(field);
      return value === undefined ? null : copy(value);
    },
    async hgetall(key) {
      const value = read(key);
      return value?.size ? copy(Object.fromEntries(value)) : null;
    },
    async hset(key, fields) {
      for (const [field, value] of Object.entries(fields)) hash(key).set(field, copy(value));
    },
    async hsetnx(key, field, value) {
      if (hash(key).has(field)) return 0;
      hash(key).set(field, copy(value));
      return 1;
    },
    async hdel(key, ...fields) {
      return fields.filter((field) => read(key)?.delete(field)).length;
    },
    async hlen(key) {
      return read(key)?.size ?? 0;
    },
  };
  return new Proxy(redis, {
    get(target, name) {
      if (typeof target[name] !== 'function') return target[name];
      return async (...args) => {
        target.calls += 1;
        await target.before?.(name, args);
        return target[name](...args);
      };
    },
  });
}
