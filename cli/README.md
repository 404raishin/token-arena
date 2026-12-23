# token-arena

A small AI coding tool token usage leaderboard for friend groups: Claude Code,
Codex, OpenCode, Antigravity and anything else ccusage can read.
Needs Node 20 or newer. Nothing runs in the background; you sync by hand.

## Join a group

```sh
npx token-arena-friends join <code> --server https://your-server.example --name yourname
npx token-arena-friends sync
npx token-arena-friends board
```

## Create a group

Needs the server owner's create key in `TOKEN_ARENA_CREATE_KEY`.

```sh
npx token-arena-friends create --server https://your-server.example --name yourname --group "My group"
```

The group uses your time zone for "today". Override it with `--timezone Area/City`.

## What gets uploaded

Per day, tool and model: input, output, cache write and cache read token counts,
and an estimated cost. Nothing else from your logs. See the exact payload with:

```sh
npx token-arena-friends sync --dry-run
```

Usage is read through [ccusage](https://github.com/ccusage/ccusage) (pinned),
with its telemetry turned off. ccusage downloads public model prices to
estimate cost.

## Good to know

- Your membership lives in `~/.token-arena/config.json`. It holds your token, so keep it private.
- One membership per machine. To switch groups, delete that file.
- A sync uploads all the history still on your computer. The last 30 days are
  replaced each time, so syncing twice never double counts. Older days are only
  added, because the tools delete old logs.
- Do not copy the config to a second machine: the two would overwrite each other.
