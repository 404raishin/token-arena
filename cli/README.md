# token-arena

A small AI coding tool token usage leaderboard for friend groups: Claude Code,
Codex, OpenCode, Antigravity and anything else ccusage can read.
Needs Node 20 or newer. Nothing runs in the background; you sync by hand.
On Windows, use the [desktop app](../desktop/README.md) instead.

It is not on npm. Run it from a copy of this repository, after
`npm install --prefix cli`. Do not run a package of a similar name with `npx`:
it would not be ours.

## Join a group

```sh
node cli/bin/token-arena.js join <code> --server https://your-server.example --name yourname
node cli/bin/token-arena.js sync
node cli/bin/token-arena.js board
```

## Create a group

Needs the server owner's create key in `TOKEN_ARENA_CREATE_KEY`.

```sh
node cli/bin/token-arena.js create --server https://your-server.example --name yourname --group "My group"
```

It prints the invite link for friends. The group uses your time zone for "today". Override it with `--timezone Area/City`.

## Manage a group

Also needs `TOKEN_ARENA_CREATE_KEY`. The key works for every group on the server.
On a computer that is not in the group, add `--board <board link>`.

```sh
node cli/bin/token-arena.js rejoin "name"   # lost computer or config: they join again, same name, history kept
node cli/bin/token-arena.js remove "name"   # deletes the member and their usage
node cli/bin/token-arena.js invite          # new invite link, the old one stops working
```

`rejoin` holds for one join within 7 days. Anyone with the invite link could use
it, so tell only that person.

## What gets uploaded

Per day, tool and model: input, output, cache write and cache read token counts,
and an estimated cost. A model named by its file path is cut to the file name.
Nothing else from your logs. See the exact payload with:

```sh
node cli/bin/token-arena.js sync --dry-run
```

Usage is read through [ccusage](https://github.com/ccusage/ccusage) (pinned),
with its telemetry turned off. ccusage downloads public model prices to
estimate cost.

## Good to know

- Your membership lives in `~/.token-arena/config.json`. It holds your token, so keep it private.
- One membership per machine. To switch groups, move that file somewhere safe.
  Without it you need the group owner to let you rejoin.
- A sync uploads all the history still on your computer. Today and
  yesterday are replaced each time, older days can grow but not shrink. So
  syncing twice never double counts, and deleted logs lose nothing.
- Do not copy the config to a second machine: the two would overwrite each other.
