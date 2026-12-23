# token-arena

A small Claude Code and Codex token usage leaderboard for friend groups.
Own code; ccclub is a design reference only.

- `cli/`: the `token-arena` command friends run. See [cli/README.md](cli/README.md).
- `server/`: Hono API and board page for Vercel with Upstash Redis.
- `test/`: end-to-end test.

## Local development

Needs Node 20+ and Docker.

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
   from the Marketplace and connect it to Production.
3. `npx vercel env add CREATE_KEY production` with a long random value.
4. `npx vercel --prod`.

Use the production URL with `--server`. Preview URLs may require a Vercel login.
Redeploy after changing environment variables.

The server reads `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, or
`KV_REST_API_URL` / `KV_REST_API_TOKEN`.

## API

| Route | Auth |
| --- | --- |
| `POST /api/groups` | `x-create-key` header |
| `POST /api/join` | invite code in the body |
| `PUT /api/usage` | bearer token |
| `GET /api/board/:id`, `GET /board/:id` | the random board id |

Anyone with a board link can read that board, but cannot join or upload.
There is no rate limiting, and no command to remove members or rotate codes.
