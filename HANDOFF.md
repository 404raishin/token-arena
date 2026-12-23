# Handoff

## Done
- CLI and server, live at https://token-arena-ashen.vercel.app (project
  `token-arena`, free Upstash `token-arena-redis`, both in `sin1`). The create
  key copy is `~/token-arena-create-key.txt`.
- Desktop app 0.2.1 in `desktop/` (Tauri 2), released at
  https://github.com/404raishin/token-arena/releases/tag/v0.2.1 and installed on
  the owner's machine.
- 0.2.0: every tool ccusage reports, all history, all-time total, per-tool
  switches, web pages in the app's style.
- `npm test`, `npm run test:desktop` and `cargo test` pass. The app and the CLI
  build identical uploads from the owner's real logs.
- An impeccable design audit (16/20) was run on 0.2.0; its findings are fixed
  in 0.2.1 and on the web pages. No re-audit, no screen reader test yet.
- Checked on the live setup: the 15 minute timer syncs on its own.
- The repository is public. This repo's git email is the GitHub noreply
  address; keep it that way.

## Blocked
- Nothing.

## Next
- Owner sends friends the invite link (Settings, Copy invite link). The page it
  opens has the download button.
- Not yet confirmed: the tray menu's Quit, a friend's machine, a Windows
  restart with autostart.
- `cli/` is still not on npm, so printed `npx` lines do not work. Friends using
  the app do not need it.
- The public repo has no license yet: pick one.

## Gotchas
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours), so the package is `token-arena-friends`.
- Real Codex usage is untested: the only local sessions are zero-token imports.
  Synthetic Codex logs, plain and `.zst`, work.
- "Today" follows the group's time zone, set by its creator.
- One computer per member. A tool that syncs across devices shows higher totals.
- The server only adds days older than 30, it never replaces them.
- Port 8787 may be taken on the owner's machine.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly. In Git Bash, prepend `$HOME/.cargo/bin` to PATH.
- The app and a dev build share one identifier: quit one to run the other.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
- Build installers with `npm run build` only: a plain `tauri build` puts the
  builder's user folder path into the program.
