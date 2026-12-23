# token-arena desktop app (v2): design

Status: approved by the owner on 2026-12-23, with the look taken from Token
Monitor's style (near-black, monospace, big total, thin bars), not copied.

## Intent

Friends should join and stay on the board without a terminal: install, paste one
invite link, type a name, done. It should feel like the owner's Token Monitor:
a tray app that keeps itself up to date.

## Goals

- Standalone Windows app built with Tauri 2.
- Join a group from an invite link.
- Sync by itself while running, plus a Sync button.
- Show the board (today, 7 days, 30 days) and copy the invite link.

## Non-goals

Creating groups (the owner uses the CLI), macOS and Linux, auto-update, code
signing, switching or removing members, charts, more tools, Token Monitor
plugin.

## Anti-goals

- Needing a terminal or Node.js.
- Uploading anything the CLI would not.
- Editing other tools' settings or reading credentials.

## Approaches

| Approach | Trade-off |
| --- | --- |
| **Tauri (chosen by the owner)** | Small download, low memory. Needs Rust and C++ tools to build. |
| Electron | Reuses the CLI code as is. About 100 MB and more memory. |
| Installable web page | Almost no code, but cannot read local usage. |
| Token Monitor plugin | Least code, but friends must run Token Monitor. Rejected by the owner. |

A sync takes about 3 seconds either way: that is ccusage reading the logs.

## Design

### Layout

`desktop/`: static HTML, CSS and JavaScript (no framework, no bundler) plus a
Rust backend. `cli/` and `server/` stay.

### Reading usage

- Bundle the pinned ccusage 20.1.4 native executable as a sidecar. A script
  copies it from the locked npm package; the binary is not committed. Ship its
  MIT notice.
- Same behaviour as the CLI: same arguments, `DO_NOT_TRACK=1`, working folder is
  home, only `claude` and `codex`, the same row fields, nothing uploaded if
  anything fails. No console window.

### Network and secrets

- All requests are made in Rust. The server sends no CORS headers, and this
  keeps the token out of the web view.
- https only (http for localhost), no redirects, 30 second timeout.
- The web view loads only bundled files under a strict content security policy
  and writes names with `textContent`.

### Config

Same file and format as the CLI, `~/.token-arena/config.json`, written by
replacing it in one step. A machine already joined with the CLI is picked up as
is. The owner's membership must keep working: that name cannot be claimed again.

### Invite link

`https://<server>/join#<code>`. The part after `#` is not sent to the server.
The server gets one static `GET /join` page that says to download the app and
paste the whole link into it. "Copy invite" appears when the config has
`inviteCode`, which is the group creator's machine.

### Screens

- **Join:** invite link, name, "Start with Windows" (checked, can be unticked),
  Join.
- **Main:** group name, Sync button, last sync or the last error, tabs for
  Today / 7 days / 30 days, "Copy invite", "Open web board", "What gets
  uploaded", "Start with Windows".

All app text is English.

### Tray and syncing

- One instance. Closing the window hides it. Left click opens, the menu has
  "Sync now" and "Quit".
- Sync on start and every 15 minutes, never two at once. After sleep or a lost
  connection the next tick catches up.
- The board is fetched only while the window is open.

### Delivery

A per-user installer built on the owner's PC (no admin rights needed to
install). The owner sends the file to friends. It is unsigned, so Windows
SmartScreen warns, and Smart App Control, where it is on, may block it.

### Cost

Free Upstash allows 500K commands a month. A sync uses about 4. Ten members
syncing all day use about 120K, plus a few per board view.

## Left to the builder

Rust crates, window size, visual styling.

## Traps

- Take the home folder from `USERPROFILE`. Some Rust helpers ignore it, and a
  test with a fake home would then overwrite the real config.
- Back up the real config before testing.
- Installer and autostart behaviour must be checked from the owner's own shell,
  not from a sandboxed tool.

## Verification

- For the same fixture home, the app's payload equals `sync --dry-run`.
- Join, sync twice and read the board against the local server and Docker
  Redis. Never create test members in the live group.
- On the owner's machine: install, sync with the existing membership, close to
  tray, restart Windows or relaunch.

## Build requirements

Rust (rustup) and Microsoft C++ Build Tools with "Desktop development with C++".
WebView2 is already present on the owner's machine.

## Change in 0.2.0

This replaces "only `claude` and `codex`", the 30 day upload window and the
board's three periods above: every tool ccusage reports is uploaded with all its
history, the board adds an all-time period, and the app has a switch per tool
that filters the viewer's screen only. The server's rules are in `PLAN.md`.

## Change in 0.3.0

This replaces "charts" among the non-goals, "one computer" and the screens
above: the window can rank three ways and shows 30 days of history, a member can
add computers with a one-time `/device#` link, and Settings holds the version,
the update notice and the log. Failed syncs retry after 1, 2, 4 and 8 minutes.
Reading a board now takes 3 database commands. See `PLAN.md`.
