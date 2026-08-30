# W1 — supply (`scripts/supply.mjs`)

## SDK entry point

`client.supply(params: SupplyParams): Promise<Transaction | undefined>` → `alpha_lending::add_collateral<T>`; returns an unsigned `@mysten/sui` `Transaction` (never signs, never sets a gas budget). `undefined` (swallowed failure) ⇒ exit 4.

## Parameters (runtime-verified)

| Param           | Type / unit              | Where it comes from                                                                                                                                                                    |
| --------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `marketId`      | numeric **string**       | market ref (`--market-id` / `--coin-type` / `--symbol`) resolved against `getAllMarkets()`                                                                                             |
| `amount`        | **base units**, `bigint` | `--amount <human>` × 10^decimals (decimals from `fetchCoinMetadataMap()`)                                                                                                              |
| `coinType`      | the market's coin type   | market ref                                                                                                                                                                             |
| `address`       | sender                   | `--address` / `SUI_ADDRESS` (key-derived only in `--execute`)                                                                                                                          |
| `positionCapId` | optional object id       | passed explicitly when the sender owns ≥ 1 `PositionCap` (oldest, or `--position-cap-id`); omitted when none — the SDK then creates a position and transfers the new cap to the sender |

Coin sourcing is the SDK's `tx.coin({ type, balance })` (address balance + owned coins; SUI is split from the gas coin), so the sender needs **amount + gas** in SUI.

## Sender and hosts

The SDK sets the sender as a side effect of sourcing the coin; the harness still calls `setSenderIfNotSet` before the build. No AlphaFi HTTP host during the build (Sui GraphQL/gRPC only); the pre-flight reads use `api.alphalend.xyz` and gRPC `getBalance`.

## Pre-flight guardrails

- `balance`: `amount ≤ balance − --max-gas` for SUI (gas headroom = the cap the script would ever sign), `amount ≤ balance` for any other coin — `E_GUARD_BALANCE` naming the shortfall.
- `deposit_cap`: `amount ≤ allowedDepositAmount` (the market's remaining deposit cap, human units) — `E_GUARD_DEPOSIT_CAP`.
- `position_cap` (warn): no `PositionCap` ⇒ `W_POSITION_CAP` + side effect `POSITION_CAP_CREATED`.

Post-simulation: status, outflow (expected debit = the amount, plus the gas budget for SUI), foreign debit, gas cap.

## Return shape and observed simulation

Dry-run summary with `balanceChanges` = `−(amount + net gas)` for a SUI supply (research probe: 0.01 SUI ⇒ −24,657,220 MIST with 14,657,220 MIST gas), one `PositionCap` created for a first-time sender.

## Side effects

`POSITION_CAP_CREATED` (first-time sender only). Supply is the only write that onboards a new user.
