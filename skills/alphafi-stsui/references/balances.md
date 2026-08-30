# R1 — stSUI balances (`scripts/balances.mjs`)

## SDK entry point

- Package `@alphafi/stsui-sdk` `2.0.3`, configured as in `info.md` (`setConf`, `setGraphQLUrl`).
- Call: `getBalances(owner: string, tokenNames: string[]): Promise<{ tokenName: string; balance: string }[]>` (`src/balance.ts`) with `tokenNames = ["STSUI", "SUI"]`. It pages the owner's balances over Sui GraphQL (`address.balances`, address balance + coin objects together) and keeps the coin types listed in the SDK's `coins` table for those names.
- Plus `stSuiExchangeRate(LST_INFO, true)` for the value in SUI (same rule as `info.md`).
- Ids: none — the owner address (`--address` / `SUI_ADDRESS`, required) is the only input.

## Parameters and units

| Parameter / value        | Runtime unit                                                                    |
| ------------------------ | ------------------------------------------------------------------------------- |
| `owner`                  | Sui address (normalised)                                                        |
| `tokenNames`             | the SDK's coin **names** (`"STSUI"`, `"SUI"`), not coin types                   |
| `balance` (returned)     | **base-unit string** (`totalBalance` of the GraphQL balance: MIST / stSUI base) |
| a coin with zero balance | **no row** — the SDK filters the owner's balance list; absence means 0          |

## Return shape — `StSuiBalances` (`sections.stsuiBalances.items`)

| Field               | Runtime unit                                                                          |
| ------------------- | ------------------------------------------------------------------------------------- |
| `stsui.amountBase`  | stSUI base units (9 decimals), string                                                 |
| `stsui.amountHuman` | stSUI, decimal string                                                                 |
| `stsui.valueInSui`  | `amountHuman × exchangeRate` SUI, decimal string; `null` when the rate is unavailable |
| `sui.amountBase`    | MIST, string                                                                          |
| `sui.amountHuman`   | SUI, decimal string                                                                   |

## SDK gap — `getBalances` returns `[]` for every owner (2.0.3 vs the current Sui GraphQL schema)

Verified live on 2026-08-30: the SDK's `getAllBalancesForOwner` query selects `Balance.coinObjectCount`, a field the mainnet GraphQL schema no longer exposes; the server answers `GRAPHQL_VALIDATION_FAILED`, the SDK reads `res.data?.address?.balances` (absent) and returns `[]` without throwing — for an address holding 640 SUI as much as for an empty one. Two further mismatches remain even with a corrected query: GraphQL reports coin types in long form (`0x000…2::sui::SUI`) while the SDK's `coins.SUI.type` is `0x2::sui::SUI`, so a SUI row can never match; and the SDK's table keys stSUI on the mainnet type only (G-S1). The scripts therefore treat a missing row as zero **only after gRPC `core.getBalance` (address balance + coin objects, the same total the post-execution line uses) confirms it**: a non-zero gRPC total is used instead and `W_SDK_BALANCE_ROW_MISSING` names the coin; a present SDK row is used as-is; a gRPC failure is unknown (exit 4). `unstake.mjs` applies the same rule to its stSUI pre-flight, which would otherwise refuse every redeem. Recorded for `docs/sdk-gaps.md` (Q-IMPL-ASK-105).

## Unknown vs empty

- A missing row is `0` once gRPC confirms it — `status: "empty"` when both balances are zero, `"ok"` otherwise, exit 0 (the SDK omits zero balances; that is empty, not unknown).
- `getBalances` throwing or returning a non-array ⇒ `status: "unknown"` with the cause naming Sui GraphQL, exit 4 — never a silent zero.
- An unavailable exchange rate (`"0"`) keeps the amounts, sets `valueInSui: null`, marks the section `unknown` and exits 4 naming `exchangeRate` — the amounts are trustworthy, the valuation is not.

## Composing the portfolio view

The R1 recipe in `../alphafi-sui-setup/SKILL.md` runs this script next to the alphalend and vaults positions scripts and merges the sections under `stsui`; a `status: "unknown"` section is reported as unknown, never as zero.

## Hosts touched

Sui GraphQL (`graphql.mainnet.sui.io` or `SUI_GRAPHQL_URL`) for `getBalances` and the exchange rate, plus one gRPC `core.getBalance` per coin the SDK returns no row for (the cross-check above — at 2.0.3 that is both coins, so expect two gRPC reads). No key.

## Testnet

`getBalances` keys its coin table on the **mainnet** stSUI type even after `setConf("testing")` (G-S1), so on testnet the stSUI row is never found and reports `0`. Best-effort only; `W_TESTNET_BEST_EFFORT` is added to the envelope.

## Side effects

None (read-only).
