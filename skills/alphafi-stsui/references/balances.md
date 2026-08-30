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

## Unknown vs empty

- A missing row is `0` — `status: "empty"` when both balances are zero, `"ok"` otherwise, exit 0 (the SDK omits zero balances; that is empty, not unknown).
- `getBalances` throwing or returning a non-array ⇒ `status: "unknown"` with the cause naming Sui GraphQL, exit 4 — never a silent zero.
- An unavailable exchange rate (`"0"`) keeps the amounts, sets `valueInSui: null`, marks the section `unknown` and exits 4 naming `exchangeRate` — the amounts are trustworthy, the valuation is not.

## Composing the portfolio view

The R1 recipe in `../alphafi-sui-setup/SKILL.md` runs this script next to the alphalend and vaults positions scripts and merges the sections under `stsui`; a `status: "unknown"` section is reported as unknown, never as zero.

## Hosts touched

Sui GraphQL only (`graphql.mainnet.sui.io` or `SUI_GRAPHQL_URL`). No gRPC call, no key.

## Testnet

`getBalances` keys its coin table on the **mainnet** stSUI type even after `setConf("testing")` (G-S1), so on testnet the stSUI row is never found and reports `0`. Best-effort only; `W_TESTNET_BEST_EFFORT` is added to the envelope.

## Side effects

None (read-only).
