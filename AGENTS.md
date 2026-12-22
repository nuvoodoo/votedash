# VoteDash: how to ship a change

VoteDash.net is a Node app (`server/app.js`) hosted on Sevalla. It is not WordPress and not on Kinsta hosting.

**Merging or pushing to `master` does not deploy.** Auto-deploy is off. A change is live only after someone triggers a
deployment on Sevalla and checks it. A merged pull request with no deployment is an unfinished job.

This repository is public. Never commit keys, tokens or passwords.

## Sevalla setup

| | |
|---|---|
| Application | `votedash` (`votedash-itjl6`) |
| Source | this repository, branch `master`, pulled as public Git |
| Build | `Dockerfile` (Node 24 Alpine); it also builds the state money and election SQLite files |
| Process | one `web` process, port 8080, 1 CPU, 2 GB memory |
| Readiness check | `GET /readyz` |
| Disk | 10 GB at `/data`; it survives deploys and holds the nightly data |
| Domains | votedash.net, www.votedash.net |

## Deploy

1. Test locally: `npm ci`, then `node server/app.js` with `PORT=8081` and `LIVE=0`.
2. Get the change onto `master` on GitHub.
3. Make sure the owner has approved the deploy. **Every deploy takes the site down for about a minute** (503s): the disk
   can attach to only one container, so the old one stops before the new one starts. Batch changes into one deploy, and
   avoid busy periods such as election nights.
4. Trigger the deployment. Any one of these works:
   - Sevalla connector (MCP): `list_services` with search `votedash` gives the application ID, then `trigger_deployment`
     with `service_type: application`, that ID and `branch: master`.
   - Sevalla dashboard: Applications > votedash > Deployments > Deploy now, branch `master`.
   - Sevalla API: see https://api-docs.sevalla.com.
5. Wait for it. A deploy takes about 5 to 8 minutes, nearly all of it build time while the old version keeps serving.
   `get_deployment` must report `success`, and its `commit` must be the one you meant to ship.

If you do not have Sevalla access, say so and hand over the commit to deploy. Do not report the change as live.

## Check it is live

- `https://votedash.net/readyz` returns 200.
- `https://votedash.net/api/data-status` shows a `started` time later than your deploy.
- The home page, `/state/ca` and the pages you changed load.
- `search_runtime_logs` shows no new errors. For a failed build, read `get_deployment_logs`.

To undo a bad deploy, use `rollback_deployment`, or trigger a deployment with the `commit_sha` of the last good commit.

## Nightly data rebuild

The server runs `tools/congress/nightly.js` at 3:30 a.m. Eastern in a child process. It downloads fresh data, builds it in
`/data/congress-next`, checks it, then swaps it into `/data/congress`. No deploy is needed for new data.

- **Status:** `last` in `/api/data-status`. `ok: true` is not enough: a step marked `kept previous` failed and is serving
  old data. The reason is in the runtime logs.
- **Run it by hand** after changing a rebuild step:
  `POST https://votedash.net/api/rebuild` with the header `Authorization: Bearer <REBUILD_TOKEN>`. It takes about 4 minutes;
  `running` turns false when it is done. Wait a few minutes after a deploy first: started seconds after one, it stalled
  the site for a short time.
- **Memory:** the server and the running step share 2 GB. The server alone uses 400 to 850 MB, so keep a step's peak
  under about 1 GB and measure it before shipping. Going over kills the step or restarts the site (exit code 137).
- State money is not rebuilt at night. Merging it needs about 3 GB, so it is built locally and shipped in the repository.

## Environment variables

Set on Sevalla; a change takes effect at the next deploy. Values are never in this repository.

- `CONGRESS_HOME` (`/data`), `CONGRESS_DATA` (`/data/congress`): where the live data is
- `DATA_GOV_KEY`: Congress.gov and GovInfo
- `REBUILD_TOKEN`: allows the manual rebuild
