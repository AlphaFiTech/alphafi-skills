# R1 — vault positions (`scripts/positions.mjs`)

## SDK entry points

- `sdk.getUserPortfolio(address, V1_TYPES): Promise<UserPortfolioData>` — `{ netWorth, aggregatedApy, alphaRewardsToClaim, poolBalances: Map<poolId, PoolBalance> }`. The map holds **every** pool of the requested types, zero balances included; the script keeps the pools whose `usdValue` (AlphaVault: `stakedAlphaUsdValue`) is `> 0`.
- `sdk.getWalletBalances(address): Promise<Map<coinType, string>>` — combined address balance + owned `Coin<T>` objects, **base units as strings**, keyed by the **long-form** coin type.
- `sdk.getPoolsData(V1_TYPES)` (as in `pools.md`) supplies the pool name, `strategyType` and coin types that key the `PoolBalance` mapping; `coinInfoProvider.getAllCoins()` supplies symbols and decimals.
- Requires `--address` or `SUI_ADDRESS` (exit 2 before any read). One fresh read per invocation; the SDK caches user data for 5 minutes in-process only.

## `PoolBalance` — a union without a discriminant (G-V1)

`PoolBalance` is four shapes with no type tag; the script picks one by the pool's `strategyType` from the pool list. Amounts are **human** units (`Decimal` at runtime, emitted as strings).

| `strategyType`                      | `PoolBalance` shape                                                                                                                       | `tokens[]` emitted                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `Lending`, `FungibleLending`        | `{ tokenAmount, usdValue }`                                                                                                               | one row: the pool coin                                         |
| `Lp`, `AutobalanceLp`, `FungibleLp` | `{ tokenAAmount, tokenBAmount, usdValue }`                                                                                                | two rows: coin A then coin B                                   |
| `AlphaVault`                        | `{ stakedAlphaAmount, stakedAlphaUsdValue, pendingDeposits, withdrawals: UserWithdrawalStatus[], claimableAirdrop, totalAirdropClaimed }` | one row: ALPHA (`stakedAlphaAmount`) + `withdrawals[]` tickets |

`UserWithdrawalStatus = { ticketId, tokenAmount: Decimal (human), status: 0 pending | 1 accepted | 2 claimable, withdrawalEtaTimestamp: number (epoch ms) }` — the SDK sets `status = 2` itself when `now ≥ time_of_unlock`, so the emitted `claimable` prefers that flag and falls back to `now ≥ withdrawalEtaTimestamp`.

## Output — `sections.vaultPositions` and `sections.walletBalances`

- `vaultPositions = { status, items: VaultPositionRow[], netWorth, aggregatedApy, alphaRewardsToClaim }` with `VaultPositionRow = { poolId, poolName, strategyType, usdValue, tokens: { coinType, symbol, amountHuman }[], withdrawals?: WithdrawalTicket[] }` and `WithdrawalTicket = { ticketId, amountHuman, withdrawalEtaTimestamp (ISO), claimable }` (AlphaVault only). Zero non-zero pools ⇒ `status: "empty"` (exit 0, a genuine zero); an SDK throw or a malformed answer ⇒ `status: "unknown"` naming `api.alphafi.xyz / api.alphalend.xyz` and exit 4.
- `walletBalances = { status, items: { coinType, symbol, amountHuman, amountBase }[] }` — a coin without metadata keeps its Move struct name as `symbol` and `amountHuman = amountBase`. An empty wallet is `empty`.
- Totals (`netWorth`, `aggregatedApy` in percent, `alphaRewardsToClaim` in ALPHA) are the SDK's values, unscaled.

## Multiple receipts (REQ-ASK-035)

AlphaVault tickets are enumerable (`withdrawals[]`) and every pending ticket is listed here and by `withdraw.mjs initiate`. For every other pool the pinned SDK reads and acts on its **first** receipt only and offers no public enumeration (G-V6) — a second receipt in the same pool is invisible to this script; see `withdraw.md`.

## Hosts touched

`api.alphafi.xyz`, `api.alphalend.xyz` and Sui GraphQL (`getWalletBalances` and the receipt/pool object reads). No gRPC call; no key.
