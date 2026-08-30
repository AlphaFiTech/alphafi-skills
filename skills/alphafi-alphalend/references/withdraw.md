# W2 — withdraw (`scripts/withdraw.mjs`)

## SDK entry point

`client.withdraw(params: WithdrawParams): Promise<Transaction>` → price update (Lazer) → `alpha_lending::remove_collateral<T>` → `fulfill_promise` → `0x2::coin::send_funds` to the sender's address balance.

## Parameters (runtime-verified)

| Param                  | Type / unit                                        | Where it comes from                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `marketId`             | numeric **string**                                 | market ref                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `amount`               | **base units**, `bigint`; `MAX_U64` = withdraw all | `--amount <human>` × 10^decimals, or the root export `MAX_U64` (`18446744073709551615n`) for `--all`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `coinType`             | the market's coin type                             | market ref                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `positionCapId`        | **required** object id                             | `getUserPositionCapIds()[0]` (oldest) or `--position-cap-id`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `address`              | sender                                             | `--address` / `SUI_ADDRESS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `priceUpdateCoinTypes` | `string[]`                                         | `unique(suppliedCoinTypes ∪ borrowedCoinTypes ∪ target)` from the selected cap's fresh portfolio — **every** coin the position holds, or the on-chain price check aborts later on a stale feed. Pass the strings exactly as `MarketData.coinType` carries them (SUI as the short form `0x2::sui::SUI`, other coins with their full package address — never re-spell them); de-duplicate on the normalised form and keep the original strings — the live W2–W4 dry-runs (evidence 2026-08-30) were built this way |

`lazerUpdateBytes` (bring your own signed update) is not used.

## Sender and hosts

The SDK does **not** set the sender on withdraw (G-A7); the harness calls `setSenderIfNotSet(address)` before any build or simulate. During the build the SDK fetches the Lazer price update from `api.alphalend.xyz/lazer/update` (4 s × 3 retries) and the oracle object over Sui GraphQL; a failure there is exit 4 `E_UPSTREAM` naming the price-update dependency — feeds are never silently omitted.

## Pre-flight guardrails

- a position must exist (`E_GUARD_NO_POSITION` otherwise);
- `supplied`: `amount ≤ suppliedAmounts[Number(marketId)]` (the guardrail expectation for `--all` is the supplied amount);
- `liquidity`: `amount ≤ availableLiquidity`;
- `hf_after`: `HF_after_withdraw = (LT − withdrawnUsd × liquidationThresholdPct / 100) / BLU ≥ --min-hf` (default `1.2`) — `E_GUARD_HF_AFTER` in every mode; a no-debt position always passes.

Post-simulation: status, outflow with expected debits `{}` (only the SUI gas budget may leave the wallet), foreign debit, gas cap.

## Return shape

Dry-run summary item 5 shows health factor before → after, utilisation before → after, headroom after and the market's `availableLiquidity`. The withdrawn coin appears as a **credit** in `balanceChanges`.

## Side effects

Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.

After a successful `--execute` the script prints the sender's total balance of the withdrawn coin (`ADDRESS_BALANCE_PROCEEDS`).
