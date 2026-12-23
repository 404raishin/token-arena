# Handoff

## Done
- Live: server at https://token-arena-ashen.vercel.app (project `token-arena`,
  free Upstash `token-arena-redis`, both in `sin1`) and desktop app 0.2.1, on
  GitHub Releases and on the owner's machine.
- A 12 part review of the whole project was run on 0.2.1. Its serious findings
  are fixed here in 0.2.2, tested locally, NOT yet deployed, pushed or released:
  - one odd row no longer blocks a sync; a failed price download no longer
    turns costs into $0; days before yesterday can only grow
  - owner commands `rejoin`, `remove`, `invite` (see cli/README.md)
  - the app restores "Start with Windows" after an upgrade, explains an
    unreadable config, checks it can save before joining, and uses the
    Windows proxy and certificates
  - model names that are file paths are cut to the file name
  - no more `npx` commands for a package name we do not own

## Blocked
- Nothing.

## Next
- Release 0.2.2: deploy the server first, push, then publish the installer. The
  server part also helps apps that are already installed.
- Open findings, most useful first: time limit for `ccusage`; ignore the user's
  own ccusage config; version and update notice in the app; Windows-only and
  SmartScreen help on /join; rate limit; the list jumping to the top; zeros
  shown before the board loads; smaller board reads.
- Test gaps: period edges, member cap, secrets in output, headers. Both suites
  fail when a run crosses midnight in the test zone. No CI.
- Not confirmed: the tray menu's Quit by mouse, a friend's machine, autostart
  after a Windows restart and after an upgrade.
- Owner decisions: a license; whether to publish the CLI on npm.

## Gotchas
- `rejoin` does not revoke the old token of members made before 0.2.2 (only the
  owner's own membership): the server never stored its hash.
- Upgrading from 0.2.1 or older by hand still switches "Start with Windows" off
  once, unless "Do not uninstall" is chosen.
- Without `framework` in `server/vercel.json` the deploy is an empty site.
- `vercel dev` fails on the owner's machine (no Windows symlink permission).
- npm has `tokenarena` (not ours). `token-arena-friends` is unclaimed.
- Real Codex usage is untested: the only local sessions are zero-token imports.
- "Today" follows the group's time zone, set by its creator.
- One computer per member. A tool that syncs across devices shows higher totals.
- Port 8787 may be taken on the owner's machine.
- A stray quote in the Windows PATH hides Docker from `npm run`; call
  `docker compose` directly. In Git Bash, prepend `$HOME/.cargo/bin` to PATH.
- The app and a dev build share one identifier: quit one to run the other.
- `ccusage.exe` needs `vcruntime140.dll`; the installer must keep shipping it.
- Build installers with `npm run build` only: a plain `tauri build` puts the
  builder's user folder path into the program.
- This repo's git email is the GitHub noreply address; keep it. Local
  `refs/original` still holds commits with the old address: never push it.
