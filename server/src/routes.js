import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { boardPage } from './board-page.js';
import { buildBoard, METRICS, RANGES } from './board.js';
import { addDays, todayIn } from './dates.js';
import { createLimiter } from './limit.js';
import { devicePage, homePage, joinPage, notFoundPage, privacyPage } from './pages.js';
import { firstDay } from './stats.js';
import { createStore, sha256 } from './store.js';
import { Invalid, parseCreate, parseDeviceId, parseDeviceJoin, parseJoin, parseMember, parseRename, parseUpload } from './validate.js';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
// History is kept for the all-time total, back to this date.
const OLDEST_DATE = '2020-01-01';
// Today and yesterday are replaced. Older days can only grow: deleted logs or a
// new computer would otherwise shrink them.
const REPLACE_DAYS = 2;

// Requests a minute from one address. Friends can share one, so the general
// limit is loose. Guessing codes or the create key gets few tries.
const LIMITS = { any: 120, secret: 20 };

const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const ID = /^[0-9a-f]{32}$/;

export function createRoutes({ redis, createKey, now = () => new Date() }) {
  const app = new Hono();
  const store = createStore(redis);
  const allowed = createLimiter();

  const show = (c, body, status = 200) => {
    c.header('Content-Security-Policy', CSP);
    return c.html(body, status);
  };
  // Errors: JSON for the clients, a page for people.
  const sorry = (c, message, status) =>
    c.req.path.startsWith('/api/') ? c.json({ error: message }, status) : show(c, notFoundPage(message), status);

  // The host sets this header. Without it (local runs) there is no limit.
  const limit = (group) => async (c, next) => {
    const address = (c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for'))?.split(',')[0].trim();
    if (address && !allowed(address, group, LIMITS[group])) {
      c.header('Retry-After', '60');
      return sorry(c, 'too many requests, try again in a minute', 429);
    }
    await next();
  };

  app.use(async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Robots-Tag', 'noindex');
  });
  app.use(limit('any'));
  app.use(bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => sorry(c, 'body too large', 413) }));

  app.onError((err, c) => {
    if (err instanceof Invalid) return c.json({ error: err.message }, 400);
    // Upstash's errors end with the whole command, usage and names included.
    console.error(err.message.split(', command was:')[0]);
    // Upstash's words when the plan's monthly commands or traffic run out.
    if (/max (requests|daily|monthly|bandwidth)[^.]*(limit|exceeded)/i.test(err.message)) {
      return sorry(c, "the server's free database quota is used up, try again later", 503);
    }
    return sorry(c, 'server error', 500);
  });
  app.notFound((c) => sorry(c, 'page not found', 404));

  const json = (c) =>
    c.req.json().catch(() => {
      throw new Invalid('body must be JSON');
    });

  app.get('/', (c) => show(c, homePage()));
  // Where links land. The code is after `#`, which is never sent here.
  app.get('/join', (c) => show(c, joinPage()));
  app.get('/device', (c) => show(c, devicePage()));
  app.get('/privacy', (c) => show(c, privacyPage()));

  // The create key makes groups and manages their members. Without a configured
  // CREATE_KEY nobody can.
  app.use('/api/groups/*', limit('secret'), async (c, next) => {
    const given = c.req.header('x-create-key') ?? '';
    if (!createKey || !timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(createKey)))) {
      return c.json({ error: 'wrong or missing create key' }, 403);
    }
    await next();
  });

  app.post('/api/groups', async (c) => {
    const input = parseCreate(await json(c));
    const { gid, code, token } = await store.createGroup(input);
    const { groupName, memberName: name, timezone } = input;
    return c.json({ groupId: gid, code, token, groupName, timezone, name }, 201);
  });

  app.use('/api/groups/:gid/*', async (c, next) => {
    const gid = c.req.param('gid');
    if (!ID.test(gid) || !(await store.group(gid))) return c.json({ error: 'no such group' }, 404);
    await next();
  });

  // remove: delete a member and their usage. rejoin: let the holder of the
  // invite take over that name, with its history, once.
  for (const action of ['remove', 'rejoin']) {
    app.post(`/api/groups/:gid/${action}`, async (c) => {
      const name = await store[action](c.req.param('gid'), parseMember(await json(c)));
      return name ? c.json({ name }) : c.json({ error: 'no member with that name' }, 404);
    });
  }

  // A new invite code. The old one stops working, members stay.
  app.post('/api/groups/:gid/invite', async (c) => c.json({ code: await store.newInvite(c.req.param('gid')) }, 201));

  app.post('/api/groups/:gid/rename', async (c) =>
    c.json({ groupName: await store.rename(c.req.param('gid'), parseRename(await json(c))) }),
  );

  app.post('/api/join', limit('secret'), async (c) => {
    const { gid, token, name, group, error } = await store.join(parseJoin(await json(c)));
    if (error) return c.json({ error }, error === 'unknown invite code' ? 404 : 409);
    // The name as it is stored, so a client can find itself on the board.
    return c.json({ groupId: gid, token, groupName: group.name, timezone: group.timezone, name }, 201);
  });

  const signedIn = async (c, next) => {
    const token = c.req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    const who = token && (await store.auth(token));
    if (!who) return c.json({ error: 'not authorized' }, 401);
    c.set('who', who);
    await next();
  };

  app.put('/api/usage', signedIn, async (c) => {
    const who = c.get('who');
    const group = await store.group(who.gid);
    if (!group) return c.json({ error: 'not authorized' }, 401);
    const today = todayIn(group.timezone, now());
    const { rows, skipped } = parseUpload(await json(c), { oldest: OLDEST_DATE, newest: addDays(today, 1) });
    const saved = await store.saveUsage(who, rows, { replaceFrom: addDays(today, 1 - REPLACE_DAYS), today });
    if (!saved) return c.json({ error: 'not authorized' }, 401);
    return c.json({ stored: rows.length, skipped });
  });

  // One member, several computers.
  app.post('/api/devices', limit('secret'), signedIn, async (c) =>
    c.json({ code: await store.deviceCode(c.get('who')) }, 201),
  );
  app.post('/api/devices/reset', limit('secret'), signedIn, async (c) =>
    c.json({ signedOut: await store.signOutOthers(c.get('who')) }),
  );
  app.get('/api/devices', signedIn, async (c) => c.json({ devices: await store.devices(c.get('who')) }));
  app.post('/api/devices/sign-out', limit('secret'), signedIn, async (c) =>
    (await store.signOutOne(c.get('who'), parseDeviceId(await json(c))))
      ? c.json({ signedOut: 1 })
      : c.json({ error: 'that computer is not signed in' }, 404),
  );
  app.post('/api/devices/join', limit('secret'), async (c) => {
    const { gid, token, group, name, error } = await store.joinDevice(parseDeviceJoin(await json(c)));
    if (error) return c.json({ error }, error === 'too many computers' ? 409 : 404);
    return c.json({ groupId: gid, token, groupName: group.name, timezone: group.timezone, name }, 201);
  });

  const load = async (gid) => {
    const found = ID.test(gid) && (await store.board(gid, (zone) => todayIn(zone, now())));
    return found ? buildBoard(found.group, found.members, now()) : null;
  };

  app.get('/api/board/:gid', async (c) => {
    const board = await load(c.req.param('gid'));
    return board ? c.json(board) : c.json({ error: 'no such group' }, 404);
  });

  app.get('/api/stats/:gid', limit('secret'), async (c) => {
    const gid = c.req.param('gid');
    const stats = ID.test(gid) && (await store.stats(gid, (zone) => todayIn(zone, now())));
    return stats ? c.json({ ...stats, from: firstDay(stats.today) }) : c.json({ error: 'no such group' }, 404);
  });

  app.get('/board/:gid', async (c) => {
    const board = await load(c.req.param('gid'));
    if (!board) return sorry(c, 'no such group', 404);
    const by = METRICS.find((metric) => metric === c.req.query('by'));
    const period = RANGES.find(({ key }) => key === c.req.query('period'))?.key;
    return show(c, boardPage(board, { by, period, now: now().getTime() }));
  });

  return app;
}
