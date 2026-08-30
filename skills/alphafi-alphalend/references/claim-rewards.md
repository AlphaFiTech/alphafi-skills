# W5 — claim rewards (`scripts/claim-rewards.mjs`)

## SDK entry point

`client.claimRewards(params: ClaimRewardsParams): Promise<Transaction>` → per (market, reward coin) `collect_reward` / `collect_reward_and_deposit`. The build is read-heavy (the position and every reward market over Sui GraphQL, ≈ 2 s) — the script prints a progress line.

## Parameters (runtime-verified)

| Param                  | Type      | Where it comes from                                                                                     |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------- |
| `positionCapId`        | object id | oldest cap or `--position-cap-id` (a position must exist)                                               |
| `address`              | sender    | `--address` / `SUI_ADDRESS`                                                                             |
| `claimAndDepositAlpha` | boolean   | `--claim-and-deposit-alpha` (default `false`): re-supply the ALPHA rewards into the position            |
| `claimAndDepositAll`   | boolean   | `--claim-and-deposit-all` (default `false`): re-supply every reward except ALPHA (SUI rewards as stSUI) |

The deprecated `claimAlpha` / `claimAll` are **never** passed. Defaults (both false) = claim everything to the address balance.

## Sender and hosts

Sender not set by the SDK (G-A7) — set by the harness before build. Sui GraphQL only during the build (no Lazer); the pre-flight reads use `api.alphalend.xyz`.

## Pre-flight

Prints `rewardsToClaim` (`amount SYMBOL, …`, human units) and `rewardsToClaimUsd` from the fresh portfolio. No guardrail beyond cap selection; post-simulation: status, outflow with expected debits `{}` (gas only), foreign debit, gas cap.

## Side effects

- `STSUI_MINT_FROM_REWARDS` — on mainnet, SUI rewards ≥ 3 MIST (`MIN_SUI_STAKE_AMOUNT = 3n`) are minted to stSUI, and re-supplied to the stSUI market when `--claim-and-deposit-all`; below that they are sent as-is.
- Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.

After a successful `--execute` the script prints the sender's total balance of the first reward coin (`ADDRESS_BALANCE_PROCEEDS`).
