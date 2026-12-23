# pq-keeper

Watches ERC-20 transfers to EOAs that approved `Sweeper`, then calls `Sweeper.sweep(eoa, token)` so the tokens move into the registered smart account.

The keeper key only pays gas. The keeper holds no user keys, and `Sweeper` reads the destination from `PQRegister`, so a stolen keeper key cannot redirect tokens.

## Run

Needs Node 23.6 or later. There is no build step.

1. Deploy `Sweeper` with `pq-contracts/script/DeploySweeper.s.sol`.
2. Create a new wallet for the keeper and send it a little tBNB.
3. Configure and start:

```bash
npm install
cp .env.example .env   # fill in KEEPER_PRIVATE_KEY, SWEEPER, START_BLOCK
npm start
```

`npm run once` does a single pass and exits, for use with cron. Run only one instance per key.

## How it works

Every `POLL_INTERVAL_MS`:

1. Read new `Approval` events for the Sweeper. Each owner becomes a watched user.
2. Read new `Transfer` events to watched users.
3. For each match, check registration, balance, minimum, and allowance, then simulate and send `sweep`.

Every `RESCAN_INTERVAL_MS`, and on startup, it checks all watched users again. This covers missed events, late registrations, and restarts. Failed sweeps retry with a growing delay of up to five minutes.

Progress and the user list are saved in `STATE_FILE`. Keep this file on persistent storage. Logs are one JSON object per line.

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
