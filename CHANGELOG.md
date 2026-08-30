# Changelog

All notable changes to this repository are recorded here. The version is a
single semver string held in lockstep across the four `metadata.version`
fields under `skills/` and `.claude-plugin/plugin.json`; any change under
`skills/` bumps it and adds an entry below in the same change set.

## 0.1.1 — CI gate probe (synthetic, never released)

### Changed

- Synthetic pull request proving a CI gate; closed without merge.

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
