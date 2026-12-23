// The shared look of the web pages (the same as the desktop app's) and the two
// static ones. No scripts anywhere: the pages are served with a CSP that has
// only inline styles.
import { html, raw } from 'hono/html';
import { DOWNLOAD_URL } from './release.js';

const CSS = `
/* Same token names and values as desktop/ui/style.css. */
:root { color-scheme: dark; --bg: #070707; --panel: #101010; --line: #222; --divider: #181818; --text: #ececec; --muted: #8d8d8d; --blue: #3f86ee; --violet: #5d5fee; --active: #2a2a2a; --track: #1d1d1d; --strong: #fff; --on-strong: #000; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { min-height: 100vh; background: var(--bg); color: var(--text); font: 13px/1.5 "Cascadia Mono", Consolas, ui-monospace, "Microsoft YaHei UI", monospace; }
main { max-width: 440px; margin: 0 auto; padding: 24px 18px 40px; }
a { color: inherit; }
.brand { display: flex; align-items: center; gap: 10px; min-height: 36px; }
.logo { display: flex; align-items: flex-end; gap: 2px; height: 14px; }
.logo i { width: 3px; border-radius: 1px; background: var(--text); }
.logo i:nth-child(1) { height: 9px; }
.logo i:nth-child(2) { height: 14px; }
.logo i:nth-child(3) { height: 6px; }
.label { color: var(--muted); font-size: 11px; letter-spacing: 0.06em; }
.muted, .note { color: var(--muted); }
.note { font-size: 12px; margin-top: 20px; }
h1 { font: 700 30px/1.2 "Segoe UI", system-ui, sans-serif; margin: 28px 0 8px; overflow-wrap: anywhere; text-wrap: balance; }
p { text-wrap: pretty; }
.button { display: block; margin-top: 22px; padding: 12px; border-radius: 8px; background: var(--text); color: var(--on-strong); font-weight: 700; text-align: center; text-decoration: none; }
.button:hover { background: var(--strong); }
a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.steps { list-style: none; counter-reset: step; margin-top: 18px; display: flex; flex-direction: column; gap: 6px; }
.steps li { counter-increment: step; display: flex; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
.steps li::before { content: counter(step); color: var(--muted); }
`;

export const logo = html`<span class="logo" aria-hidden="true"><i></i><i></i><i></i></span>`;

export const page = (title, body, css = '') => html`<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <meta name="theme-color" content="#070707" />
      <title>${title}</title>
      <style>${raw(CSS + css)}</style>
    </head>
    <body>
      <main>${body}</main>
    </body>
  </html>`;

const brand = html`<div class="brand">${logo}<span class="label">TOKEN ARENA</span></div>`;

export const homePage = () =>
  page(
    'Token Arena',
    html`${brand}
      <h1>Token usage leaderboard for friends</h1>
      <p class="muted">Claude Code, Codex, OpenCode, Antigravity and more. Today, 7 days, 30 days and all time.</p>
      <a class="button" href="${DOWNLOAD_URL}">Download for Windows</a>
      <p class="note">To join a group, open the invite link a friend sent you.</p>`,
  );

export const joinPage = () =>
  page(
    'Join Token Arena',
    html`${brand}
      <h1>You are invited</h1>
      <ol class="steps">
        <li><span>Download Token Arena for Windows and run it.</span></li>
        <li><span>Copy this page's whole address into <b>Invite link</b>.</span></li>
        <li><span>Type your name and press <b>Join</b>.</span></li>
      </ol>
      <a class="button" href="${DOWNLOAD_URL}">Download for Windows</a>
      <p class="note">Only dates, tool names, model names, token counts and estimated cost are uploaded, for all the history on your computer.</p>`,
  );

export const devicePage = () =>
  page(
    'Add a computer - Token Arena',
    html`${brand}
      <h1>Add this computer</h1>
      <p class="muted">Paste this page's whole address into the app.</p>`,
  );

export const privacyPage = () => page('Privacy - Token Arena', html`${brand}<h1>Privacy</h1>`);

export const notFoundPage = (message) =>
  page('Not found - Token Arena', html`${brand}<h1>${message}</h1>`);
