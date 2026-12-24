# Handoff

## Done
- Live since 2026-12-24: 0.3.1 everywhere. Server at
  https://token-arena-ashen.vercel.app (project `token-arena`, free Upstash
  `token-arena-redis`, both in `sin1`), installer and `latest.json` on GitHub
  Releases (`v0.3.1`), code pushed, app installed on the owner's machine.
- 0.3.1 adds the update button. Tested before the release with two real
  installers under another app name: a normal update from a hidden start while
  ccusage ran (6 seconds, window shown, autostart kept), a changed file, a wrong
  version, a missing `latest.json` and an installer Windows cannot start.
- Checked live: the board kept every figure across the deploy, the download
  equals the local build, and the installed app reads `latest.json` from GitHub
  and finds nothing newer.
- The desktop end-to-end tests run only locally, the others also on GitHub.

## Blocked
- Nothing.

## Next
- Not deployed yet: per-computer figures on the web board and in the CLI, the
  CLI's `autosync` and `install.sh`. Deploy the server before anyone uses
  `token-arena computer`: the old server refuses uploads that hold a name. The
  Windows app neither shows computers nor names them yet.
- Order for every version: publish the installer AND `dist/latest.json` in one
  GitHub release, deploy the server, push, install. The join page and the update
  button need those files first.
- 0.3.0 and older have no update button: they install 0.3.1 by hand once. The
  first real update from GitHub can only be seen with the version after 0.3.1.
- Owner only: a backup of the signing key (see Gotchas), a code signing
  certificate, the Vercel firewall rule in README.md, npm for the CLI.
- Not confirmed: the tray menu's Quit by a real mouse click, autostart after a
  Windows restart, a Windows proxy, macOS and Linux, a screen reader, real Codex
  usage.

## Gotchas
- Updates are signed with `~/.tauri/token-arena.key` on the owner's machine. It
  has no password and is not in the repo. Lost, no installed app can update by
  itself again; leaked, someone could sign updates. Never print or commit it.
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
