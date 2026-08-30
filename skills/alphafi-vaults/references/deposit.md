# W6 — deposit (`scripts/deposit.mjs`)

## SDK entry point

`sdk.deposit(options: DepositOptions): Promise<Transaction>` — one entry point; the SDK dispatches on the pool label's `strategyType` (`models/protocol.js`) and returns an unsigned `@mysten/sui` `Transaction` (never signs, never sets a gas budget). Coin sourcing is the SDK's `tx.coin({ type, balance })` (address balance + owned coins; SUI is split from the gas coin, so the sender needs **amount + gas** in SUI).

## Parameters (runtime-verified)

| Param       | Type / unit                | Where it comes from                                                                                                                                                                                                                       |
| ----------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `poolId`    | object id                  | pool ref (`--pool-id` / `--pool-name`) resolved against `getPoolsData(V1_TYPES)`                                                                                                                                                          |
| `address`   | sender                     | `--address` / `SUI_ADDRESS` (key-derived only in `--execute`)                                                                                                                                                                             |
| `amount`    | **base units**, `bigint`   | `--amount <human>` × 10^decimals of the deposited coin (decimals from `api.alphalend.xyz` coin info)                                                                                                                                      |
| `isAmountA` | boolean, **LP pools only** | `--is-amount-a` / `--is-amount-b`; **required in practice** for `Lp` / `AutobalanceLp` / `FungibleLp` (`strategies/lp.js`, `autobalanceLp.js`, `fungibleLp.js` throw `isAmountA is required` without it); rejected for single-asset pools |
| `coinType`  | never passed               | `DepositOptions.coinType` is **never read** by any strategy (G-V9)                                                                                                                                                                        |

No slippage or `minOut` exists on `deposit` (G-V4; only the out-of-scope `zapDepositTxb` has `slippage`).

## Dispatch by `strategyType`

- Per-leg wallet balance: read through the script-side gRPC client (`client.core.getBalance({ owner, coinType })` — address balance + coin objects), never `getWalletBalances`; SUI is checked minus the `--max-gas` headroom.
- `Lp` / `AutobalanceLp` / `FungibleLp` (two-leg): exactly one side flag is required. Missing or both ⇒ exit 2 **before any `estimateLpAmounts`, build or simulation** — the only SDK call before that check is the pool-resolution read (the pool type is only knowable from `api.alphafi.xyz/public/config`, so "before any network call" is not attainable at the 2.2.0 pin).
- `Lending`, `FungibleLending`, `AlphaVault`: single leg; a side flag ⇒ exit 2. (`FungibleLp` is **two-leg**: `fungibleLp.js` `deposit` sizes both coins from `getOtherAmount(amount, isAmountA)` and spends both, exactly as `AutobalanceLp` — verified against the pinned 2.2.0 build; the spec's earlier single-leg listing was an inherited error, Q-IMPL-ASK-166.)

## LP legs — `estimateLpAmounts` side semantics (T34, verified in `strategies/lp.ts` / `autobalanceLp.ts`)

`legs = sdk.estimateLpAmounts({ poolId, amount: amountBase (string), isAmountA })` returns `[amountA, amountB]` as **base-unit strings**. `amount` is the base amount of the side **named by `isAmountA`** (`true` = token A, the first coin of the pool name; `false` = token B): it is passed as the `coinAmount` argument of Cetus `ClmmPoolUtil.estLiquidityAndCoinAmountFromOneAmounts(lowerTick, upperTick, amount, isAmountA, …)` on the pool's current price and the investor's tick range, and the tuple echoes the named side and derives the other. The SDK's own `deposit` calls the same `getOtherAmount(amount, isAmountA)` and spends **both** legs from the wallet (`LP_SECOND_LEG`). The script renders `LpLegs = { isAmountA, amountA: { coinType, symbol, human, base }, amountB: … }` as `params.legA` / `params.legB`.

## Pre-flight guardrails

- `balance` per leg: `amount ≤ balance − --max-gas` for SUI (gas headroom), `amount ≤ balance` otherwise — `E_GUARD_BALANCE` naming `leg A (<SYM>)` / `leg B (<SYM>)` and the shortfall; both legs are checked and both failures reported.
- `low_tvl` (warn): `tvl.alphafiUsd < 10 000` ⇒ `W_LOW_TVL` (dust or retired pool?).
- `apy_implausible` (warn): parsed `apr.apy ≤ 0` or `> 1 000 %` ⇒ `W_APY_IMPLAUSIBLE` (stale denominator or retired pool?). Warnings never abort.

Post-simulation: status; outflow with expected debits = the named leg at **10 bps** plus, for LP pools, the derived leg at `--max-deviation-bps` (default **100**) — one flag governs both signs of the derived leg's drift; foreign debit; gas cap; expected-vs-simulated on the derived leg (LP) or the deposited coin (single-asset), `basis` = the debited leg vs `estimateLpAmounts` / vs `amount`, SUI compared net of gas.

## Sender and hosts

The SDK sets the sender as a side effect of sourcing the coin; the harness still calls `setSenderIfNotSet` before the build. Hosts during build: `api.alphafi.xyz` (`/public/config`, cached labels), Sui GraphQL (pool, investor and receipt objects), and — **`Lending` (Navi) pools only** — `hermes.pyth.network` through `@naviprotocol/lending` `updateOraclePricesPTB` (a Pyth price update is posted unconditionally before the Navi deposit). A Hermes failure is exit 4 `E_UPSTREAM` naming `hermes.pyth.network`.

## Return shape and observed simulation

Dry-run summary with the debited leg(s) and gas. Research probe (2026-08): `deposit(0.01 SUI → Lending NAVI-SUI)` built 11 commands, simulated successfully with gas **63,969,780 MIST ≈ 0.064 SUI** — the Navi oracle update is the cost. Other strategy types cost ordinary gas (≈ 0.015 SUI in the same probe set).

## Side effects

- `LP_SECOND_LEG` (LP pools): "The other LP leg (<amount> <SYMBOL>) is also spent from your wallet."
- `NAVI_ORACLE_GAS` (`Lending` pools): "Lending (Navi) deposits perform an oracle update: gas is materially higher (observed ≈ 0.064 SUI)."
