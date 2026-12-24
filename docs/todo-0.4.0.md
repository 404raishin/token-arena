# What is left for 0.4.0

Work through this from top to bottom. Delete this file once 0.4.0 is released.

The owner asked for two batches of features, chosen from a comparison with
another app (Token Monitor). Batch 1 is finished. Of batch 2 the server and the
window code are written, but the Rust side is missing, so the new screens
cannot work yet.

| Batch 2 feature | Server | Window (HTML/JS) | Rust |
| --- | --- | --- | --- |
| Models, who uses which most | done, tested | written, never run | step 1 |
| Records | done, tested | written, never run | step 1 |
| Year of small squares | done, tested | written, never run | step 1 |
| List of computers, sign one out | done, tested | written, never run | step 1 |
| Tools on this computer | not needed | written, never run | step 2 |
| Mini board on top (first three) | not needed | written, never run | step 3 |
| Notification when overtaken | not needed | checkbox written | step 4 |

"Never run" means: the pure functions in `desktop/ui/logic.js` have tests and
the files parse, but nobody has opened these screens. Expect small bugs.

The code below is a sketch. It has not been compiled.

## What the window already expects

`desktop/ui/main.js` and `mini.js` call these commands, which do not exist yet:

| Command | Returns |
| --- | --- |
| `stats` | the JSON of `GET /api/stats/{groupId}` as it is |
| `devices` | the ARRAY inside `{"devices": [...]}`: `[{id, current, syncedAt}]` |
| `sign_out_one` with `{id}` | nothing |
| `local_tools` | `[{id, last, tokens}]`, `last` is a date like `2026-12-24` |
| `set_mini` with `{enabled}` | nothing |
| `set_notify` with `{enabled}` | nothing |
| `open_main` | nothing |

`state` must also return `mini` and `notify` (booleans). Two events are awaited:
`board` (payload: the board JSON) and `state` (no payload: read the state again).

## Step 1: stats and computers

`desktop/src-tauri/src/backend/api.rs`, next to `board` and `sign_out_others`:

```rust
pub fn stats(server: &str, group_id: &str) -> Result<Value, String> {
    read(server, agent().get(format!("{server}/api/stats/{group_id}")).call()).map_err(too_old)
}

pub fn devices(server: &str, token: &str) -> Result<Value, String> {
    let request = agent().get(format!("{server}/api/devices")).header("authorization", format!("Bearer {token}"));
    let mut reply = read(server, request.call()).map_err(too_old)?;
    match reply["devices"].take() {
        list @ Value::Array(_) => Ok(list),
        _ => Err("unexpected server reply".to_string()),
    }
}

pub fn sign_out_one(server: &str, token: &str, id: &str) -> Result<(), String> {
    let request =
        agent().post(format!("{server}/api/devices/sign-out")).header("authorization", format!("Bearer {token}"));
    read(server, request.send_json(json!({ "id": id }))).map_err(too_old).map(|_| ())
}
```

`too_old` only recognises `NOT_OURS`. The live 0.3.1 server answers unknown
routes with the JSON error `page not found` (status 404), so `too_old` must
recognise that text as well. The installer is published before the server is
deployed, so a new app does meet an old server for a while.

Then:

- `backend/mod.rs`: `stats()`, `devices()` and `sign_out_one(id)`, each starting
  with `let config = member()?;`, like `board()` and `sign_out_others()`.
- `lib.rs`: one `#[tauri::command(async)]` for each, wrapped in `logged(...)`
  like `sign_out_others`, and all of them listed in `generate_handler!`.
- `examples/driver.rs`: add `stats`, `devices` and `sign-out-one <id>`.
- `test/desktop.test.js`: read the stats; add a second computer, list both, sign
  one out, and check that its next sync fails with 401.

Never send a computer's name. The list says "This computer" and "Another
computer" on purpose: AGENTS.md limits what may be uploaded.

## Step 2: tools on this computer

- `backend/mod.rs`: `local_tools(ccusage)` calls `usage::collect(ccusage,
  &member()?.timezone)` and sums the rows per tool: `id`, the newest `date`, and
  `tokens` (input + output + cache creation + cache read). Highest first.
- It stays on this computer. It may take several seconds, like `preview`.
- The window lists the other tools of `TOOLS` in `logic.js` as "nothing found".
  A test keeps that list equal to `LABELS` in `server/src/board.js`.
- Add a Rust unit test for the summing and a `local-tools` line to the driver.

## Step 3: mini board

1. Settings. `mini`, its position and `notify` need a place on disk.
   `remember_autostart` in `lib.rs` shows the pattern: an empty marker file in
   `app_config_dir()` means "on". Use `mini` and `notify` markers, with the
   position as the text inside `mini`. Do not add fields to `~/.token-arena/config.json`: the CLI
   shares that file.
2. `capabilities/default.json`: `"windows": ["main", "mini"]`. Without it the
   mini window cannot listen to events or be dragged.
3. Create the window from Rust:

   ```rust
   WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("mini.html".into()))
       .title("Token Arena mini board")
       .inner_size(240.0, 112.0)
       .always_on_top(true)
       .decorations(false)
       .skip_taskbar(true)
       .resizable(false)
       .focused(false)
       .build()
   ```

   Build it from an `(async)` command or from `setup`. Creating a window inside
   a synchronous command can deadlock on Windows. Four lines must fit: the first
   three and yourself if you are lower.
