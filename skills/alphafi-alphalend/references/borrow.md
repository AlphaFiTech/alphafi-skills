# W3 — borrow (`scripts/borrow.mjs`)

## SDK entry point

`client.borrow(params: BorrowParams): Promise<Transaction>` → price update (Lazer) → `alpha_lending::borrow<T>` → promise → `0x2::coin::send_funds` to the sender's address balance. Same plumbing as withdraw (one implementation in `scripts/lib/position-plumbing.mjs`).

## Parameters (runtime-verified)

| Param                  | Type / unit              | Where it comes from                                                                   |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `marketId`             | numeric **string**       | market ref                                                                            |
| `amount`               | **base units**, `bigint` | `--amount <human>` × 10^decimals, or `--max` (below); there is no borrow-all sentinel |
| `coinType`             | the market's coin type   | market ref                                                                            |
| `positionCapId`        | **required** object id   | oldest cap or `--position-cap-id`                                                     |
| `address`              | sender                   | `--address` / `SUI_ADDRESS`                                                           |
| `priceUpdateCoinTypes` | `string[]`               | the same union as withdraw: supplied ∪ borrowed ∪ target                              |

## Sender and hosts

Sender not set by the SDK (G-A7) — set by the harness before build. Build reaches `api.alphalend.xyz/lazer/update` and Sui GraphQL; a Lazer failure is exit 4 naming it.

## Pre-flight inputs (printed before the dry-run, in `params`)

`availableLiquidity`, `allowedBorrowAmount` (human units, from the market), `headroomUsd = safeBorrowLimit − borrowLimitUsed` (from the portfolio), `borrowFeePct`, and

`maxBorrow = min(headroomUsd / (priceUsd × borrowWeight), availableLiquidity, allowedBorrowAmount)`

in human units with `maxBorrowBinding` = the smallest component (`headroom` | `availableLiquidity` | `allowedBorrowAmount`).

## Pre-flight guardrails

- a position must exist;
- `max_borrow`: `amount ≤ maxBorrow` — `E_GUARD_MAX_BORROW` naming the binding component and all three values;
- `hf_after`: `HF_after_borrow = LT / (BLU + borrowUsd × borrowWeight) ≥ --min-hf` — `E_GUARD_HF_AFTER`.
- `--max`: the amount is `maxBorrow`, lowered to the largest value whose `HF_after_borrow ≥ --min-hf` (`x ≤ (LT / minHf − BLU) / (priceUsd × borrowWeight)`); a reduction is reported as `W_MAX_REDUCED_BY_HF` and the summary's `maxBorrow` shows the lowered value with `binding: "headroom"`.

Post-simulation: status, outflow (expected debits `{}`), foreign debit, gas cap. The borrow fee (`borrowFeePct`, `MarketData.borrowFee`) is a protocol fee on the borrowed amount that would reduce the credited amount, not add to the debt — but the current contract does not apply it (`market.move`: `borrow_fee_bps` "Unused in the current implementation") and every mainnet market reports `0`; the live W3 dry-run credited exactly the requested amount (evidence 2026-08-30). The simulated credit in `balanceChanges` is authoritative either way; the summary's risk line shows the configured fee.

## Return shape

Summary item 5: HF before → after, utilisation, headroom after, `availableLiquidity`, `maxBorrow` with its binding component and the borrow fee. The borrowed coin appears as a credit in `balanceChanges`.

## Side effects

Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.

After a successful `--execute` the script prints the sender's total balance of the borrowed coin (`ADDRESS_BALANCE_PROCEEDS`).
