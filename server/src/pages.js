// The shared look of the web pages (the same as the desktop app's) and the
// static ones. No scripts anywhere: the pages are served with a CSP that allows
// only inline styles and data: images.
import { html, raw } from 'hono/html';
import { DOWNLOAD_URL, INSTALL, RELEASE_URL } from './release.js';

const CSS = `
/* Same token names and values as desktop/ui/style.css. */
:root { color-scheme: dark; --bg: #070707; --panel: #101010; --line: #222; --divider: #181818; --text: #ececec; --muted: #8d8d8d; --blue: #3f86ee; --violet: #5d5fee; --active: #2a2a2a; --track: #1d1d1d; --strong: #fff; --on-strong: #000; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { min-height: 100vh; background: var(--bg); color: var(--text); font: 13px/1.5 "Cascadia Mono", Consolas, ui-monospace, "Microsoft YaHei UI", monospace; overflow-wrap: anywhere; }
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
h1 { font: 700 30px/1.2 "Segoe UI", system-ui, sans-serif; margin: 28px 0 8px; text-wrap: balance; }
h2.head { font-size: 11px; font-weight: 400; letter-spacing: 0.06em; color: var(--muted); margin: 26px 0 6px; }
p { text-wrap: pretty; }
p + p, ul + p, pre + p { margin-top: 8px; }
.button { display: flex; align-items: center; justify-content: center; min-height: 44px; margin-top: 22px; padding: 12px; border-radius: 8px; background: var(--text); color: var(--on-strong); font-weight: 700; text-align: center; text-decoration: none; }
.button:hover { background: var(--strong); }
a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.link { display: inline-block; }
.steps { list-style: none; counter-reset: step; margin-top: 18px; display: flex; flex-direction: column; gap: 6px; }
.steps li { counter-increment: step; display: flex; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
.steps li::before { content: counter(step); color: var(--muted); }
.box { margin-top: 18px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
pre { font: inherit; white-space: pre-wrap; }
.points { margin-left: 16px; }
.points li { margin-top: 4px; }
footer { display: flex; gap: 18px; margin-top: 28px; padding-top: 12px; border-top: 1px solid var(--divider); font-size: 12px; color: var(--muted); }
@media (pointer: coarse) {
  .link, footer a { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; }
}
@media (forced-colors: active) {
  .logo i { forced-color-adjust: none; background: CanvasText; }
  .button { border: 1px solid ButtonText; }
}
@media print {
  :root { color-scheme: light; --bg: #fff; --panel: #fff; --line: #bbb; --divider: #ddd; --text: #000; --muted: #444; --blue: #1c5fc4; --violet: #3b3dc4; --active: #ddd; --track: #e4e4e4; --strong: #000; --on-strong: #000; }
  * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  body { min-height: 0; }
  .button { border: 1px solid #000; background: #fff; }
}
`;

export const logo = html`<span class="logo" aria-hidden="true"><i></i><i></i><i></i></span>`;

const ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#070707"/><path fill="#ececec" d="M3 6h2v7H3zM7 3h2v10H7zM11 9h2v4h-2z"/></svg>',
)}`;

const brand = html`<div class="brand">${logo}<span class="label">TOKEN ARENA</span></div>`;

// `description` is what a link preview shows, so it never holds figures or names.
export const page = (title, body, css = '', { description = 'Token usage leaderboard for friends.' } = {}) => html`<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <meta name="theme-color" content="#070707" />
      <title>${title}</title>
      <meta name="description" content="${description}" />
      <meta property="og:title" content="${title}" />
      <meta property="og:description" content="${description}" />
      <meta property="og:type" content="website" />
      <link rel="icon" href="${ICON}" />
      <style>${raw(CSS + css)}</style>
    </head>
    <body>
      <main>
        ${brand}${body}
        <footer><a href="/">Home</a><a href="/privacy">Privacy</a></footer>
      </main>
    </body>
  </html>`;

const download = html`<a class="button" href="${DOWNLOAD_URL}">Download for Windows</a>
  <p class="note"><a class="link" href="${RELEASE_URL}">About this release</a></p>`;

const warning = html`<h2 class="head">IF WINDOWS WARNS YOU</h2>
  <p>The installer is not signed, so Windows may say it protected your PC. Press <b>More info</b>, then <b>Run anyway</b>.</p>
  <p class="muted">On some PCs Smart App Control blocks it, and there is no way around that.</p>`;

const linux = (options) => html`<h2 class="head">ON LINUX</h2>
  <p>With Node 20 or newer, run this with this page's whole address in it:</p>
  <pre class="box">${INSTALL} "&lt;this address&gt;"${options}</pre>
  <p class="muted">It installs for your user only, uploads your usage and then syncs every 15 minutes.</p>`;

export const homePage = () =>
  page(
    'Token Arena',
    html`<h1>Token usage leaderboard for friends</h1>
      <p class="muted">Claude Code, Codex, OpenCode, Antigravity and more. Today, 7 days, 30 days and all time.</p>
      ${download}
      <p class="note">To join a group, open the invite link a friend sent you.</p>`,
  );

export const joinPage = () =>
  page(
    'Join Token Arena',
    html`<h1>You are invited</h1>
      <div class="box">
        <p><b>You need a Windows or Linux PC.</b></p>
        <p class="muted">On a phone or a Mac? Open this same link on that PC.</p>
      </div>
      ${download}
      <ol class="steps">
        <li><span>Download Token Arena and run it.</span></li>
        <li><span>Copy this page's whole address into <b>Link</b>.</span></li>
        <li><span>Type your name and press <b>Join</b>.</span></li>
      </ol>
      ${warning}
      ${linux(' --name yourname')}
      <h2 class="head">WHO SEES YOUR FIGURES</h2>
      <p>Everyone who has the group's board link, without signing in. The group's owner can also remove members.</p>
      <h2 class="head">WHAT IS UPLOADED</h2>
      <p>Your name, and dates, tool names, model names, token counts and estimated cost, for all the history on your computer.</p>
      <p class="muted">Never your prompts, replies, code or project names, or the names of your work's files.</p>
      <p><a class="link" href="/privacy">Read the privacy page</a></p>`,
    '',
    { description: 'You are invited to a token usage leaderboard. You need a Windows or Linux PC.' },
  );

export const devicePage = () =>
  page(
    'Add a computer - Token Arena',
    html`<h1>Add this computer</h1>
      <p class="muted">For another PC of yours. Its usage is added to your name.</p>
      <ol class="steps">
        <li><span>Download Token Arena on this computer and run it.</span></li>
        <li><span>Copy this page's whole address into <b>Link</b>.</span></li>
        <li><span>Press <b>Add this computer</b>. You keep the name you already have.</span></li>
      </ol>
      ${download}
      <div class="box">
        <p>The link works once, for one hour. Do not send it to anyone else: whoever uses it uploads under your name and can sign out your computers.</p>
        <p class="muted">Not at that PC? Open this link on the computer you want to add. A member can have up to 5 computers.</p>
      </div>
      <h2 class="head">DOUBLE COUNTING</h2>
      <p>If a tool already syncs its own logs between your computers, the same usage can be counted twice.</p>
      ${warning}
      ${linux('')}`,
    '',
    { description: 'Add another computer to your Token Arena name.' },
  );

export const privacyPage = () =>
  page(
    'Privacy - Token Arena',
    html`<h1>Privacy</h1>
      <h2 class="head">WHAT IS UPLOADED</h2>
      <ul class="points">
        <li>For each day, tool and model: the date, tool name, model name, token counts and estimated cost.</li>
        <li>The name you choose, and a name for each of your computers if you give them one.</li>
        <li>All the history your tools still have on your computer, not only from the day you join.</li>
      </ul>
      <p>The server also notes when you last synced.</p>
      <h2 class="head">WHAT IS NOT</h2>
      <p>Prompts, replies, code, conversations, project names, and the names or folders of your files. One exception: some tools name a local model by its file path, which is cut to the model's file name before upload.</p>
      <h2 class="head">WHO CAN SEE IT</h2>
      <p>Everyone who has the board link, without signing in: the group name and its time zone, member names, figures per tool (the last 30 days day by day), totals, estimated cost, streaks and last sync times. With several computers, also the totals of each, under the name you gave it or as "Computer 2".</p>
      <p>The link stays the same, so someone who once had it can still open it.</p>
      <p>The board does not show model names, but whoever runs the server can read everything stored, model names included.</p>
      <h2 class="head">WHERE IT IS STORED</h2>
      <p>In an Upstash Redis database, served by Vercel, both in Singapore. It stays until you are removed. Deleting logs on your computer does not lower days before yesterday.</p>
      <p>To limit requests, the server keeps the address a request comes from in memory only, cleared about every minute while the server is in use. The hosting company keeps its own logs.</p>
      <p>These pages use no scripts and set no cookies.</p>
      <h2 class="head">ON YOUR COMPUTER</h2>
      <p>Token Arena reads your usage with a tool called ccusage, which downloads public price lists from the internet to estimate cost.</p>
      <p>Your membership is kept in <b>~/.token-arena/config.json</b>, next to an empty settings file for ccusage. The app also keeps a small log of its syncs, which is never uploaded.</p>
      <p>When you press the update button, the app downloads the new version from GitHub.</p>
      <h2 class="head">TO BE REMOVED</h2>
      <p>Ask the group's owner, who can delete you and your usage.</p>
      <p>Uninstalling the app does not delete what was uploaded, or the folder ~/.token-arena.</p>`,
    '',
    { description: 'What Token Arena uploads, who can see it and how to be removed.' },
  );

// The messages routes.js sends. Anything else is a fault on our side.
const PROBLEMS = {
  'no such group': ['No such group', 'Check that you copied the whole board link, or ask a friend in the group for it.'],
  'page not found': ['Page not found', 'Check the address for a typing mistake.'],
  'too many requests, try again in a minute': ['Too many requests', 'Wait a minute, then open the page again.'],
  'server error': ['Something went wrong', 'The fault is on our side. Try again in a little while.'],
  "the server's free database quota is used up, try again later": [
    'Out of free quota',
    "The server's free database quota is used up. It can take until the next day or month to come back.",
  ],
};

export function notFoundPage(message) {
  const [title, hint] = PROBLEMS[message] ?? ['Something went wrong', 'Try again in a little while.'];
  return page(
    `${title} - Token Arena`,
    html`<h1>${title}</h1>
      ${PROBLEMS[message] ? '' : html`<p>${message}</p>`}
      <p class="muted">${hint}</p>
      <a class="button" href="/">Go to the home page</a>`,
  );
}
