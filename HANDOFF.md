# Handoff

0.4.0 is built, tested, and ready to release once the owner gives the go-ahead.

## Done
- Live: 0.3.1 everywhere (server https://token-arena-ashen.vercel.app, GitHub
  release `v0.3.1`, code pushed, installed on the owner's machine).
- Local only, not pushed or released: 0.4.0 (batch 1 and batch 2 complete).
  - Batch 1: member and day details, yesterday/this week/this month periods,
    missing price `+` markers, tray hover standing, update notes and progress,
    plain connection errors.
  - Batch 2: server stats and per-computer sign-out (`GET /api/stats/{gid}`,
    `GET /api/devices`, `POST /api/devices/sign-out`), Stats screen (models,
    records, year heatmap), local tools summary, always-on-top mini board with
    saved position and tray toggle, and opt-in overtaken Windows notification.
- All automated tests pass: 123 unit tests (`npm test`), 16 end-to-end tests
  (`test:e2e`), 11 desktop integration tests (`test:desktop`), and 35 Rust unit
  tests (`cargo test --lib`).
- All new screens were visually checked with invented data in headless Edge
  (340px, 373px, 150% scaling, Windows high contrast mode, empty/1/50 members,
  long model names, old server error, 1/2/5 computers, 4-row mini board) and
  layout/edge-case issues fixed. README screenshots refreshed.
- Built via `npm run build` in `desktop/`: `dist/Token-Arena-0.4.0-setup.exe`
  (6.64 MiB) and `dist/latest.json` (version 0.4.0, signature verified against
  `tauri.conf.json`, no user folder path in the binary).
- Confirmed by use since 0.3.1: a friend's computer and real Codex usage.

## Blocked
- Publishing 0.4.0 needs the owner's yes (GitHub release, Vercel deploy, `git push`).
- Opening the live 0.4.0 Tauri app window was skipped because it shares the
  identifier with the owner's running app, which must not be closed unasked.

## Next
- Owner approval to release 0.4.0 in order:
  1. Create GitHub release `v0.4.0` with `dist/Token-Arena-0.4.0-setup.exe` AND
     `dist/latest.json`.
  2. Deploy server (`npx vercel@latest --prod` in `server/`).
  3. `git push` and delete `docs/todo-0.4.0.md` once 0.4.0 is live.
  4. Update the installed app on the owner's machine via its own update button
     (first real test against GitHub), check the live board before/after deploy,
     and test Windows overtaken notifications on the installed build.
- Owner only: a backup of the signing key (see Gotchas), a code signing
  certificate, the Vercel firewall rule in README.md, npm for the CLI.
- Not confirmed: the tray menu's Quit by a real mouse click, autostart after a
  Windows restart, a Windows proxy, macOS and Linux, a screen reader, a real
  update from GitHub, real Windows toast notifications on an installed build.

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
- The app and a dev build share one identifier: quit one to run the other. A dev
  build syncs to the real group unless `USERPROFILE` points to an empty folder.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
- Build installers with `npm run build` only: a plain `tauri build` puts the
  builder's user folder path into the program.
- This repo's git email is the GitHub noreply address; keep it. Local
  `refs/original` still holds commits with the old address: never push it, and
  never use `git push --mirror`.
