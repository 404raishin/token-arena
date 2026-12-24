# Handoff

0.4.1 is built and tested. It waits for the owner's yes to publish.

## Done
- Live: 0.3.1 (server https://token-arena-ashen.vercel.app, GitHub release
  `v0.3.1`, code pushed).
- Local only, not pushed: 0.4.0 and 0.4.1. 0.4.0 will not be published, but it is
  installed on the owner's machine. Its Stats screen says "too old" until the
  server is deployed.
- 0.4.1 = 0.4.0 after an audit: the mini board says how old its figures are and
  keeps its place when switched off, names in Records are no longer cut, "1 day".
- Tests: 124 quick, 16 end-to-end, 11 desktop, 35 Rust. Also checked in the real
  window of a build with another identifier, against a local server: Stats, mini
  board (place, age, Alt+F4, restart), signing out one computer by its button.
- `dist/Token-Arena-0.4.1-setup.exe` and `dist/latest.json`.

## Blocked
- Publishing needs the owner's yes.

## Next
- After the yes, in this order: GitHub release `v0.4.1` with the installer AND
  `dist/latest.json`, `npx vercel@latest --prod` in `server/`, `git push`. Compare
  the live board before and after the deploy.
- Then press the update button on the owner's machine (0.4.0 to 0.4.1): its first
  real update from GitHub.
- Owner only: a backup of the signing key (see Gotchas), a code signing
  certificate, the Vercel firewall rule in README.md, npm for the CLI.
- Not confirmed: a Windows notification really appearing, the tray menu's Quit by
  a real mouse click, dragging the mini board by mouse, autostart after a Windows
  restart, a Windows proxy, macOS and Linux, a screen reader.

## Gotchas
- Order for every version: publish the installer AND `dist/latest.json` in one
  GitHub release, deploy the server, push, install.
- Updates are signed with `~/.tauri/token-arena.key` on the owner's machine. It
  has no password and is not in the repo. Lost, no installed app can update by
  itself again; leaked, someone could sign updates. Never print or commit it.
- Never read or print `~/token-arena-create-key.txt`, `server/.env.local`, or the
  token and invite code in `~/.token-arena/config.json`.
- The repo is public: no real names, figures, email or Windows user name of any
  member in code, docs, pictures or commit messages.
- Free Upstash limits: 500,000 commands and 10 GB a month. A sync takes 7
  commands, a board read 3 (tests check both). Stats read every stored row of the
  group, so they are kept for 10 minutes and only fetched when the screen opens.
- A member's computers have places in the database. A computer that comes back
  must send its old token (`config-old.json`), or its last day counts twice. One
  that returns through `rejoin` instead of a device link takes the first
  computer's place, with the same effect.
- A tool that syncs its own logs between computers counts twice while the copies
  differ. Reasoning tokens are left out, as ccusage does.
- 0.3.0 and older have no update button: they install by hand once. Upgrading
  from 0.2.1 or older by hand switches "Start with Windows" off once.
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours). `token-arena-friends` is unclaimed.
- Port 8787 may be taken on the owner's machine: set `TEST_PORT`.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose -f test/docker-compose.yml up -d` directly. In Git Bash,
  prepend `$HOME/.cargo/bin` to PATH.
- To try the real window without touching the installed app, build it as
  `TAURI_CONFIG='{"identifier":"app.tokenarena.audit","productName":"TA Audit"}'
  cargo build --features tauri/custom-protocol` and start it with `USERPROFILE`,
  `APPDATA` and `LOCALAPPDATA` in an empty folder where those folders exist.
- The app and a dev build share one identifier: quit one to run the other. A dev
  build syncs to the real group unless `USERPROFILE` points to an empty folder.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
- Build installers with `npm run build` only: a plain `tauri build` puts the
  builder's user folder path into the program.
- This repo's git email is the GitHub noreply address; keep it. Local
  `refs/original` still holds commits with the old address: never push it, and
  never use `git push --mirror`.
