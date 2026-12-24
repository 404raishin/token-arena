// Takes the pictures in README.md: the real app window and web board, filled
// with an invented group. Run: node docs/screenshots.mjs [path to Edge or Chrome]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardPage } from '../server/src/board-page.js';
import { buildBoard } from '../server/src/board.js';
import { addDays } from '../server/src/dates.js';
import { APP_VERSION } from '../server/src/release.js';
import { firstDay } from '../server/src/stats.js';

const BROWSER = process.argv[2] ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const now = new Date();
const today = now.toISOString().slice(0, 10);

// Always the same "random" numbers, so a new run changes only what the design changed.
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// Millions of tokens on a usual day, and dollars per million.
const PEOPLE = [
  ['Maya', 4, 30, { claude: [62, 0.62], codex: [18, 0.4] }],
  ['Leo', 9, 12, { opencode: [41, 0.05], claude: [22, 0.6] }],
  ['Sam', 2, 21, { codex: [38, 0.41], antigravity: [9, 0.3] }],
  ['Noor', 34, 5, { claude: [19, 0.63], gemini: [7, 0.2] }],
];

function person([name, minutes, streak, tools]) {
  const days = {};
  for (let ago = 0; ago < 30; ago += 1) {
    if (ago >= streak && (ago === streak || random() < 0.3)) continue;
    const day = (days[addDays(today, -ago)] = {});
    for (const [tool, [millions, price]] of Object.entries(tools)) {
      const tokens = Math.round(millions * 1e6 * (0.35 + 1.2 * random()) * (ago ? 1 : 0.6));
      day[tool] = [tokens, Math.round(tokens * (0.05 + 0.04 * random())), (tokens / 1e6) * price];
    }
  }
  const older = Object.fromEntries(
    Object.entries(tools).map(([tool, [millions, price]]) => [tool, [millions * 41e6, millions * 3e6, millions * 41 * price]]),
  );
  const at = new Date(now - minutes * 60_000).toISOString();
  return { name, summary: { at, days, older, run: { end: today, days: streak } } };
}

const board = buildBoard({ name: 'Weekend builders', timezone: 'UTC' }, PEOPLE.map(person), now);
const state = {
  joined: true, name: 'Leo', groupName: board.groupName, server: 'your-server.vercel.app', version: APP_VERSION,
  canInvite: true, autostart: true, mini: false, notify: false, syncing: false, signedOut: false, lastError: null, lastSync: now - 9 * 60_000,
};

const MODELS = {
  claude: ['claude-opus-4-6', 'claude-sonnet-4-5'],
  codex: ['gpt-5.3-codex'],
  opencode: ['deepseek-v3', 'qwen3-coder'],
  antigravity: ['gemini-2.5-pro'],
  gemini: ['gemini-2.5-pro'],
};

function statsFor(people) {
  const from = firstDay(today);
  const yearDays = Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000) + 1;
  return {
    today,
    from,
    members: people.map(([name, , streak, tools]) => {
      const list = [];
      for (const [tool, [millions, price]] of Object.entries(tools)) {
        const names = MODELS[tool] ?? [tool];
        names.forEach((model, i) => {
          const share = names.length === 1 ? 1 : i === 0 ? 0.65 : 0.35;
          const tokens = Math.round(millions * 45e6 * share * (0.8 + 0.4 * random()));
          list.push([tool, model, tokens, Math.round(tokens * 0.07), Math.round((tokens / 1e6) * price * 100) / 100, 0]);
        });
      }
      const year = Array.from({ length: yearDays }, () => (random() < 0.72 ? Math.round(random() * 90e6) : 0));
      const best = Math.max(...year);
      return {
        name,
        models: { today: list, yesterday: list, thisWeek: list, week: list, thisMonth: list, month: list, total: list },
        year,
        best: { date: addDays(from, year.indexOf(best)), tokens: best },
        streak: { days: streak, end: today },
        active: year.filter((n) => n > 0).length,
      };
    }),
  };
}

