# Units and types — runtime truth vs SDK doc comments

`@alphafi/alphafi-sdk` 2.2.0 mixes units across its entry points (research gap G-V8) and several of its typed shapes differ from what the published package returns at runtime (G-V10). The scripts and these references follow the **runtime** behaviour verified against live mainnet reads and the SDK source; never rescale a value on the strength of a doc comment.

| Field / parameter                                                                                               | Runtime truth                                                                                                                              | SDK doc / type says                         |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `DepositOptions.amount`                                                                                         | **base units, `bigint`**                                                                                                                   | base, bigint                                |
| `WithdrawOptions.amount`                                                                                        | **base units, `string`**                                                                                                                   | string                                      |
| `EstimateLpAmountsOptions.amount` → `estimateLpAmounts()`                                                       | base-unit **string** of the side named by `isAmountA`; returns `[amountA, amountB]` base-unit strings                                      | "amount of the input token"                 |
| `PoolBalance` amounts (`tokenAmount`, `tokenAAmount/BAmount`, `stakedAlphaAmount`, `withdrawals[].tokenAmount`) | **human** units (`Decimal`)                                                                                                                | `Decimal`                                   |
| `getWalletBalances()` values                                                                                    | **base-unit strings**, keyed by the long-form coin type                                                                                    | base, string                                |
| `PoolData.apr.apy`, `PoolData.apr.lastAutocompounded`                                                           | runtime **strings** under the raw keys `apy` / `last_autocompounded` (with `base_apr`, `alpha_mining_apr`, `staking_apr`; `null` possible) | `Decimal` / `Date` under camelCase (wrong)  |
| `PoolData.tvl.*.usdValue`, `tokenAmount*`                                                                       | human units / USD (`Decimal`)                                                                                                              | `Decimal`                                   |
| `PoolData`, `PoolBalance`, `UserPortfolioData`, `StrategyType`                                                  | **not exported** from the package entry (only `AlphaFiSDK`, the option types and `StrategyContext` are); scripts use plain objects         | —                                           |
| `DepositOptions.coinType`, `WithdrawOptions.coinType`                                                           | **never read** by any strategy                                                                                                             | "coin type to deposit/receive instead of …" |
| `UserWithdrawalStatus.withdrawalEtaTimestamp`                                                                   | epoch **milliseconds** (number); `status` `0` pending / `1` accepted / `2` claimable                                                       | number                                      |
| coin types on `PoolData` / `getWalletBalances()`                                                                | **long form** (`0x000…2::sui::SUI`); compare after `normalizeStructTag`                                                                    | —                                           |

## The deposit/withdraw asymmetry (G-V8)

`deposit.amount` is a `bigint`, `withdraw.amount` (and `initiateWithdrawAlpha.amount`) a `string`, `estimateLpAmounts.amount` a `string` — all base units — while every balance the SDK returns (`PoolBalance`, TVL) is human. The scripts convert once at the boundary: `--amount <human>` → base via the coin's decimals (from `api.alphalend.xyz` coin info), `PoolBalance` human → base for the position guard, and never compare a human value with a base value.

## Non-exported types

`src/index.ts` re-exports `core/index.js`, `core/types.js` and `StrategyContext` only; `models/types.js` (`PoolData`, `PoolBalance`, `UserPortfolioData`, `AprData`, `TvlData`, `UserWithdrawalStatus`) and `strategies/strategy.js` (`StrategyType`, `PoolLabel`) are internal and the package `exports` map allows only `"."`. The scripts therefore carry their own JSDoc shapes (`PoolRow`, `PoolRef`, `VaultPositionRow`, `WithdrawalTicket`, `LpLegs`) and key the `PoolBalance` union by the pool's `strategyType` (G-V1).

## Coin metadata — `coinInfoProvider.getAllCoins()`

`strategyContext.coinInfoProvider.getAllCoins(): Promise<Map<string, CoinInfo>>` — one `api.alphalend.xyz` GraphQL call, cached in-process. The map is keyed by coin type as the API spells it (long form); each value carries `coinType` (string), `symbol` (string) and `decimals` (number). The scripts re-key it on the normalised coin type and read exactly those three fields (`scripts/lib/sdk.mjs` `coinInfos()`); `decimals` is the base-unit conversion for every `--amount`, LP leg, position amount and balance change in this skill. A coin absent from the map has no decimals ⇒ the scripts exit 4 naming the coin rather than guessing.

## Amounts on the command line

`--amount` is always in human units with at most `decimals` fractional digits (more ⇒ exit 2 naming the coin's decimals); the action line of every summary shows `<human> <SYMBOL> (<base> base units)`. Balance changes, the LP legs, the position amount and the post-execution total balance are rendered the same way.
