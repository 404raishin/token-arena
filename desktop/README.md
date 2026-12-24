# Token Arena for Windows

A tray app. It reads the usage of the AI coding tools on your computer, uploads
daily totals every 15 minutes while it runs (once an hour when nothing changed),
and shows your group's board.

## For friends

1. Open your invite link on a Windows PC, download the installer and run it. It
   installs for your user only. It is not signed, so Windows may warn: choose
   **More info**, then **Run anyway**. Where Smart App Control is on, Windows
   blocks it and there is no way around that.
2. Paste the invite link, type your name, press **Join**.

Closing the window keeps the app in the tray. Hover over the tray icon to see
your rank and today's tokens; right-click it to open the mini board, sync now,
or quit.

- **Details and stats:** press a friend to see their tools and last 30 days, or
  press a day on the 30-day chart to see who won it. Press **Stats** in the
  footer for models, all-time records and a year of daily activity.
- **Mini board:** switch on **Mini board, always on top** in Settings (or in the
  tray menu) for a small floating window showing today's top three and you. It
  updates after this computer's own uploads, so it can be up to an hour old and
  then says how old.
- **Overtaken alerts:** switch on **Tell me when someone passes me** in Settings
  for a Windows notification when a friend moves ahead of you today (at most one
  a day per friend, by today's tokens across all tools).
- **Another computer:** in Settings choose **Add another computer**, then open
  that link on the other one within an hour. Once you have more than one
  computer, Settings lists them (without computer names) so you can sign out one
  at a time or all others. If a tool already copies its logs between your
  computers, add only one of them, or that usage counts twice.
- **Updates:** the settings button says **Update** when there is a new version.
  Press **Update available** in Settings: the app downloads it from GitHub,
  checks its signature, installs it and opens again. Versions before 0.3.1
  cannot do this: download the installer once and run it over the old one.
  Coming from 0.2.1 or older, choose **Do not uninstall**, or switch "Start with
  Windows" on again afterwards.
- **Lost computer or settings:** if another computer of yours still works, use
  **Add another computer** there. Otherwise ask the group's owner to let you rejoin, then
  join again with the invite link and the same name.
- **"This computer was signed out":** press **Join again** and use a link from
  your other computer, or ask the owner to let you rejoin. The old settings are
  kept as `~/.token-arena/config-old.json`.
- **Tools on this computer:** in Settings, open **Tools on this computer** to
  see which tools ccusage found locally and when each was last active.
- **Tools in unusual places:** if you moved a tool's logs with a variable such
  as `CLAUDE_CONFIG_DIR`, set it for your Windows user, so that the app sees it.
- **Leaving:** uninstalling removes neither what was uploaded nor
  `~/.token-arena/config.json`. Ask the group's owner to remove you.
- **Trouble:** Settings, **Open log**. The log stays on your computer and holds
  no tokens or links.

What is uploaded, and who can see it, is on the server's `/privacy` page. "What
gets uploaded" in Settings shows the exact data.

## Build

Needs Node 20+, Rust (rustup) and Microsoft C++ Build Tools with "Desktop
development with C++".

```sh
cd desktop
npm install
npm run build
```

The finished installer is copied to `dist/`. Always build it this way: the
script ships `vcruntime140.dll`, which `ccusage.exe` needs on a clean PC, and
fails if the program still contains your user folder path.

It also signs the installer for the update button, with the private key in
`~/.tauri/token-arena.key` (or `TAURI_SIGNING_PRIVATE_KEY`). **Back that file up
and never publish it.** Installed apps only accept updates signed with it: if it
is lost, everyone has to install the next version by hand. For your own version
make a key with `npx tauri signer generate`, and put its public half and your
address for `latest.json` in `src-tauri/tauri.conf.json`.

### Release a version

1. Set the same version in `package.json`, `src-tauri/Cargo.toml`,
   `src-tauri/tauri.conf.json` and `../server/src/release.js`.
2. Build, then publish **both** files from `dist/` in one GitHub release with tag
   `v<version>`: `Token-Arena-<version>-setup.exe` and `latest.json`. Without
   `latest.json` in the newest release the update button fails.
3. Deploy the server after that. It then offers the new version everywhere.

## Test

```sh
npm run setup
cd desktop && npm install && npm run prepare-ccusage && cd src-tauri
cargo test
cd ../..
npm run redis:up
npm run test:desktop
```

`npm run dev` in `desktop/` runs the app against your real config and syncs to
your real group. To try it safely, start it with `USERPROFILE` set to an empty
folder. Quit the installed app first: only one copy can run.
