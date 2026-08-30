# W7 — withdraw (`scripts/withdraw.mjs`)

## SDK entry points

- Standard pools: `sdk.withdraw(options: WithdrawOptions): Promise<Transaction>` → the strategy's withdraw on the sender's **first** receipt in the pool, `0x2::coin::send_funds` of the proceeds to the sender's address balance.
- AlphaVault (the `ALPHA` pool, `0x06a4…a6f8`) is **two-step**: `sdk.initiateWithdrawAlpha(options: WithdrawOptions)` creates a withdrawal ticket; `sdk.claimWithdrawAlpha({ ticketId, address })` claims it after its ETA. The script exposes them as the positional sub-commands `withdraw.mjs initiate <pool ref> --amount|--all` and `withdraw.mjs claim <pool ref> --ticket-id <id>`; a plain `withdraw.mjs` on the AlphaVault pool exits 2 naming both, and the sub-commands on any other pool exit 2.

## Parameters (runtime-verified)

| Param         | Type / unit                                        | Where it comes from                                                                                                                                                                                                               |
| ------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `poolId`      | object id                                          | pool ref                                                                                                                                                                                                                          |
| `address`     | sender                                             | `--address` / `SUI_ADDRESS`                                                                                                                                                                                                       |
| `amount`      | **base units, `string`** (asymmetric with deposit) | `--amount <human>` × 10^decimals of the withdrawn coin; with `--all` the receipt's full token amount (informational — `withdrawMax` decides)                                                                                      |
| `withdrawMax` | boolean, **non-optional**                          | `Boolean(--all)`; `true` uses the receipt's `xTokenBalance` directly (no rounding loss)                                                                                                                                           |
| `isAmountA`   | boolean, LP pools only                             | `--is-amount-a` / `--is-amount-b` — required for `Lp` / `AutobalanceLp` / `FungibleLp` withdrawals too (each strategy throws `isAmountA is required` without it, `fungibleLp.js` included), even with `--all`; rejected elsewhere |
| `ticketId`    | object id (`claim` only)                           | `--ticket-id`, one of the tickets in `PoolBalance.withdrawals[]`                                                                                                                                                                  |
| `coinType`    | never passed                                       | `WithdrawOptions.coinType` is never read (G-V9)                                                                                                                                                                                   |

Internally `amount` becomes xTokens — `floor` for Lending/LP, `ceil` for AlphaVault — so a partial withdraw may return a few base units less than asked; prefer `--all` for a full exit (G-V5: there is no withdraw-by-shares).

## Pre-flight guardrails

- Position read: `sdk.getUserSinglePoolBalance(address, poolId): Promise<PoolBalance | undefined>` (one fresh read) — the same per-strategy `PoolBalance` union `positions.md` §PoolBalance describes: the token amount(s) per side in human units (`Decimal`), `stakedAlphaAmount` and `withdrawals[]` (`UserWithdrawalStatus`) for AlphaVault. For Lp / AutobalanceLp / FungibleLp pools (two-leg; `FungibleLp` returns `tokenAAmount` / `tokenBAmount` too) the position amount the guardrail compares is the side named by `--is-amount-a` / `--is-amount-b` (token A = the first coin of the pool name). A zero balance — including an `undefined` answer, which is read as a zero position — ⇒ exit 5 `E_GUARD_NO_POSITION` "no position in pool <name>"; the SDK's `No receipt found` throw during the build is mapped to the same code (never exit 4).
- `position`: `amount ≤` the `PoolBalance` token amount of the withdrawn side (`E_GUARD_POSITION`); `--all` takes that amount.
- Post-simulation: status; outflow with expected debits `{}` (only the SUI gas budget may leave — any other debit refuses); foreign debit; gas cap; expected-vs-simulated on **one** credited coin — the withdrawn coin for single-asset pools, the side named by `--is-amount-a` / `--is-amount-b` for LP pools — vs `amount` (or that side's `PoolBalance` amount with `--all`) at `--max-deviation-bps` default **100**, SUI compared net of gas; the other LP side is a derived leg listed in `balanceChanges` and not compared. With `--all` the expected basis is the API-reported position amount, which for a concentrated-LP pool can lag accrued fees/rewards: the live 2026-08-30 dry-run on `BLUEFIN-ALPHA-STSUI` credited +14.3 % ALPHA over the reported amount and refused `E_GUARD_DEVIATION` at 100 bps while an amount-based withdraw matched to 0.00003 bps — pass an explicit `--max-deviation-bps` for such a `--all` after reading the refusal, never by default.

## The AlphaVault two-step flow

1. `withdraw.mjs initiate <pool ref> --amount <ALPHA>|--all` — pre-flight lists **every** pending ticket (`params.pendingTickets`: id, amount, ETA, `pending`/`claimable`) and checks `amount ≤ stakedAlphaAmount`; builds `initiateWithdrawAlpha({ poolId, address, amount, withdrawMax })`; side effect `ALPHAVAULT_TWO_STEP`. Nothing is credited yet — no expected outcome and no proceeds line.
2. Wait for the ticket's `withdrawalEtaTimestamp` (`positions.mjs` shows it; the SDK computes it from the vault's `locking_period` and the next Sunday, and flips `status` to `2` once `time_of_unlock` has passed).
3. `withdraw.mjs claim <pool ref> --ticket-id <id>` — the ticket must be one of the address's tickets (else exit 2 listing them); `params.claiming` names it and `params.otherTickets` the rest; a not-yet-claimable ticket only warns (`W_TICKET_CLAIMABLE`) and the simulation decides; builds `claimWithdrawAlpha({ ticketId, address })`; the ticket amount is the expected ALPHA credit.

## First-receipt limitation (G-V6, REQ-ASK-035)

For every non-AlphaVault pool the pinned SDK discovers the sender's receipts itself and acts on `receiptObjects[0]` only; there is no public API to enumerate or choose receipts, so a second receipt in the same pool is invisible to this script and to `positions.mjs`. The summary always carries `FIRST_RECEIPT_ONLY`. The gap is tracked as **G-V6** in the repository's `docs/sdk-gaps.md`; when the SDK exposes receipt selection the script will take a `--receipt-id`.

## Caches (REQ-ASK-048)

The SDK caches receipts and balances per address for 5 minutes. After a successful `--execute` the script calls `sdk.clearUserCaches(address)` **before** the post-execution total-balance read; every pre-flight read happens once per invocation, so a dry-run never serves a stale receipt across runs.

## Sender and hosts

The harness sets the sender before the build. Hosts: `api.alphafi.xyz`, `api.alphalend.xyz` (decimals), Sui GraphQL (receipts, pool objects); the gRPC fullnode for simulation and the balance read. No Hermes on withdraw.

## Side effects

- `ADDRESS_BALANCE_PROCEEDS` (standard withdraw and `claim`): Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.
- `FIRST_RECEIPT_ONLY` (every non-AlphaVault withdraw).
- `ALPHAVAULT_TWO_STEP` (`initiate`).

After a successful `--execute` of a standard withdraw or a `claim` the script prints the sender's total balance of the withdrawn coin.
