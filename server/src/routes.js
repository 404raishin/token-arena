import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { boardPage, buildBoard } from './board.js';
import { addDays, todayIn } from './dates.js';
import { createStore, sha256 } from './store.js';
import { Invalid, parseCreate, parseJoin, parseUpload } from './validate.js';

export const MAX_BODY_BYTES = 256 * 1024;
// The board shows 30 days. One extra day of slack covers midnight and clock drift.
const KEEP_DAYS = 31;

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

  app.get('/', (c) => c.text('token-arena server'));

  app.post('/api/groups', async (c) => {
    // No CREATE_KEY configured means nobody can create.
    const given = c.req.header('x-create-key') ?? '';
    if (!createKey || !timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(createKey)))) {
      return c.json({ error: 'wrong or missing create key' }, 403);
    }
    const input = parseCreate(await json(c));
    const { gid, code, token } = await store.createGroup(input);
    return c.json({ groupId: gid, code, token, groupName: input.groupName, timezone: input.timezone }, 201);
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
    const oldest = addDays(today, -KEEP_DAYS);
    const rows = parseUpload(await json(c), { oldest, newest: addDays(today, 1) });
    await store.saveUsage(who, rows, oldest);
    return c.json({ stored: rows.length });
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
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(boardPage(board));
  });

  return app;
}
