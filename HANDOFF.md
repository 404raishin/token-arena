# Handoff

## Done
- v1 CLI and server, live at https://token-arena-ashen.vercel.app (project
  `token-arena`, free Upstash `token-arena-redis`, both in `sin1`). The create
  key copy is `~/token-arena-create-key.txt`.
- v2 desktop app in `desktop/` (Tauri 2), with `GET /join` deployed.
- `npm test`, `npm run test:desktop` and `cargo test` pass.
- Checked in the installed app: CLI membership picked up, sync on start and on
  a `--hidden` launch, Join screen (by the owner, against a local server),
  close to tray, relaunch reuses the running copy, Copy invite link, the Start
  with Windows switch (left off).
- Installer copy: `dist/Token Arena_0.1.0_x64-setup.exe` (not committed).

- Pushed to https://github.com/404raishin/token-arena (public). This repo's git
  email is the GitHub noreply address; keep it that way.

## Blocked
- Nothing.

## Next
- Owner sends the installer and the invite link (Settings, Copy invite link).
- Not yet confirmed: the tray menu's Quit, the 15-minute timer, a friend's
  machine, a Windows restart with autostart.
- `cli/` is still not on npm, so printed `npx` lines do not work. Friends using
  the app do not need it. The public repo has no license yet: pick one.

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
