# Token Arena command line

Creates and manages groups, and syncs from Windows, macOS or Linux. On Windows,
friends are better off with the [desktop app](../desktop/README.md), which syncs
by itself.

## Install on Linux

Needs Node 20 or newer. This installs for your user only, joins the group, syncs
once and then every 15 minutes:

```sh
curl -fsSL https://raw.githubusercontent.com/404raishin/token-arena/main/install.sh | sh -s -- "<invite link>" --name yourname
```

For another computer of yours, use its device link and leave out `--name`.
Without a link the same command only installs, or updates to the newest version.
The program is in `~/.local/share/token-arena`, with a link to it in
`~/.local/bin`.

Elsewhere, run it from a copy of this repository after `npm install --prefix
cli`, as `node cli/bin/token-arena.js`. It is not on npm: do not run a package of
a similar name with `npx`, it would not be ours.

## Join and sync

```sh
token-arena join <invite link> --name yourname
token-arena sync
token-arena board               # --by tokens, no-cache or cost
```

`sync --dry-run` prints exactly what would be uploaded and sends nothing.

## Automatic sync (Linux)

```sh
token-arena autosync on
token-arena autosync off
journalctl --user -u token-arena   # how it went
```

It is a systemd timer of your user. Unchanged usage is sent only once an hour.

- It stops while you are logged out, unless you run `loginctl enable-linger`.
- It remembers the path of Node and variables such as `CLAUDE_CONFIG_DIR`. Run
  `autosync on` again after changing one, or after a version manager such as nvm
  moved Node.
- Without systemd, let cron run `token-arena sync --if-changed`.

To uninstall: `autosync off`, then delete `~/.local/bin/token-arena` and
`~/.local/share/token-arena`.

## Several computers

```sh
token-arena device              # on a computer that is already in the group
token-arena join <device link>  # on the new one
token-arena computer laptop     # what the board calls the computer you run it on
token-arena sign-out-others     # keeps only the computer you run it on
```

The device link works once, within an hour. It uploads under your name, so do
not share it. The board adds your computers up, and lists each one under your
name, as "Computer 2" if you gave it no name. If a tool already copies its
logs between them, that usage is counted twice: add only one of the computers.

Do not copy `config.json` to another computer instead: the two would replace
each other's numbers.

## Create and manage a group

These need the server's create key in `TOKEN_ARENA_CREATE_KEY`. It works for
every group on the server.

```sh
token-arena create --server https://your-server.example --name yourname --group "My group"
token-arena rename "New name"
token-arena rejoin "name"   # lost computer or config: they join again, same name, history kept
token-arena remove "name"   # deletes the member and their usage
token-arena invite          # new invite link, the old one stops working
```

`create` prints the invite link. The group's days follow your time zone, unless
you pass `--timezone Area/City`. On a computer that is not in the group, add
`--board <board link>` to the other commands.

`invite` and `rename` update the computer you run them on. On your other computers
the app keeps copying the old invite link, so copy it from this one.

`rejoin` holds for one join within 7 days. Anyone with the invite link could use
it, so tell only that person.

## Good to know

- Your membership is `~/.token-arena/config.json`. It holds your token: keep it
  private. Without it, ask the group's owner to let you rejoin.
- One group per computer. To switch, move that file somewhere safe first.
- Each sync sends all the history still on the computer. Today and yesterday are
  replaced; older days can grow but not shrink. Syncing twice never counts
  twice, and logs a tool deletes stay on the board.
- Usage is read by a pinned version of [ccusage](https://github.com/ccusage/ccusage)
  with its telemetry off. It downloads public price lists to estimate cost. Your
  own ccusage settings are ignored, so they cannot hide days or tools.
- Tools keep their logs in the usual places. If you moved them with a variable
  such as `CLAUDE_CONFIG_DIR`, it must be set where you run `sync` too.
- Reasoning tokens are left out of the totals, as in ccusage.
