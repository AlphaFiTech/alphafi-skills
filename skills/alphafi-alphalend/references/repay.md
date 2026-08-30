# W4 — repay (`scripts/repay.mjs`)

## SDK entry point

`client.repay(params: RepayParams): Promise<Transaction | undefined>` → `alpha_lending::repay<T>`; any remainder is sent back with `0x2::coin::send_funds`. `undefined` ⇒ exit 4.

## Parameters (runtime-verified)

| Param           | Type / unit              | Where it comes from                                                                       |
| --------------- | ------------------------ | ----------------------------------------------------------------------------------------- |
| `marketId`      | numeric **string**       | market ref                                                                                |
| `amount`        | **base units**, `bigint` | `--amount <human>` × 10^decimals, or `--all` = `ceil(debt × 10^decimals × 1.001)` (below) |
| `coinType`      | the market's coin type   | market ref                                                                                |
| `positionCapId` | **required** object id   | oldest cap or `--position-cap-id`                                                         |
| `address`       | sender                   | `--address` / `SUI_ADDRESS`                                                               |

There is **no repay-all sentinel** in the SDK (G-A5; `MAX_U64` is documented for withdraw only). `--all` reads `borrowedAmounts[Number(marketId)]` (human units) from the fresh portfolio and overshoots by **10 bps** (`× 1.001`, rounded up) to cover interest accrued between the read and the execution; the excess is refunded. Example: a debt of `12.345678` USDC (6 decimals) ⇒ `amount = ceil(12,345,678 × 1.001) = 12,358,024` base units.

## Sender and hosts

The SDK sets the sender while sourcing the coin; the harness sets it anyway. No AlphaFi HTTP host during the build; the pre-flight reads use `api.alphalend.xyz` and gRPC `getBalance`.

## Pre-flight guardrails

- a position must exist;
- `debt` (with `--all`): something must be borrowed in the market;
- `balance`: `amount ≤ balance` (minus the `--max-gas` headroom when repaying SUI) — with `--all` an insufficient wallet is `E_GUARD_BALANCE` naming the shortfall; pass an explicit smaller `--amount` instead;
- `hf_after` (info): `HF_after_repay = LT / (BLU − repaidUsd × borrowWeight)` is **shown and never aborts** (repaying only improves the position; a projection that clears the debt shows `∞ / no debt`).

Post-simulation: status, outflow (expected debit = the amount; the refund is a credit), foreign debit, gas cap.

## Side effects

`REPAY_REFUND` — "Any over-payment is refunded to your address balance." — and the address-balance note for that refund:

Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.
