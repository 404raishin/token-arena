# token-arena: plan

A small token usage leaderboard for friend groups. Own code; ccclub is a design reference only.
If any upstream code is copied, keep its MIT notice for that part.

## Scope (v1)
- Claude Code and Codex only. (Changed in 0.2.0, see the end of this file.)
- Commands: `create`, `join <code>`, `sync`, `board`.
- Web: one board page per group (today, 7 days, 30 days).
- Friends use the owner's server; others deploy their own.

## Not in v1
Hooks, background sync, statusline, auto-update, global board, profiles, share images.

## v2: desktop app (approved 2026-12-23)
Windows tray app that joins from an invite link and syncs every 15 minutes while
running. Design: `docs/superpowers/specs/2026-12-23-desktop-app-design.md`.
The other "not in v1" items are still out.

## Client (Node CLI)
- Read usage through `ccusage` JSON output (pinned version) instead of writing log parsers. Check its current docs for Claude Code and Codex.
- Upload only: date, tool, model, token counts, estimated cost.
- Never read credentials or Keychain. Never edit other tools' settings. Never install anything globally.
- `sync --dry-run` prints the exact payload.
- `--server <url>` on `create`/`join`, saved in `~/.token-arena/config.json`. No default server.

## Server (Vercel + Upstash Redis)
- Hono API: create group, join, upload, read board.
- Upload replaces that user's totals per day/tool/model, so repeat syncs never double count.
- Random token per user, stored hashed. Long random invite code.
- `CREATE_KEY` env: required to create a group.
- Validate and size-limit every upload.

## Verify
- Two users with separate HOME dirs: create, join, sync twice, board. Totals match `ccusage`.
- Dry-run payload holds nothing beyond the listed fields.

## Later, only if wanted
Auto sync in the CLI, more tools, macOS app.

## Rules
English only, short comments, keep HANDOFF.md short and current, record changes.
The owner deploys and publishes.

## 0.2.0: every tool and all-time totals

- Upload every tool ccusage reports, with all the history still on the machine.
- The server keeps days it already has when they are older than 30 days,
  because the tools delete old logs and a re-read would shrink them.
- Board: today, 7 days, 30 days and all time, with a figure per tool.
- App: a TOTAL tab and a switch per tool. The switches filter the viewer's
  screen only; they do not change what is uploaded.
