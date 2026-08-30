# R5 — stSUI info (`scripts/info.mjs`)

## SDK entry point

- Package `@alphafi/stsui-sdk` (pinned `2.0.3`), called **directly** — the vaults SDK package re-exports nothing from it (research G-V3). The SDK is a set of free functions over module-level singletons; there is no client object and no constructor.
- Configuration (once per process, before the first read): `setConf(network === "testnet" ? "testing" : "production")` selects the id set, `setGraphQLUrl(url)` when `SUI_GRAPHQL_URL` is set replaces the Sui GraphQL client every read goes through — 2.0.3 does not re-export that function from its package entry, so the scripts import the SDK's internal `<package root>/dist/esm/common/graphql.js` by file URL (resolve the package entry with `import.meta.resolve("@alphafi/stsui-sdk")` and take the sibling `./common/graphql.js` — the `exports` map blocks the bare subpath); `setConf`, `getConf`, `mint`, `redeem`, `getBalances`, `stSuiExchangeRate`, `fetchStSuiAPY`, `fetchStSuiAPR`, `fetchTotalSuiStaked` and `getFees` are root exports (verified live 2026-08-30: the override reaches every read and an unreachable host is reported as exit 4 naming it). There is no gRPC knob: the SDK has no write client and takes no Sui client.
- Ids: `getConf().LST_INFO` (mainnet `0x1adb343ab351458e151bc392fbf1558b3332467f23bda45ae67cd355a57fd5f5`, the `LiquidStakingInfo` shared object) and `getConf().STSUI_COIN_TYPE` (`0xd1b72982…::stsui::STSUI`, 9 decimals). Nothing has to be supplied by the user.
- Calls (all five per invocation, the id-taking ones with `ignoreCache: true`):

| Call                                                       | Returns                                     | Field            |
| ---------------------------------------------------------- | ------------------------------------------- | ---------------- |
| `stSuiExchangeRate(LST_INFO, true): Promise<string>`       | SUI per stSUI, decimal string (≈ 1.03–1.10) | `exchangeRate`   |
| `fetchStSuiAPY(days): Promise<string>`                     | percent, decimal string                     | `apyPct`         |
| `fetchStSuiAPR(days): Promise<string>`                     | percent, decimal string                     | `aprPct`         |
| `fetchTotalSuiStaked(LST_INFO, true): Promise<string>`     | human SUI (already ÷ 1e9)                   | `totalStakedSui` |
| `getFees(LST_INFO, true): Promise<FeeConfig \| undefined>` | bps as strings                              | `fees`           |

`stStuiCirculationSupply` (USD TVL — reaches `api.alphafi.xyz` for the SUI price) is **not** called: the SUI TVL satisfies the requirement and keeps that host off the runtime path.

## Return shape — `StSuiInfo` (`sections.stsui.info`)

| Field                                    | Runtime unit                                                                                  | Source                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `exchangeRate`                           | SUI per stSUI, decimal string (`(total_sui_supply − accrued_spread_fees) / lst total_supply`) | `stSuiExchangeRate`                               |
| `apyPct`, `aprPct`                       | percent, decimal strings                                                                      | `fetchStSuiAPY` / `fetchStSuiAPR`                 |
| `windowDays`                             | the `--days` value (integer ≥ 1, default 7)                                                   | flag                                              |
| `totalStakedSui`                         | human SUI                                                                                     | `fetchTotalSuiStaked`                             |
| `fees.suiMintFeeBps`                     | bps, string (mainnet `0`)                                                                     | `FeeConfig.sui_mint_fee_bps`                      |
| `fees.redeemFeeBps`                      | bps, string (mainnet `1`)                                                                     | `FeeConfig.redeem_fee_bps`                        |
| `fees.spreadFeeBps`                      | bps of staking rewards kept by the protocol, string (mainnet `1000` = 10 %)                   | `FeeConfig.spread_fee_bps`                        |
| `fees.redeemFeeDistributionComponentBps` | bps of the redeem fee distributed to stakers, string (mainnet `10000`)                        | `FeeConfig.redeem_fee_distribution_component_bps` |
| `unavailable[]`                          | names of the fields above that came back `"0"` / `"Infinity"` / `undefined` or threw          | script                                            |

Every string field is `null` when unavailable; `fees` is `null` as a whole when `getFees` returns `undefined` (the SDK's failure value) or a bps entry is missing. Individual fee values of `"0"` are real values, never sentinels.

## `"0"` means unavailable (Q-SPEC-ASK-Q)

`stSuiExchangeRate`, `fetchStSuiAPY`, `fetchStSuiAPR` and `fetchTotalSuiStaked` swallow every error and return the string `"0"` (with a `console.error` line); `getFees` returns `undefined`. The script therefore treats `"0"`, `"Infinity"`, `"NaN"`, `undefined` and a throw as **unavailable**: the field is `null`, its name goes into `unavailable`, the section is `status: "unknown"`, and the script exits 4 with `E_UPSTREAM: stsui-sdk returned "0" for <fields> — Sui GraphQL <host> (<url>)` and the captured SDK noise as `cause`. The fields that did return are still populated and printed, so a human sees the values and an agent cannot mistake the run for a healthy one. A rate of exactly `0` cannot occur on a live LST (the stSUI supply is non-zero), so nothing real is lost by the rule.

## APR/APY window semantics (`--days`)

`fetchStSuiAPR(days)` is a **trailing window ending now**: the SDK queries the `EpochChangedEvent`s of the stSUI package between `now − (days + 1) × 24 h` and now (newest first), computes for each consecutive pair the annualised change of the SUI-per-stSUI ratio (`(new − old) / old × 365 × 100`) and averages it over the most recent `min(events, days + 1) − 1` pairs — i.e. the last `days` epoch-to-epoch changes, one per ~24 h mainnet epoch. `fetchStSuiAPY(days)` compounds that APR daily (`100 × ((1 + apr / 100 / 365)^365 − 1)`). `days = 0` or fewer than two events in the window yields `"0"` (reported as unavailable); the script rejects `--days 0` as a usage error before any read. Research probe (2026-08-30): rate `1.03710826…`, APY(7) `1.23 %`, total staked `8,771,355.29 SUI`, fees `{ 0, 1, 1000, 10000 }`.

## Caches

`getLstInfo` caches the LST object for 60 s under the constant key `"lsInfo"` regardless of the id passed; every id-taking read here passes `ignoreCache: true`, so each invocation sees fresh state (the write pre-flights rely on the same rule).

## Testnet (research G-S1)

`SUI_NETWORK=testnet` applies `setConf("testing")` (testnet `LST_INFO`, package ids, `STSUI_COIN_TYPE = 0x3405…::st_sui::ST_SUI`) and `graphql.testnet.sui.io`. It is **unverified best-effort**: the SDK's `coins` table (used by `getBalances`) is keyed on the mainnet stSUI coin type and does not follow `setConf`, so `balances.mjs` reports `0` stSUI on testnet, and no testnet probe was run during research. The scripts add `W_TESTNET_BEST_EFFORT` to the envelope.

## Hosts touched

Sui GraphQL (`graphql.mainnet.sui.io` or `SUI_GRAPHQL_URL`) for the LST object and the epoch-change events. No gRPC call, no `api.alphafi.xyz`, no key.

## Side effects

None (read-only).
