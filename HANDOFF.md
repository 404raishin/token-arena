# Handoff

0.4.0 is half built. **[docs/todo-0.4.0.md](docs/todo-0.4.0.md) says step by step
what is left and how to do it.** Start there.

## Done
- Live: 0.3.1 everywhere (server https://token-arena-ashen.vercel.app, GitHub
  release `v0.3.1`, code pushed, installed on the owner's machine).
- Local only, not pushed: 0.4.0 batch 1, finished and tested. Details of a member
  and of a day, three more periods, missing prices, tray text, update notes and
  progress, plain connection errors.
- Local only: 0.4.0 batch 2, the server part (`server/src/stats.js`,
  `GET /api/stats/{gid}`, `GET /api/devices`, `POST /api/devices/sign-out`) with
  tests, and the window code (Stats screen, computers, tools on this computer,
  `mini.html`).
- In this state `npm test` passes 123 and `cargo test --lib` 29.
- Confirmed by use since 0.3.1: a friend's computer and real Codex usage.

## Blocked
- Nothing. Publishing 0.4.0 needs the owner's yes, which has not been given.

## Next
- The Rust commands for batch 2. Until they exist the Stats button shows an error
  and the new switches in Settings do nothing. Do not build an installer or
  deploy from this state.
- Then look at every new screen (none has been opened yet), run all tests, update
  the texts, build, ask the owner.
- Not run since batch 2 began: the end-to-end and desktop tests.
- Owner only: a backup of the signing key (see Gotchas), a code signing
  certificate, the Vercel firewall rule in README.md, npm for the CLI.
- Not confirmed: the tray menu's Quit by a real mouse click, autostart after a
  Windows restart, a Windows proxy, macOS and Linux, a screen reader, a real
  update from GitHub.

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
