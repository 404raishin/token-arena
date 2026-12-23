# token-arena

A small token usage leaderboard for friend groups, across the AI coding tools
ccusage can read (Claude Code, Codex, OpenCode, Antigravity and more).
Own code; ccclub is a design reference only.

- `cli/`: the command that creates and manages groups, and syncs without Windows. Not on npm. See [cli/README.md](cli/README.md).
- `desktop/`: Windows tray app for friends: paste an invite link, done. See [desktop/README.md](desktop/README.md).
- `server/`: Hono API and board page for Vercel with Upstash Redis.
- `test/`: end-to-end tests.

## Local development

Needs Node 22.12+ and Docker.

```sh
npm run setup
docker compose -f test/docker-compose.yml up -d
npm test
node --env-file=test/local.env server/dev.js
docker compose -f test/docker-compose.yml down
```

## Deploy your own

1. `cd server`, then `npx vercel login` and `npx vercel link` (new project).
2. In the Vercel dashboard open the project, go to Storage, add Upstash Redis
   from the Marketplace and connect it to Production. Leave the variable prefix
   empty, then check the variable names below appear under Environment Variables.
3. `npx vercel env add CREATE_KEY production` with a long random value.
4. `npx vercel --prod`.

`server/vercel.json` names the framework, which a project made from the command
line does not detect on its own, and runs the function in Singapore (`sin1`).
Pick the region closest to your Redis database.

Use the production URL with `--server`. Preview URLs may require a Vercel login.
Redeploy after changing environment variables.

The server reads `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, or
`KV_REST_API_URL` / `KV_REST_API_TOKEN`.

## Publish the CLI

Not published yet, and the name `token-arena-friends` is unclaimed. Do not print
or share `npx` commands before it is ours.

```sh
cd cli
npm login
npm publish
```

`tokenarena` on npm is someone else's package, which is why this one is not
called `token-arena`. Until then, run the command from the repository as
`node cli/bin/token-arena.js`.

## API

| Route | Auth |
| --- | --- |
| `POST /api/groups` | `x-create-key` header |
| `POST /api/groups/:id/rejoin`, `/remove`, `/invite` | `x-create-key` header |
| `POST /api/join` | invite code in the body |
| `PUT /api/usage` | bearer token |
| `GET /api/board/:id`, `GET /board/:id` | the random board id |

Anyone with a board link can read that board, but cannot join or upload.
There is no rate limiting. To manage members and the invite, see
[cli/README.md](cli/README.md).
