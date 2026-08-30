# Units and types — runtime truth vs SDK doc comments

`@alphafi/stsui-sdk` 2.0.3 mixes base-unit strings (writes) with human and percent strings (reads), answers `"0"` on failure, and has two composable builders whose parameter order differs. The scripts and these references follow the **runtime** behaviour verified against the SDK source and the live mainnet probe (RS-alphafi-skills-001); never rescale a value on the strength of a doc comment.

| Function / field                                                   | Runtime truth                                                                                                     | SDK doc / type says                |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `mint(lstInfo, lstCoinType, sui_amount, address)` `sui_amount`     | **MIST, base-unit string** (`BigInt(sui_amount)` inside — `"1.5"` throws)                                         | `string`                           |
| `redeem(lstInfo, lstCoinType, stSuiAmount, address)` `stSuiAmount` | **stSUI base units (9 decimals), string** (`BigInt` inside)                                                       | `string`                           |
| `stSuiExchangeRate(lstInfoId, ignoreCache)`                        | SUI per stSUI, decimal string; **`"0"` = failure**, not a zero rate                                               | `Promise<string>`                  |
| `fetchStSuiAPY(days)`, `fetchStSuiAPR(days)`                       | **percent**, decimal strings, trailing window of the last `days` epoch changes; **`"0"` = failure or `days = 0`** | `Promise<string>`                  |
| `fetchTotalSuiStaked(lstInfoId, ignoreCache)`                      | **human SUI** (already divided by 1e9), decimal string; `"0"` = failure                                           | `Promise<string>`                  |
| `getFees(lstInfoId, ignoreCache)`                                  | `FeeConfig` with every bps field as a **string**; `undefined` = failure                                           | `Promise<FeeConfig \| undefined>`  |
| `getBalances(owner, ["STSUI", "SUI"])` `balance`                   | **base-unit strings**; a coin with a zero balance has **no row**                                                  | `{ tokenName, balance: string }[]` |
| `mintTx(sui_amount, txb, address).amountOut`                       | `amount / rate`, **fee-exclusive** estimate (unused by the scripts)                                               | "amount out"                       |
| `redeemTx(stSuiAmount, txb, { address }).amountOut`                | `amount × rate`, **fee-exclusive** estimate (unused)                                                              | "amount out"                       |
| `coins.STSUI.type` (the `getBalances` coin table)                  | the **mainnet** stSUI type, does **not** follow `setConf("testing")` (G-S1)                                       | —                                  |
| `getLstInfo` cache                                                 | 60 s under the constant key `"lsInfo"` regardless of the id — pass `ignoreCache: true`                            | per-id cache implied               |
| `stStuiCirculationSupply`                                          | USD TVL that reaches `api.alphafi.xyz` (SUI price) — not called by the scripts                                    | —                                  |
| `fetchAPY()`                                                       | an **empty stub** (`() => {}`), never call it                                                                     | exported function                  |

## `"0"` on failure

The read helpers wrap every error in `try/catch`, log with `console.error` and return the string `"0"` (`getFees`: `undefined`). The scripts classify `"0"`, `"Infinity"`, `"NaN"`, `undefined` and a throw as **unavailable** (`null` + the field name in `unavailable`, section `unknown`, exit 4) and never print them as a value of zero.

## Parameter-order traps (the composable builders)

- `mint(lstInfo, lstCoinType, amount, address)` and `redeem(lstInfo, lstCoinType, amount, address)` — the same order; both set the sender.
- `mintTx(sui_amount, txb | undefined, address)` takes a **bare address** as the third argument, `redeemTx(stSuiAmount, txb | undefined, { address })` takes an **options object** — swapping them throws at build time. Both call `setSenderIfNotSet` and return `{ tx, coinOut, amountOut }` with a fee-exclusive `amountOut`. The scripts use only `mint` / `redeem`.

## Coin types and decimals

stSUI: `0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI`, **9 decimals** (`coins.STSUI.expo = 9`). SUI: `0x2::sui::SUI`, 9 decimals. gRPC balance changes report the long form (`0x000…2::sui::SUI`); the scripts key their coin maps by both forms.

## Amounts on the command line

`--amount` is always in human units with at most 9 fractional digits (more ⇒ exit 2 naming the coin's decimals); the action line of every summary shows `<human> <SYMBOL> (<base> base units)`. Balance changes, the stSUI balance and the post-execution total balance are rendered the same way.
