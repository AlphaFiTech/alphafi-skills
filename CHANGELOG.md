# Changelog

All notable changes to this repository are recorded here. The version is a
single semver string held in lockstep across the four `metadata.version`
fields under `skills/` and `.claude-plugin/plugin.json`; any change under
`skills/` bumps it and adds an entry below in the same change set.

## 1.0.0 — 2026-08-30

First release of the four skills over the published SDK pins
(`@alphafi/alphalend-sdk 4.1.0`, `@alphafi/alphafi-sdk 2.2.0`,
`@alphafi/stsui-sdk 2.0.3`, `@mysten/sui 2.27.1`). Release evidence under
`docs/evidence/` (2026-08-30): W2–W5 and W9 dry-runs from a public
position-holding address, the health-factor cross-check (+0.85 % / +1.11 %
vs on-chain `PositionUpdateEvent`s, tolerance 2 %), the `gasData.payment`
test, Claude Code portability (symlink and plugin paths), the
instructions-only walkthrough (14/14 journeys) and the endpoint-override
propagation checks.

### Fixed

- `alphafi-vaults`: `FungibleLp` pools (`BLUEFIN-FUNGIBLE-STSUI-SUI`) are
  two-leg — `deposit.mjs` / `withdraw.mjs` now require the side flag, size
  both legs with `estimateLpAmounts`, balance-check both and admit the derived
  leg at `--max-deviation-bps`, exactly as `Lp` / `AutobalanceLp`; before,
  both journeys exited 4 on the SDK's `isAmountA is required` throw
  (Q-IMPL-ASK-166). This is a behaviour change relative to the specified
  single-leg dispatch, folded into `1.0.0` without a further bump because
  `1.0.0` is unreleased (SPEC-ASK-001 §D8).
- `--emit-tx`: a margined budget above `--max-gas` is now reported as the
  failing `gas_cap` row of the summary (re-evaluated on the margined budget,
  `summary.gas` carries it) instead of a bare error next to a passing row
  (Q-IMPL-ASK-168).
- `alphafi-stsui`: `SUI_GRAPHQL_URL` now reaches the SDK — 2.0.3 does not
  re-export `setGraphQLUrl`, so the scripts import its internal
  `common/graphql.js` by file URL (a missing function is a clear exit 4, never
  a `TypeError`); the SDK's `console.log` noise during reads is captured into
  the unknown cause instead of landing on stdout ahead of the `--json`
  envelope.

### Changed

- References: the script-side `SuiGrpcClient` and the exit-4 rule for a
  builder that returns `undefined`, `client.blockchain`, the
  `coinInfoProvider.getAllCoins()` and `getUserSinglePoolBalance()` shapes,
  the LP expected-vs-simulated basis, the borrow-fee direction,
  `priceUpdateCoinTypes` form, `MarketData.coinType`, the `setGraphQLUrl`
  path and the stsui root exports, the stsui gRPC cross-check hosts,
  `ws.stsui.com` as a best-effort alphalend host, the missing guardrail
  codes — every gap the instructions-only walkthrough named.
- `--emit-tx` wording: the bytes pin one gas coin whenever the sender owns
  `Coin<SUI>` objects; only address-balance-only senders get an unpinned
  payment (observed on mainnet).
- README support matrix: Claude Code symlink and plugin rows verified with
  `claude` 2.1.251 (which installed the plugin's `node_modules` itself — the
  manual `npm install` step is kept, idempotent).

### Known limitations (documented behaviour)

- `alphafi-stsui` balances: `@alphafi/stsui-sdk 2.0.3` `getBalances` returns
  no rows on the current Sui GraphQL schema; a missing row counts as zero
  **only after** gRPC `getBalance` confirms it, otherwise the gRPC total is
  used with `W_SDK_BALANCE_ROW_MISSING` (Q-IMPL-ASK-105). This default stands
  for 1.0.0.
- `alphafi-vaults` `withdraw.mjs --all` on an Lp pool compares the credit
  against the API-reported position amount; accrued fees/rewards can exceed
  the 100 bps default and refuse `E_GUARD_DEVIATION` — pass an explicit
  `--max-deviation-bps` after reading the refusal.
- Kilo: documented, not verified (CLI not installed on the evidence
  machine). opencode 1.18.25 is verified (`.claude/skills/` and
  `.opencode/skills/` symlinks both listed by `opencode debug skill`).
- The `repay.mjs --all` positive simulation is evidenced only as the
  `E_GUARD_BALANCE` refusal (no public address whose wallet covers its whole
  debt was found); small repays simulated in both borrowed markets.
- The published SDK pins lack the HEAD-derived `grpcUrl`/`grpcToken` knobs
  (README §Known dependency issues); the re-pin to 4.2.0 / 2.3.0 is pending
  on the SDK maintainers.

## 0.1.0 — development (unreleased)

Development version of the first cycle; bumped to `1.0.0` at the v1 release.

### Added

- `alphafi-sui-setup`: the shared execution runtime (root location, environment,
  gRPC-only client, CLI, units, JSON envelope, exit codes, the three write modes)
  and safety layer (key custody, confirmation gate, guardrails, health-factor
  helper, dry-run summary); `check-env.mjs`; `SKILL.md` + six references.
- `alphafi-alphalend`: markets, positions, health, supply, withdraw, borrow,
  repay, claim-rewards scripts; `SKILL.md` + eight references.
- `alphafi-vaults`: pools, positions, deposit, withdraw (incl. the AlphaVault
  two-step initiate/claim) scripts; `SKILL.md` + five references.
- `alphafi-stsui`: info, balances, stake, unstake scripts; `SKILL.md` + five
  references.
- Repository docs and manifests: README (install paths, environment, modes,
  safety, support matrix, known dependency issues, troubleshooting, non-goals),
  `.claude-plugin/{marketplace,plugin}.json`, `docs/sdk-gaps.md`, the
  `npm run` repo checks under `test/checks/`, the `docs-contract` and
  `deps-missing` unit tests.

### Fixed

- Every script now exits 3 `E_DEPS_MISSING` (with the `npm install` hint) on a
  checkout without `node_modules`, instead of Node's `ERR_MODULE_NOT_FOUND`
  (root-first import layout, Q-IMPL-ASK-104).
- `alphafi-stsui` balances: a missing `getBalances` row is cross-checked against
  gRPC `getBalance` before it counts as zero (the pinned SDK returns no rows on
  the current mainnet GraphQL schema).
