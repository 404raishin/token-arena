// Local server for testing. Vercel does not use this file.
import { serve } from '@hono/node-server';
import app from './src/index.js';

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: Number(process.env.PORT ?? 8787) }, ({ port }) =>
  console.log(`listening on http://127.0.0.1:${port}`),
);