4. `set_mini(enabled)`: create or close the window, store the wish, emit
   `state`. In `setup`, open it again if it was on, also with `--hidden`.
5. `on_window_event` in `lib.rs` now hides ANY window on close. For the label
   `mini` it must act like `set_mini(false)` instead.
6. Position: keep it on `WindowEvent::Moved` (write rarely, not for each event).
   On opening, use it only if it lies on a monitor that still exists. Otherwise
   place it in the lower right corner of the primary monitor's work area.
7. `open_main` calls `show(&app)`.
8. Emit `board` with the JSON in the `board` command and in `refresh_standing`.
   Do not add more board reads. Every read costs three database commands and
   traffic that grows with the group. The free plan is the limit.
9. `mini.js` reads the member's name once at the start. After joining another
   group it would be wrong: read `state` again on the `sync` event.
10. Optional: a "Mini board" item in the tray menu that calls the same function.

## Step 4: notification when someone passes me

`tauri-plugin-notification = "2"` is already in `Cargo.toml` and `Cargo.lock`.
Register it with `.plugin(tauri_plugin_notification::init())`. It is called from
Rust only, so it needs no capability.

- Write it as a pure function with tests: from the previous and the new board,
  the friends who were behind me and are now ahead, by today's tokens over all
  tools. Reuse the order of `standing()`: equal figures go by name.
- Compare only two boards with the same `today` and the same group. The first
  board after a start is only the baseline. Forget it in `join` and `join_again`.
- At most one notification per friend and day. Off by default.
- Call it where a board arrives: `refresh_standing` and the `board` command.
  While the main window is visible, only move the baseline and show nothing.
- Names come from other people: pass them through `backend::clean`.

  ```rust
  app.notification().builder().title("Token Arena").body(text).show()
  ```

- The checkbox text promises "at most one a day for each friend. By today's
  tokens, all tools. It can come up to an hour late". Keep it true.
- Test it with the INSTALLED app. In a development build Windows may show another
  program's name, or nothing, because there is no Start menu entry.

## Step 5: look at every screen

Use invented data. `docs/screenshots.mjs` draws the real window code with made-up
members. Extend it with answers for the new commands.

- Stats: with usage, with nobody's usage, with one member, with 50, with long
  model names, with an older server that has no stats.
- Stats follows the chosen period, the ranking (tokens, no cache, cost) and the
  switched-off tools. Records and the year always count all tools, as their
  titles say.
- "Show all", opening a model, choosing a person, hovering over the year.
- Settings: computers with 1, 2 and 5 of them; "Sign out" needs a second press.
- 340 px wide (the smallest window), 150% scaling, keyboard only, and Windows'
  high contrast mode.
- The footer got a third button, "Stats": check that nothing is cut off.
- Then the real window. The owner's app uses the same identifier and must be
  closed first, so ask the owner. Start the new build with `USERPROFILE` set to
  an empty folder, against a local server, never against the real group.

Not built, and not promised: a web page for the stats. The board page has no
scripts. The CLI only got the plus sign on incomplete costs.

## Step 6: tests

```sh
npm test                      # 123 pass now
npm run redis:up
npm run test:e2e              # 16 passed before batch 2, run again
npm run test:desktop          # 10 passed before batch 2, run again
cd desktop/src-tauri && cargo test --lib   # 29 pass now
npm run redis:down            # from the repository root
```

`npm run redis:up` can fail to find Docker on the owner's machine, see Gotchas in
HANDOFF.md.

## Step 7: texts

- `server/src/release.js`: add batch 2 to `APP_NOTES`. Short lines, six or seven
  at most.
- `PLAN.md`: a section for 0.4.0, like the one for 0.3.1.
- `README.md` and `desktop/README.md`: the new features.
- `server/src/pages.js`: the privacy page already covers models, the year,
  records and the list of computers. Read it once more against the final code.
- Run `docs/screenshots.mjs` again. The pictures in README.md show the old
  window.
- `HANDOFF.md`: overwrite it.

The version is already 0.4.0 in every file that needs it.

## Step 8: build and release

1. `npm run build` in `desktop/`, never a plain `tauri build`. It needs the
   signing key at `~/.tauri/token-arena.key`. Use it, never print or copy it.
2. Check `dist/`: the installer and `latest.json`, both 0.4.0, and no user folder
   path inside the program (the build script checks this).
3. Commit locally and STOP. The owner has approved building 0.4.0, not
   publishing it. Ask first.
4. After a yes, in this order: one GitHub release `v0.4.0` with the installer AND
   `latest.json`, then `npx vercel@latest --prod` in `server/`, then `git push`,
   then update the app on the owner's machine with its own update button. That
   button has never been used against GitHub: this is its first real test.
5. Compare the live board before and after the deploy. The totals must not
   change, except for usage added in between.

## Tell the owner at the end

- Details of a member or a day, and the stats, are only in the app.
- "What's new" and the download percentage first show in the update AFTER 0.4.0,
  because the old version does the installing.
- Free models do not count as "price missing". The plus sign appears from 1% of
  the tokens.
- Friends can now see which models someone uses. Before, only the server's
  owner could. The join and privacy pages say so.

## Not decided by the owner: do not build

- Discord status, images to share, "is my subscription worth it".

Advised against: remaining quota (needs login credentials, which AGENTS.md
forbids), names of sessions or projects, a plugin system.

Decided: no Chinese interface, no reasoning tokens in the totals, and the big
number stays the total of the group.
