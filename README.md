# pq-keeper

Watches ERC-20 transfers to EOAs that approved `Sweeper`, then calls `Sweeper.sweep(eoa, token)` so the tokens move into the registered smart account.

The keeper key only pays gas. The keeper holds no user keys, and `Sweeper` reads the destination from `PQRegister`, so a stolen keeper key cannot redirect tokens.

## Configure

1. Deploy `Sweeper` with `pq-contracts/script/DeploySweeper.s.sol`.
2. Create a new wallet for the keeper and send it a little tBNB.
3. `cp .env.example .env`, then fill in `KEEPER_PRIVATE_KEY`. `SWEEPER` and `START_BLOCK` already point at the BSC Testnet deployment; change them for any other one. Do not put quotes around values.

Run only one keeper per key, across all machines.

## Run with Docker Compose

```bash
docker compose pull           # get the latest published image
docker compose up -d --wait   # start, or apply a new image and .env changes
docker compose ps             # "healthy" means blocks are being scanned
docker compose logs -f
docker compose down           # stop; the state volume is kept
```

The published image is linux/amd64 only. To run local code, or to run on an ARM machine such as an Apple silicon Mac, build it first:

```bash
docker build -t pq-keeper:local .
KEEPER_IMAGE=pq-keeper:local docker compose up -d --wait
```

Do not use `docker compose down -v`: it deletes the user list and scan progress. The container ignores `STATE_FILE` from `.env` and always uses the `pq-keeper_data` volume.

The container restarts after a crash or a reboot. It turns `unhealthy` when no block was scanned for five minutes; Docker reports this but does not restart it.

## Deploy with GitHub Actions

`.github/workflows/deploy.yml` tests every pull request. On `main` it also publishes an image to GHCR and, once enabled, starts it on a server over SSH.

On the server (linux/amd64, with Docker Compose):

1. Allow the deploy user to run `docker`.
2. Create `~/pq-keeper/.env` with mode 600. Manual `docker compose` commands use `ghcr.io/pq-app-demo/pq-keeper:latest` unless `KEEPER_IMAGE` is set. The keeper key stays on the server and is never stored in GitHub.

In the GitHub repository settings, under Secrets and variables > Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `DEPLOY_HOST` | Server address |
| Secret | `DEPLOY_USER` | SSH user |
| Secret | `DEPLOY_SSH_KEY` | Private key used only for deployment |
| Secret | `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan <host>`, checked against the server |
| Variable | `DEPLOY_ENABLED` | `true` |
| Variable | `DEPLOY_PATH` | Optional. Default `pq-keeper`, relative to the home directory |

Before the first deployment, stop any keeper that uses the same key. A new server scans again from `START_BLOCK`; if the RPC has already deleted those logs, copy `state.json` into the volume first.

To roll back, run this in the server directory:

```bash
KEEPER_IMAGE=ghcr.io/<owner>/pq-keeper:<commit> docker compose up -d --wait
```

## Run without Docker

For development. Needs Node 23.6 or later.

```bash
npm install
npm start        # or: npm run once, a single pass
```

## How it works

Every `POLL_INTERVAL_MS`:

1. Read new `Approval` events for the Sweeper. Each owner becomes a watched user.
2. Read new `Transfer` events to watched users.
3. For each match, check registration, balance, minimum, and allowance, then simulate and send `sweep`.

Every `RESCAN_INTERVAL_MS`, and on startup, it checks all watched users again. This covers missed events, late registrations, and restarts. Failed sweeps retry with a growing delay of up to five minutes.

Progress and the user list are saved in `STATE_FILE`. Logs are one JSON object per line.

## Limits

- Public RPC nodes delete old logs and cap the block range per query. If `scan-failed` reports pruned history, use an archive RPC until the scan catches up. Lower `LOG_RANGE` if the range is rejected.
- To add a token later, add it to `TOKENS`. It is scanned from `START_BLOCK`, which may also need an archive RPC.
- Balances below a token's minimum stay in the EOA.
- Native BNB is not swept.

## Test

```bash
npm run typecheck
npm test
```

The end-to-end test starts Anvil and deploys the contracts from `../pq-contracts/out`. Run `forge build` there first. Without Anvil or that output, the test is skipped.
