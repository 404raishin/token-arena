# token-arena

Read PLAN.md for scope and HANDOFF.md for the current state.

- English only, short comments.
- `cli/` and `server/` are separate packages, plain ESM JavaScript, no build step.
- Upload only date, tool, model, token counts and estimated cost. Never read
  credentials, edit other tools' settings or install anything globally.
- `ccusage` stays pinned to an exact version. After bumping it, run `npm test`
  and compare `sync --dry-run` with `ccusage claude daily` on real logs.
- Test with `npm test` against the Redis containers (see README.md).
- Keep HANDOFF.md short and current. Record changes in commit message bodies.
- The owner deploys and publishes.
