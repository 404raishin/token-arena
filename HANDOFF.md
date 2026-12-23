# Handoff

## Done
- v1: CLI (create, join, sync, board), server API and board page.
- `npm test` passes against real Redis, also with the packed CLI.
- Claude totals matched `ccusage claude daily` on real logs.

## Blocked
- Nothing.

## Next
- Owner deploys `server/` and publishes `cli/` (see README.md). Neither is done.
- Pick a license before publishing.

## Gotchas
- Vercel deployment itself is untested; only the local Node server was run.
- Real Codex usage is untested: the only local sessions are zero-token imports.
  Synthetic Codex logs, plain and `.zst`, work.
- "Today" follows the group's time zone, set by its creator.
- Port 8787 may be taken on the owner's machine; `.claude/launch.json` moves.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly.
