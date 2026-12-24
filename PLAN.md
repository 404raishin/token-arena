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
Auto sync in the CLI, macOS app, code signing (needs a certificate).

## Rules
English only, short comments, keep HANDOFF.md short and current, record changes.
The owner deploys and publishes.

## 0.2.0: every tool and all-time totals

- Upload every tool ccusage reports, with all the history still on the machine.
- The server replaces today and yesterday on each sync. Older days can grow but
  not shrink: tools delete their own logs.
- Board: today, 7 days, 30 days and all time, with a figure per tool.
- App: a TOTAL tab and a switch per tool. The switches filter the viewer's
  screen only; they do not change what is uploaded.

## 0.3.0: rankings, history, several computers

- Rank by all tokens, by tokens without cache, or by cost. Ties go by name.
- History of 30 days, yesterday's winner, days in a row.
- One member, up to 5 computers, each with its own token and usage. The board
  adds them up. Days that are identical on two computers count once (a copied or
  reinstalled computer).
- The owner can rename a group, remove or readmit members, change the invite.
- Request limits, a privacy page, a notice of new versions (no auto-update).
- Decided against: a Chinese interface (owner, 2026-12-23), reasoning tokens in
  the totals (ccusage leaves them out and we match it).

## 0.3.1: update button

- One press downloads the new version, checks its signature, installs it and
  opens the app again. Nothing is installed without that press.
- The update comes from the newest GitHub release (`latest.json`). The private
  signing key stays with the owner, outside the repository.

## 0.4.1: details, stats, mini board, notifications

0.4.0 was the same without the last fixes. It was never published.

- More periods: yesterday, this week (since Monday) and this month.
- Missing prices: mark costs with `+` when at least 1% of tokens lack a price
  (free models do not count).
- App: press a member for their tools and 30-day chart; press a day on the
  30-day chart to see who won it; tray hover text shows today's rank and totals;
  plain connection errors and update notes with download progress.
- Stats screen in the app (`/api/stats/:id`, cached for 10 minutes): models and
  who uses each most, all-time records, and a 53-week activity grid.
- Settings: list your computers (without names) and sign out one; list tools
  found on this computer; optional always-on-top mini board and overtaken
  Windows notification.
