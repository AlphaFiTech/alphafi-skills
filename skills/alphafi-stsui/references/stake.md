# W8 — stake SUI for stSUI (`scripts/stake.mjs`)

## SDK entry point

- Package `@alphafi/stsui-sdk` `2.0.3`, function `mint(lstInfo: string, lstCoinType: string, sui_amount: string, address: string): Promise<Transaction>` (`src/stSui/mint.ts`).
- The script calls `mint(getConf().LST_INFO, getConf().STSUI_COIN_TYPE, amountBase, sender)`.
- What the builder does: `txb.coin({ type: SUI, balance: BigInt(sui_amount) })` (a `coinWithBalance` intent resolved at build time against the sender's SUI — address balance and coin objects, **split from the gas coin**), `liquid_staking::mint<STSUI>(lstInfo, 0x5, coin)`, then `0x2::coin::send_funds` of the minted stSUI to `address` (address balance, not a `Coin` object), and `txb.setSender(address)`.

## Parameters and units

| Parameter     | Runtime unit                                                                               | Note                                                                 |
| ------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `lstInfo`     | object id (`getConf().LST_INFO`)                                                           | supplied by the script                                               |
| `lstCoinType` | `getConf().STSUI_COIN_TYPE`                                                                | supplied by the script                                               |
| `sui_amount`  | **MIST as a base-unit string** — `"10000000"` for 0.01 SUI; `"1.5"` throws inside `BigInt` | `--amount` is human SUI, converted once at the boundary (9 decimals) |
| `address`     | the sender (`--address` / `SUI_ADDRESS`, or the key-derived address under `--execute`)     | the SDK sets it as the transaction sender                            |

Minimum: the contract accepts stakes from `MIN_SUI_STAKE_AMOUNT = 3` MIST (an SDK constant); nothing below that is practical and the simulation decides.

## Pre-flight (SPEC-ASK-003 §D8, §D9)

1. Fresh `stSuiExchangeRate(LST_INFO, true)` and `getFees(LST_INFO, true)` — an unavailable rate or fee is exit 4 `E_UPSTREAM` naming the field and the GraphQL host; nothing is built.
2. SUI balance over gRPC `core.getBalance` (address balance + coin objects): `amount ≤ balance − --max-gas` (default headroom 0.1 SUI), else exit 5 `E_GUARD_BALANCE` naming the shortfall. The headroom exists because the SUI is split from the gas coin — the sender needs amount **plus** gas.
3. `params.exchangeRate` and `params.suiMintFeeBps` echo the inputs of the expectation.

## Expected outcome and guardrails

- Expected debits: `{ SUI: amount }` plus the gas budget, each at 10 bps (SPEC-ASK-003 §D4); any other debit refuses.
- Expected outcome (item 6): `expectedStSui = amount / exchangeRate × (1 − suiMintFeeBps / 10 000)` in stSUI base units, `feeBps = suiMintFeeBps`, compared with the sender's stSUI credit in the simulation's `balanceChanges` at `--max-deviation-bps` default **10**. Live data point (research): 10,000,000 MIST at rate 1.0371082632627794905 → formula 9,642,194.89, minted 9,642,194 (base-unit floor) — ≈ 0.001 bps.
- `status`, `gas_cap`, `foreign_debit` as for every write.

## Return / summary

The dry-run summary shows the SUI debit (amount + gas) and the stSUI credit in human units, gas, the expected-vs-simulated line, and the side effect `SUI_FROM_GAS_COIN` — "SUI is split from the gas coin: the sender needs amount + gas." The minted stSUI is credited to the address balance via `send_funds`.

## Hosts touched during build

Sui GraphQL only (the LST object for the rate/fees and the SDK's config); simulation and the balance read use the gRPC fullnode. No `api.alphafi.xyz`.

## Side effects

- `SUI_FROM_GAS_COIN` — the SUI is taken from the gas coin; keep amount + gas available.
- The stSUI lands in the address balance (`send_funds`), not as a new `Coin` object — read it with `balances.mjs` or gRPC `getBalance`, not by enumerating coin objects.

## "SDK doc comment disagrees"

- `mintTx(sui_amount, txb, address)` (the composable variant, unused here) returns `amountOut = amount / rate` **without** the mint fee; its parameter order differs from `redeemTx(amount, txb, { address })` — see `units-and-types.md`.

This sentence was added by the synthetic version-gate pull request and is never merged.
