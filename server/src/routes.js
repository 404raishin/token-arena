import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { boardPage, buildBoard } from './board.js';
import { addDays, todayIn } from './dates.js';
import { homePage, joinPage } from './pages.js';
import { createStore, sha256 } from './store.js';
import { Invalid, parseCreate, parseJoin, parseMember, parseUpload } from './validate.js';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
// History is kept for the all-time total, back to this date.
const OLDEST_DATE = '2020-01-01';
// Today and yesterday are replaced. Older days can only grow: deleted logs or a
// new computer would otherwise shrink them.
const REPLACE_DAYS = 2;

const CSP = "default-src 'none'; style-src 'unsafe-inline'";

export function createRoutes({ redis, createKey }) {
  const app = new Hono();
  const store = createStore(redis);

  app.use(async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Robots-Tag', 'noindex');
  });
  app.use(bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'body too large' }, 413) }));

  app.onError((err, c) => {
    if (err instanceof Invalid) return c.json({ error: err.message }, 400);
    console.error(err);
    return c.json({ error: 'server error' }, 500);
  });

  const json = (c) =>
    c.req.json().catch(() => {
      throw new Invalid('body must be JSON');
    });

  app.get('/', (c) => {
    c.header('Content-Security-Policy', CSP);
    return c.html(homePage());
  });

  // Where invite links land. The code is after `#`, which is never sent here.
  app.get('/join', (c) => {
    c.header('Content-Security-Policy', CSP);
    return c.html(joinPage());
  });

  // The create key makes groups and manages their members. Without a configured
  // CREATE_KEY nobody can.
  app.use('/api/groups/*', async (c, next) => {
    const given = c.req.header('x-create-key') ?? '';
    if (!createKey || !timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(createKey)))) {
      return c.json({ error: 'wrong or missing create key' }, 403);
    }
    await next();
  });

  app.post('/api/groups', async (c) => {
    const input = parseCreate(await json(c));
    const { gid, code, token } = await store.createGroup(input);
    return c.json({ groupId: gid, code, token, groupName: input.groupName, timezone: input.timezone }, 201);
  });

  const isGroup = async (gid) => /^[0-9a-f]{32}$/.test(gid) && !!(await store.group(gid));

  // remove: delete a member and their usage. rejoin: let the holder of the
  // invite take over that name, with its history, once.
  for (const action of ['remove', 'rejoin']) {
    app.post(`/api/groups/:gid/${action}`, async (c) => {
      const gid = c.req.param('gid');
      if (!(await isGroup(gid))) return c.json({ error: 'no such group' }, 404);
      const name = await store[action](gid, parseMember(await json(c)));
      return name ? c.json({ name }) : c.json({ error: 'no member with that name' }, 404);
    });
  }

  // A new invite code. The old one stops working, members stay.
  app.post('/api/groups/:gid/invite', async (c) => {
    const gid = c.req.param('gid');
    if (!(await isGroup(gid))) return c.json({ error: 'no such group' }, 404);
    return c.json({ code: await store.newInvite(gid) }, 201);
  });

  app.post('/api/join', async (c) => {
    const { gid, token, group, error } = await store.join(parseJoin(await json(c)));
    if (error) return c.json({ error }, error === 'unknown invite code' ? 404 : 409);
    return c.json({ groupId: gid, token, groupName: group.name, timezone: group.timezone }, 201);
  });

  app.put('/api/usage', async (c) => {
    const token = c.req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    const who = token && (await store.auth(token));
    if (!who) return c.json({ error: 'not authorized' }, 401);
    const { timezone } = await store.group(who.gid);
    const today = todayIn(timezone);
    const { rows, skipped } = parseUpload(await json(c), { oldest: OLDEST_DATE, newest: addDays(today, 1) });
    await store.saveUsage(who, rows, addDays(today, 1 - REPLACE_DAYS));
    return c.json({ stored: rows.length, skipped });
  });

  const load = async (gid) => {
    if (!/^[0-9a-f]{32}$/.test(gid)) return null;
    const group = await store.group(gid);
    return group && buildBoard(group, await store.members(gid));
  };

  app.get('/api/board/:gid', async (c) => {
    const board = await load(c.req.param('gid'));
    return board ? c.json(board) : c.json({ error: 'no such group' }, 404);
  });

  app.get('/board/:gid', async (c) => {
    const board = await load(c.req.param('gid'));
    if (!board) return c.text('No such group', 404);
    c.header('Content-Security-Policy', CSP);
    return c.html(boardPage(board));
  });

  return app;
}
