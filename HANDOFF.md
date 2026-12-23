# Handoff

## Done
- Live since 2026-12-24: 0.3.0 everywhere. Server at
  https://token-arena-ashen.vercel.app (project `token-arena`, free Upstash
  `token-arena-redis`, both in `sin1`), installer on GitHub Releases
  (`v0.3.0`), code pushed, app installed on the owner's machine.
- Checked live: the board kept every figure across the deploy, and the first
  sync from the new app added only that day's new usage.
- The GitHub tests (`.github/workflows/test.yml`) passed on their first run, on
  Linux and Windows. The desktop end-to-end tests still run only locally.
- PLAN.md lists what is in 0.3.0. Three independent reviews (use, security,
  data) were run on it; what is left of their findings is under Gotchas.

## Blocked
- Nothing.

## Next
- Release order for later versions: publish the installer, deploy the server,
  push, install. The join page links to the installer, so it must exist first.
- Owner only: a code signing certificate (without one Windows warns at install),
  the Vercel firewall rule in README.md, npm if the CLI should be published.
- Not confirmed: the tray menu's Quit by a real mouse click, a friend's machine,
  autostart after an upgrade or a Windows restart, a Windows proxy, macOS and
  Linux, a screen reader, real Codex usage.

## Gotchas
- A member's computers have places in the database. A computer that comes back
  must send its old token (`config-old.json`), or its last day counts twice.
- A tool that syncs its own logs between computers counts twice while the copies
  differ. Reasoning tokens are left out, as ccusage does.
- Free Upstash limits: 500,000 commands and 10 GB a month. A sync takes 7
  commands, a board read 3, so about 17 members whose data changes around the
  clock reach the first. Each sync also reads that computer's whole history.
  How Upstash counts traffic is not verified.
- A second computer that returns through `rejoin` instead of a device link takes
  the first computer's place, and its last day can count twice.
- Upgrading from 0.2.1 or older by hand switches "Start with Windows" off once.
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours). `token-arena-friends` is unclaimed.
- Port 8787 may be taken on the owner's machine: set `TEST_PORT`.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly. In Git Bash, prepend `$HOME/.cargo/bin` to PATH.
- The app and a dev build share one identifier: quit one to run the other.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
- Build installers with `npm run build` only: a plain `tauri build` puts the
  builder's user folder path into the program.
- This repo's git email is the GitHub noreply address; keep it. Local
  `refs/original` still holds commits with the old address: never push it.
