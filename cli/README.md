# Token Arena command line

Creates and manages groups, and syncs from Windows, macOS or Linux. On Windows,
friends are better off with the [desktop app](../desktop/README.md), which syncs
by itself. This program does nothing in the background: you run `sync`.

Needs Node 20 or newer. It is not on npm, so run it from a copy of this
repository after `npm install --prefix cli`. Do not run a package of a similar
name with `npx`: it would not be ours.

Below, `token-arena` stands for `node cli/bin/token-arena.js`.

## Join and sync

```sh
token-arena join <invite link> --name yourname
token-arena sync
token-arena board               # --by tokens, no-cache or cost
```

`sync --dry-run` prints exactly what would be uploaded and sends nothing.

## Several computers

```sh
token-arena device              # on a computer that is already in the group
token-arena join <device link>  # on the new one
token-arena sign-out-others     # keeps only the computer you run it on
```

The device link works once, within an hour. It uploads under your name, so do
not share it. The board adds your computers up. If a tool already copies its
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
