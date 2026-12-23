# Handoff

## Done
- v1: CLI (create, join, sync, board), server API and board page.
- `npm test` passes against real Redis, also with the packed CLI.
- Claude totals matched `ccusage claude daily` on real logs.
- Live create and sync work: the owner's group exists. The create key copy is
  `~/token-arena-create-key.txt`.
- Deployed to https://token-arena-ashen.vercel.app (project `token-arena`,
  free Upstash `token-arena-redis`, both in `sin1`). Redis reads work live.

## Blocked
- Nothing.

## Next
- Owner approves the desktop app design:
  `docs/superpowers/specs/2026-12-23-desktop-app-design.md`. Then install Rust
  and C++ Build Tools (both missing) and build it.
- `cli/` is not published on npm, so printed `npx` lines do not work yet.
- Pick a license before publishing. Publish before sharing invites.

## Gotchas
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours), so the package is `token-arena-friends`.
- Real Codex usage is untested: the only local sessions are zero-token imports.
  Synthetic Codex logs, plain and `.zst`, work.
- "Today" follows the group's time zone, set by its creator.
- Port 8787 may be taken on the owner's machine; `.claude/launch.json` moves.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly.
