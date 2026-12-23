// A small request limit per address. It lives in this instance's memory: a
// counter in Redis would spend the very quota it protects. It slows one
// address down; a firewall rule on the host is the real stop (see README.md).
const WINDOW_MS = 60_000;
const MAX_ADDRESSES = 10_000;

export function createLimiter(now = Date.now) {
  let windowStart = 0;
  let counts = new Map();
  return (address, group, max) => {
    if (now() - windowStart >= WINDOW_MS || counts.size > MAX_ADDRESSES) {
      windowStart = now();
      counts = new Map();
    }
    const key = `${group} ${address}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= max;
  };
}
