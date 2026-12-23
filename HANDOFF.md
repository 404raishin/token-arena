# Handoff

## Done
- v1 CLI and server, live at https://token-arena-ashen.vercel.app (project
  `token-arena`, free Upstash `token-arena-redis`, both in `sin1`). The create
  key copy is `~/token-arena-create-key.txt`.
- v2 desktop app in `desktop/` (Tauri 2), with `GET /join` deployed.
- `npm test`, `npm run test:desktop` and `cargo test` pass.
- Installed on the owner's machine: picked up the CLI membership, synced on
  start, closes to tray, relaunch reuses the running copy, the Start with
  Windows switch adds and removes the startup entry (left off).
- Installer copy: `dist/Token Arena_0.1.0_x64-setup.exe` (not committed).

## Blocked
- Nothing.

## Next
- Owner sends the installer and the invite link (Settings, Copy invite link).
- Not yet tried: a friend's machine, the Join screen in the installed app (the
  same code passed against the local server), a Windows restart with autostart.
- `cli/` is still not on npm, so printed `npx` lines do not work. Friends using
  the app do not need it. Pick a license before publishing.

## Gotchas
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours), so the package is `token-arena-friends`.
- Real Codex usage is untested: the only local sessions are zero-token imports.
  Synthetic Codex logs, plain and `.zst`, work.
- "Today" follows the group's time zone, set by its creator.
- Port 8787 may be taken on the owner's machine; `.claude/launch.json` moves.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly. Shells opened before the Rust install need
  `%USERPROFILE%\.cargo\bin` added to PATH.
- The app and a dev build share one identifier: quit one to run the other.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
