# Token Arena

A token usage leaderboard for friend groups. It counts what the AI coding tools
on your computer used (Claude Code, Codex, OpenCode, Antigravity and everything
else [ccusage](https://github.com/ccusage/ccusage) can read) and ranks the group
by tokens, by tokens without cache, or by estimated cost.

<p>
  <img src="docs/images/app-today.png" width="24%" alt="The app on TODAY: the group's total, usage per tool, and four members ranked by tokens">
  <img src="docs/images/app-30-days.png" width="24%" alt="The app on 30D: a bar chart of the group's days and a small one for each member">
  <img src="docs/images/app-stats.png" width="24%" alt="The app's Stats screen: models ranked by usage, records, and a year of daily activity">
  <img src="docs/images/app-settings.png" width="24%" alt="The app's settings: copy an invite, manage your computers, mini board, notifications, and local tools">
</p>

<details>
<summary>The same board on the web</summary>
<img src="docs/images/web-board.png" width="560" alt="The web board for the last 30 days, with the ranking and the group's daily usage">
</details>

The names and figures in the pictures are invented. `node docs/screenshots.mjs`
takes them again after a design change.

**Invited by a friend?** Open the invite link on a Windows PC. The page has the
download and the steps.

**Private by design:** only the name you choose, dates, tool names, model names,
token counts and estimated cost leave your computer, never prompts, replies or
code. Anyone who
has a group's board link can see that board. Details are on the server's
`/privacy` page.

| Folder | What it is |
| --- | --- |
| [desktop/](desktop/README.md) | Windows tray app: paste an invite link, done |
| [cli/](cli/README.md) | Command line: creates and manages groups, and syncs on any system |
| `server/` | Hono API and web board for Vercel with Upstash Redis |
| `test/` | Tests |

## Run your own server

1. `cd server`, then `npx vercel login` and `npx vercel link` (new project).
2. In the Vercel dashboard open the project, go to Storage, add Upstash Redis
   from the Marketplace and connect it to Production. Leave the variable prefix
   empty, then check that `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or
   `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) appear under
   Environment Variables.
3. `npx vercel env add CREATE_KEY production` with a long random value. Whoever
   has it can create and manage every group on the server.
4. `npx vercel --prod`.
5. Recommended: a firewall rule, see below.
6. Create your group with the [command line](cli/README.md).

`server/vercel.json` runs the function in Singapore (`sin1`): pick the region
closest to your database. `server/src/pages.js` tells people where their data is
kept and `server/src/release.js` names the installer they download: change both
if you publish your own version. Use the production URL with `--server`, since
preview URLs may ask for a Vercel login. Redeploy after changing variables.

### Protect the free quota

The server allows each address 120 requests a minute, and 20 for joining,
managing groups and links. It counts in memory, so each running copy of the
function counts for itself. A rule in Vercel's firewall counts for all copies
and stops requests before they use your quota. The free plan includes one:

1. Open the project in the Vercel dashboard, then **Firewall**, **Configure**,
   **+ New Rule**.
2. If **Request Path** starts with `/`, then **Rate Limit**: fixed window,
   60 seconds, 100 requests, key **IP**, action **Too Many Requests (429)**.
3. **Save Rule**, **Review Changes**, **Publish**.

Reading a board takes 3 database commands, however many members it has.

## Limits

50 members a group, 5 computers a member (20 over time), 5,000 rows an upload (the newest are
kept). A row is one model of one tool on one day.

## Development

Needs Node 22.12 or newer. The end-to-end tests also need Docker.

```sh
npm run setup
npm test                # no Docker needed
npm run redis:up
npm run test:e2e        # command line and server with a real Redis
npm run redis:down
```

`node --env-file=test/local.env server/dev.js` runs the server locally, with the
Redis containers up. For the app, see [desktop/README.md](desktop/README.md).
GitHub Actions runs the tests on every push.

### API

| Route | Needs |
| --- | --- |
| `POST /api/groups` | `x-create-key` header |
| `POST /api/groups/:id/rejoin`, `/remove`, `/invite`, `/rename` | `x-create-key` header |
| `POST /api/join` | invite code in the body |
| `PUT /api/usage` | bearer token |
| `GET /api/devices`, `POST /api/devices`, `/reset`, `/sign-out` | bearer token |
| `POST /api/devices/join` | one-time code in the body |
| `GET /api/board/:id`, `GET /board/:id` | the random board id |
| `GET /api/stats/:id` | the random board id |

## License

[MIT](LICENSE). ccusage, which the Windows app includes, has its own MIT license.
