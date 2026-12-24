# token-arena

Read PLAN.md for scope and HANDOFF.md for the current state.

- English only, short comments.
- `cli/` and `server/` are separate packages, plain ESM JavaScript, no build step.
- `desktop/` is the Tauri 2 app (Rust plus static HTML, CSS and JavaScript, no
  bundler). Its sync must upload exactly what the CLI does: after changing
  either, run `npm run test:desktop`.
- Upload only date, tool, model, token counts, estimated cost and the name the
  user typed for this computer, never its host name. Never read
  credentials, edit other tools' settings or install anything globally.
- `ccusage` stays pinned to an exact version. After bumping it, run `npm test`
  and compare `sync --dry-run` with `ccusage claude daily` on real logs. It is
  pinned in both `cli/` and `desktop/`: bump them together. Check that no tool
  id changed: the server would count old days under both names.
- Test with `npm test` (no Docker) and `npm run test:e2e` (Redis containers, see
  README.md).
- A new version number goes in four files, see "Release a version" in
  `desktop/README.md`. Publish the installer before deploying the server.
- The board's JSON may only gain fields: older apps keep reading it.
- Keep HANDOFF.md short and current. Record changes in commit message bodies.
- The owner deploys and publishes.
