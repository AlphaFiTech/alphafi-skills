# R1 positions and R3 health factor (`scripts/positions.mjs`, `scripts/health.mjs`)

## SDK entry points

- Position caps: root export `getUserPositionCapIds(client.blockchain, address)` — `client.blockchain` is the `Blockchain` read helper every `AlphalendClient` constructs and exposes as a public property (`client.blockchain: Blockchain`, `models/blockchain`); its `getPositionCapsForUser(address)` is the underlying cap listing, and the root export takes that helper as its first argument. Full signature: `getUserPositionCapIds(client.blockchain, address): Promise<(string | undefined)[] | undefined>` — sorted **oldest first** (deterministic). The SDK's other helpers (`getUserPositionCapId`, `getUserPortfolio(address)`) pick or list caps in arbitrary GraphQL order (G-A6), so the scripts never use them.
- Portfolio: `client.getUserPortfolioFromPositionCapId(capId): Promise<UserPortfolio | undefined>` — one fresh read per invocation; reads and writes target the same cap through this call.
- Markets (for coin types, decimals, prices, risk parameters): `client.getAllMarkets({ useCache: false })` + `fetchCoinMetadataMap()` as in `markets.md`.
- Health factor: **no SDK method or field** (G-A2). Derived by `scripts/lib/health-factor.mjs`.

## Position cap selection (shared by R1, R3, W2–W5)

1. `caps = getUserPositionCapIds(blockchain, address)`; `--position-cap-id` must be one of them (else exit 2); default `caps[0]` (the oldest); the others are reported as `positionCaps.others` and in a `W_MULTIPLE_POSITION_CAPS: N position caps found, using <capId> …` warning.
2. Zero caps: reads answer `status: "empty"` (exit 0); writes W2–W5 exit 5 `E_GUARD_NO_POSITION` ("supply first"); W1 supply proceeds and lets the SDK create a cap.
3. The cap list failing upstream (Sui GraphQL) is `status: "unknown"` + exit 4, never `empty`.

## `UserPortfolio` — runtime units (the SDK doc comments disagree)

| Field                                                                   | Runtime truth                                                                   | SDK doc says         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------- |
| `suppliedAmounts`, `borrowedAmounts`                                    | `Map<number, Decimal>` keyed by **numeric** marketId, values in **human** units | base units (wrong)   |
| `liquidationThreshold`                                                  | **USD amount**: Σ collateralUsd × liquidationThreshold %                        | ratio (wrong)        |
| `borrowLimitUsed`                                                       | **USD amount**: Σ loanUsd × borrowWeight (weighted debt)                        | "0.0 to 1.0" (wrong) |
| `safeBorrowLimit`                                                       | USD amount: Σ collateralUsd × LTV %                                             | USD                  |
| `netWorth`, `totalSuppliedUsd`, `totalBorrowedUsd`, `rewardsToClaimUsd` | USD                                                                             | USD                  |
| `rewardsToClaim[]`                                                      | `{ coinType, rewardAmount }`, human units                                       | —                    |

## R1 output — `sections.positions`

`{ status, positionCaps: { used, others }, items: PositionRow[], totals }` with `PositionRow = { marketId, symbol, coinType, side: "supplied" | "borrowed", amountHuman, amountBase, usdValue }` (`amountBase` = human × 10^decimals; `usdValue` = human × market price) and `totals = { netWorth, totalSuppliedUsd, totalBorrowedUsd, rewardsToClaimUsd, rewardsToClaim[] }`. Only non-zero amounts become rows.

## R3 output — `sections.health`

`{ status, positionCaps, report: HealthFactorReport, markets: MarketRisk[] }`:

- `report = { hf, hfDisplay, noDebt, utilisation, headroomUsd }` where
  - `hf = liquidationThreshold / borrowLimitUsed` (USD / USD) — liquidatable below `1`; no debt ⇒ `hf: null`, `noDebt: true`, `hfDisplay: "∞ / no debt"` (JSON cannot carry Infinity);
  - `utilisation = borrowLimitUsed / safeBorrowLimit` (`null` when the safe limit is 0);
  - `headroomUsd = safeBorrowLimit − borrowLimitUsed` (what can still be borrowed, in USD, before the borrow-limit check fails).
- `markets[]` = one `{ marketId, ltvPct, liquidationThresholdPct, borrowWeight, priceUsd }` per market the position touches (the inputs of the post-action projections used by the writes).

The formula structure is verified against Move: `alpha_lending/sources/position.move:813` declares a position liquidatable when the weighted spot loan value exceeds Σ collateral × spot price × liquidation threshold — the same ratio the SDK's two USD sums express.

## Price-source caveat and the `1.2` margin

The SDK prices both sides of the position with **one resolved price per coin**, while the on-chain checks use **spot** for the liquidation test and **min/max(spot, EMA)** (collateral at the lower, loans at the higher) for the borrow-limit test. When spot and EMA diverge the client-side health factor and headroom are marginally **optimistic**. The default `--min-hf 1.2` for withdraw and borrow (changeable per run with `--min-hf`) is the margin that covers this drift plus price movement between the read and the execution; the release evidence cross-checks the derived value against the AlphaLend UI / the latest `PositionUpdateEvent` with a 2 % tolerance. LP collateral (not in v1 scope) is not part of the SDK sums.

## Post-action projections (used by the writes, shown in item 5 "Risk" of every dry-run summary)

- `HF_after_withdraw = (LT − withdrawnUsd × liquidationThresholdPct / 100) / BLU` (the safe borrow limit also drops by `withdrawnUsd × ltvPct / 100`).
- `HF_after_borrow = LT / (BLU + borrowUsd × borrowWeight)`.
- `HF_after_repay = LT / (BLU − repaidUsd × borrowWeight)` (≤ 0 ⇒ no debt).
- `xUsd = amountHuman × market.priceUsd`; `borrowWeight` is used as-is (already `/1e18`).

## Hosts touched

`api.alphalend.xyz` and Sui GraphQL (both reads); no gRPC call; no key. `--address` or `SUI_ADDRESS` is required.
