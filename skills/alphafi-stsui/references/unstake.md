# W9 — unstake stSUI for SUI, instant path (`scripts/unstake.mjs`)

## SDK entry point

- Package `@alphafi/stsui-sdk` `2.0.3`, function `redeem(lstInfo: string, lstCoinType: string, stSuiAmount: string, address: string): Promise<Transaction>` (`src/stSui/redeem.ts`).
- The script calls `redeem(getConf().LST_INFO, getConf().STSUI_COIN_TYPE, amountBase, sender)`.
- What the builder does: `txb.coin({ type: STSUI, balance: BigInt(stSuiAmount) })` (resolved at build time from the sender's stSUI address balance + coin objects), `liquid_staking::redeem<STSUI>(lstInfo, coin, 0x5)`, then `0x2::coin::send_funds` of the returned SUI to `address` (address balance), and `txb.setSender(address)`.

## The path is instant

There is **one** unstake path in this SDK: `redeem` returns the SUI in the **same transaction** from the protocol's liquid reserve. No withdrawal ticket, no epoch wait, no ETA, nothing to claim later — the summary's `params.path` says so. The redeem fee (`redeem_fee_bps`, live 1 bps) is deducted from the proceeds. The SDK cannot observe the reserve (research G-S2): if it cannot cover the redeem, the **dry-run simulation fails** (exit 6 `E_SIM_FAILED` with the Move error verbatim) — that simulation is the only guard, which is why `--execute` always re-runs it after the confirmation wait.

## Parameters and units

| Parameter     | Runtime unit                                                                                           | Note                                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lstInfo`     | object id (`getConf().LST_INFO`)                                                                       | supplied by the script                                                                                                                                  |
| `lstCoinType` | `getConf().STSUI_COIN_TYPE`                                                                            | supplied by the script                                                                                                                                  |
| `stSuiAmount` | **stSUI base units as a string** (9 decimals) — `"1000000000"` for 1 stSUI; `"1.5"` throws in `BigInt` | `--amount` is human stSUI; `--all` = the full stSUI balance (`getBalances`, gRPC-confirmed per §Pre-flight step 2 — at 2.0.3 it always comes from gRPC) |
| `address`     | the sender                                                                                             | set as the transaction sender by the SDK                                                                                                                |

## Pre-flight (SPEC-ASK-003 §D8, §D9)

1. Fresh `stSuiExchangeRate(LST_INFO, true)` and `getFees(LST_INFO, true)` — unavailable ⇒ exit 4 `E_UPSTREAM`, nothing built.
2. stSUI balance via `getBalances(sender, ["STSUI", "SUI"])` — a missing row counts as 0 only after gRPC `core.getBalance` confirms it (at 2.0.3 the SDK returns no rows at all against the current Sui GraphQL schema; `W_SDK_BALANCE_ROW_MISSING` says when the gRPC total was used — see `balances.md`). `--all` sets the amount to that balance. `amount ≤ balance` and `amount > 0`, else exit 5 `E_GUARD_BALANCE: insufficient stSUI: have <x>, need <y>` with **no** build, simulation or network write.
3. The SDK's own client-side pre-flight — `coinWithBalance` throws `Insufficient balance of …::stsui::STSUI for owner … Required: <n>` when the sender's stSUI cannot cover the amount (it can surface from the builder or from the first `tx.build()`) — is mapped to the **same** exit 5 message; any other build failure is exit 4 naming Sui GraphQL.
4. `params.exchangeRate`, `params.redeemFeeBps`, `params.stsuiBalance` echo the inputs; `params.path` carries the instant-path statement.

## Expected outcome and guardrails

- Expected debits: `{ stSUI: amount }` at 10 bps plus the SUI gas budget at 10 bps; any other debit refuses.
- Expected outcome (item 6): `expectedSui = amount × exchangeRate × (1 − redeemFeeBps / 10 000)` in MIST, `feeBps = redeemFeeBps`, compared with the sender's SUI change **plus `netGasMist`** — gas is netted out because the proceeds and the gas debit land on the same coin, so the raw delta would understate the proceeds by the gas amount (≈ 0.0002 SUI, 2 bps on a 1 SUI redeem). Default `--max-deviation-bps` **10**. Example: 1 stSUI at rate 1.0371, fee 1 bps ⇒ 1.03699629 SUI expected.
- `status`, `gas_cap`, `foreign_debit` as for every write.

## Return / summary / post-execution

The dry-run summary shows the stSUI debit, the SUI credit (net of gas in the balance changes), gas, the expected-vs-simulated line and the side effect `ADDRESS_BALANCE_PROCEEDS`. After `--execute` the script reads the sender's total SUI balance over gRPC and prints:

Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.

followed by `Total SUI balance now: <human> SUI (<base> base units)`.

## Hosts touched during build

Sui GraphQL only (LST object, the sender's balances); simulation and execution use the gRPC fullnode. No `api.alphafi.xyz`.

## Side effects

- `ADDRESS_BALANCE_PROCEEDS` — the SUI is credited to the address balance, not as a new coin object.
- Instant: nothing is left pending; there is no ticket to claim and no second script to run.

## "SDK doc comment disagrees"

- `redeemTx(amount, txb, { address })` (the composable variant, unused here) reports `amountOut = amount × rate` **without** the redeem fee and takes `{ address }` as an options object where `mintTx` takes a bare `address` — see `units-and-types.md`.
- No Move abort code for an exhausted reserve has been catalogued yet; the status line shows the abort verbatim (SPEC-ASK-006 Open Question 1).