const stats = statsFor(PEOPLE);
const devices = [
  { id: 'd1', current: true, syncedAt: new Date(now - 9 * 60_000).toISOString() },
  { id: 'd2', current: false, syncedAt: new Date(now - 4 * 3600_000).toISOString() },
];
const local_tools = [
  { id: 'opencode', last: today, tokens: 1_680_000_000 },
  { id: 'claude', last: today, tokens: 902_000_000 },
];

// Stands in for the Rust side of the app.
const backend = `
  const answers = ${JSON.stringify({ state, board, stats, devices, local_tools })};
  const listeners = {};
  window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        if (name === 'board') {
          (listeners.board || []).forEach((fn) => fn({ payload: answers.board }));
          return answers.board;
        }
        if (name === 'sign_out_one') {
          answers.devices = answers.devices.filter((d) => d.id !== args.id);
          return null;
        }
        if (name === 'set_mini') { answers.state.mini = args.enabled; return null; }
        if (name === 'set_notify') { answers.state.notify = args.enabled; return null; }
        return answers[name];
      },
    },
    event: {
      listen: async (name, fn) => {
        listeners[name] = listeners[name] || [];
        listeners[name].push(fn);
      },
    },
    window: { getCurrentWindow: () => ({ isVisible: async () => true, isMinimized: async () => false }) },
  };`;

const ui = (file) => readFileSync(new URL(`../desktop/ui/${file}`, import.meta.url), 'utf8');
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const site = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname.slice(1);
  try {
    const body = path === 'web'
      ? String(boardPage(board, { period: 'month', now: now.getTime() }))
      : path === 'index.html' || path === 'mini.html'
        ? ui(path).replace('<head>', `<head><script>${backend}</script>`)
        : ui(path);
    response.writeHead(200, { 'content-type': `${TYPES[path.split('.')[1]] ?? 'text/html'}; charset=utf-8` }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${site.address().port}`;

const profile = mkdtempSync(join(tmpdir(), 'token-arena-shots-'));
const browser = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', `--user-data-dir=${profile}`, 'about:blank']);
const exited = new Promise((done) => browser.once('exit', done));
try {
  const address = await new Promise((done, fail) => {
    let text = '';
    browser.once('error', fail);
    browser.stderr.on('data', (chunk) => {
      text += chunk;
      const found = text.match(/ws:\/\/\S+/);
      if (found) done(found[0]);
    });
    setTimeout(() => fail(new Error('the browser did not start')), 20_000).unref();
  });
  const socket = new WebSocket(address);
  await new Promise((done) => socket.addEventListener('open', done, { once: true }));
  const waiting = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
  });
  const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
    waiting.set((id += 1), (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

  // `press`: what to click before the picture is taken.
  async function shoot(file, path, width, height, press = [], fullPage = false) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const run = (method, params) => send(method, params, sessionId);
    const size = (h) => run('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 2, mobile: false });
    await size(height);
    await run('Page.navigate', { url: `${base}/${path}` });
    await new Promise((done) => setTimeout(done, 1200));
    const { result } = await run('Runtime.evaluate', {
      expression: `for (const s of ${JSON.stringify(press)}) document.querySelector(s).click(); document.activeElement?.blur(); document.documentElement.scrollHeight`,
    });
    if (typeof result.value !== 'number') throw new Error(`${file}: ${result.description}`);
    if (fullPage) await size(result.value);
    await new Promise((done) => setTimeout(done, 500));
    const { data } = await run('Page.captureScreenshot', { format: 'png' });
    writeFileSync(new URL(`images/${file}`, import.meta.url), Buffer.from(data, 'base64'));
    await send('Target.closeTarget', { targetId });
    console.log(file);
  }

  await shoot('app-today.png', 'index.html', 373, 640);
  await shoot('app-30-days.png', 'index.html', 373, 640, ['[data-period=month]']);
  await shoot('app-stats.png', 'index.html', 373, 640, ['[data-period=total]', '#stats-button']);
  await shoot('app-settings.png', 'index.html', 373, 640, ['#gear']);
  await shoot('web-board.png', 'web', 760, 700, [], true);
  await send('Browser.close');
} finally {
  browser.kill();
  await exited;
  site.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
