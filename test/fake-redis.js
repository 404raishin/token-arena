// The few Redis commands the server uses, in memory. Values are copied in and
// out as JSON, like the real client does. `calls` counts commands.
export function createFakeRedis() {
  const data = new Map();
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const hash = (key) => data.get(key) ?? data.set(key, new Map()).get(key);
  const redis = {
    data,
    calls: 0,
    async get(key) {
      return data.has(key) ? copy(data.get(key)) : null;
    },
    async set(key, value) {
      data.set(key, copy(value));
      return 'OK';
    },
    async getdel(key) {
      const value = data.has(key) ? copy(data.get(key)) : null;
      data.delete(key);
      return value;
    },
    async del(...keys) {
      return keys.filter((key) => data.delete(key)).length;
    },
    async hget(key, field) {
      const value = data.get(key)?.get(field);
      return value === undefined ? null : copy(value);
    },
    async hgetall(key) {
      const value = data.get(key);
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
      return fields.filter((field) => data.get(key)?.delete(field)).length;
    },
    async hlen(key) {
      return data.get(key)?.size ?? 0;
    },
  };
  return new Proxy(redis, {
    get(target, name) {
      if (typeof target[name] !== 'function') return target[name];
      return (...args) => {
        target.calls += 1;
        return target[name](...args);
      };
    },
  });
}
