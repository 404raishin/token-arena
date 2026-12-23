# Token Arena desktop app

Windows tray app for friends. It reads the usage of every AI coding tool it finds with the
bundled `ccusage`, uploads daily totals every 15 minutes while running, and
shows the group board. It shares `~/.token-arena/config.json` with the CLI.

## For friends

1. Run the installer. It installs for your user only. It is not signed, so
   Windows may warn: choose **More info**, then **Run anyway**.
2. Paste the invite link you were sent, type your name, press **Join**.

If you lose your computer or the config, ask the group owner to let you rejoin,
then join again with the same link and name.

When upgrading from 0.2.1 or older, choose **Do not uninstall**, or switch "Start
with Windows" on again afterwards. Newer versions restore it themselves.

Closing the window keeps the app in the tray. Right-click the tray icon to quit.
Uploaded: date, tool, model, token counts, estimated cost. Nothing else.

## Build

Needs Node 20+, Rust (rustup) and Microsoft C++ Build Tools with "Desktop
development with C++".

```sh
cd desktop
npm install
npm run build
```

The installer lands in `src-tauri/target/release/bundle/nsis/`. It carries
`vcruntime140.dll` from the build tools, which `ccusage.exe` needs on a clean
PC. The build keeps Rust crates under `src-tauri/target/` and fails if the
program still contains your user folder path, so the installer is safe to
publish.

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
