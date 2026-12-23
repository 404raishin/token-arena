// Vercel entry point. Vercel detects Hono from this file's import.
import { Redis } from '@upstash/redis';
import { Hono } from 'hono';
import { createRoutes } from './routes.js';

// The Vercel Marketplace integration uses either naming.
const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
if (!url || !token) throw new Error('Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN');

const app = new Hono();
app.route('/', createRoutes({ redis: new Redis({ url, token }), createKey: process.env.CREATE_KEY }));

export default app;
