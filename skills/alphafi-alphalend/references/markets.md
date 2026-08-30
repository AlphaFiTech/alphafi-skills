# R2 — AlphaLend markets (`scripts/markets.mjs`)

## SDK entry point

- Package `@alphafi/alphalend-sdk` (pinned `4.1.0`), class `AlphalendClient`.
- Construction (once per process): `new AlphalendClient(network, graphqlUrl?, { grpcUrl })` — `graphqlUrl` comes from `SUI_GRAPHQL_URL`; `grpcUrl` / `grpcToken` are accepted but inert at 4.1.0, and the `coinMetadataMap` option (the only escape from `api.alphalend.xyz` for coin metadata) is honoured but not used by the scripts — see the setup skill's `sdk-knobs.md`. The SDK takes **no** Sui client.
- Calls: `client.getAllMarkets({ useCache: false }): Promise<MarketData[] | undefined>` (the markets the API lists — a market whose `allowedDepositAmount` is `0` is capped and still listed; there is no separate `isActive` flag) and `client.fetchCoinMetadataMap(): Promise<Map<coinType, CoinMetadata>>` (symbol, decimals). `getMarketDataFromId(marketId: number)` exists but takes a **number** — the script never needs it.
- Every read awaits the SDK's `ensureInitialized()`, which fetches `https://api.alphalend.xyz/public/graphql` (hard-coded, not overridable). Failure surfaces as `undefined` + a `console.error` line; the script maps that to `status: "unknown"` naming `api.alphalend.xyz` and exit 4 — never an empty list.

## Ids and how to get them

There is no symbol lookup in the SDK. The script intersects `fetchCoinMetadataMap()` with `getAllMarkets()` on the normalised coin type and resolves `--market-id` (exact `MarketData.marketId` string), `--coin-type` (short or long form) or `--symbol` (case-insensitive; more than one listed market ⇒ exit 2 `E_AMBIGUOUS_SYMBOL` listing `marketId` + `coinType` of each candidate, e.g. `wBTC` and `WBTC`). Every write script takes the same market ref.

## Return shape

The coin-type field is `MarketData.coinType` **as the SDK spells it** — SUI is the short form `0x2::sui::SUI` (recorded fixture `test/fixtures/markets-34.json` and the live runs), other coins their full package address; normalise before comparing — `units-and-types.md`; the numeric id is `MarketData.marketId`.
— `MarketRow` (human-unit decimal strings)

| Field                                                | Runtime unit                                                                                                                                                | Source                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `marketId`                                           | numeric **string** (`"1"` = SUI)                                                                                                                            | `MarketData.marketId`                               |
| `symbol`, `coinType`, `decimals`                     | metadata; `decimals` = `CoinMetadata.decimals` (= `MarketData.decimalDigit`)                                                                                | `fetchCoinMetadataMap()`                            |
| `supplyApr.interestApr`, `supplyApr.stakingApr`      | **percent** (`2.57` = 2.57 % — the SDK doc comment says "as a decimal": wrong at runtime, `models/market.js` `rates[i] / 10000` of bps and `× 100` rewards) | `MarketData.supplyApr`                              |
| `supplyApr.rewards[].apr`, `borrowApr.rewards[].apr` | percent                                                                                                                                                     | `rewards[].rewardApr`                               |
| `supplyApy`                                          | percent, derived (formula below)                                                                                                                            | script                                              |
| `borrowApr.interestApr`                              | percent                                                                                                                                                     | `MarketData.borrowApr`                              |
| `totalSupply`, `totalBorrow`, `availableLiquidity`   | **human** units (doc says base — wrong)                                                                                                                     | `MarketData`                                        |
| `allowedDepositAmount`, `allowedBorrowAmount`        | human units (remaining caps; `0` = capped — the market is still listed)                                                                                     | `MarketData`                                        |
| `priceUsd`, `tvlUsd`                                 | USD per human unit; `tvlUsd = totalSupply × price`                                                                                                          | `MarketData.price`, script                          |
| `utilizationRate`                                    | ratio 0–1                                                                                                                                                   | `MarketData`                                        |
| `ltvPct`, `liquidationThresholdPct`                  | **percent** (`85`, `90` — doc says 0–1: wrong)                                                                                                              | `MarketData.ltv`, `MarketData.liquidationThreshold` |
| `borrowWeight`                                       | unitless, **already divided by 1e18** (≈ `1`)                                                                                                               | `MarketData.borrowWeight`                           |
| `borrowFeePct`                                       | percent (`borrowFeeBps / 100`)                                                                                                                              | `MarketData.borrowFee`                              |

## `supplyApy` — compounding convention

The SDK exposes APR components only. The script derives

`supplyApy = ((1 + interestApr / 100 / 31 536 000) ^ 31 536 000 − 1) × 100 + stakingApr + Σ rewards[].apr`

- The interest component is compounded **per second**, which is exactly how the SDK itself accrues interest: `Market.refreshCompoundInterest()` in `@alphafi/alphalend-sdk` `dist/esm/models/market.js` computes `multiplier = 1 + interestApr / (31536000 × 100)` per elapsed second and raises it to the elapsed seconds (the on-chain `alpha_lending` market compounds the same way). Over one year this equals `e^(apr) − 1` to within 1e-8.
- The staking APR (stSUI's own yield, fetched by the SDK from `https://ws.stsui.com/api/variables` for the stSUI market only — a best-effort dependency: a failure leaves `stakingApr = 0` without an error) and the reward APRs are added **linearly**: they are paid out, not auto-compounded into the supplied balance.
- The AlphaLend web UI's own formula could not be checked in this repository set (it is not in the monorepo); if the UI compounds differently the difference is in the third decimal at typical rates. The reference APY is therefore "the SDK's convention", not "the UI's". Record: implement-stage spike T27, 2026-08-30.

## Hosts touched

`api.alphalend.xyz` (mandatory), Sui GraphQL (`graphql.mainnet.sui.io` or `SUI_GRAPHQL_URL`), `ws.stsui.com` (best-effort, stSUI market only). No gRPC call and no key.

## Side effects

None (read-only).
