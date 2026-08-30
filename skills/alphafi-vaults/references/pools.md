# R4 — vault pools (`scripts/pools.mjs`)

## SDK entry point

- Package `@alphafi/alphafi-sdk` (pinned `2.2.0`), class `AlphaFiSDK` plus the root-exported `StrategyContext`.
- Construction (once per process): `new AlphaFiSDK({ network, graphqlUrl?, apiBaseUrl?, grpcUrl })` and `new StrategyContext(network, graphqlUrl?, apiBaseUrl?)` — `graphqlUrl` comes from `SUI_GRAPHQL_URL`, `apiBaseUrl` from `ALPHAFI_API_URL` (honoured at 2.2.0); `grpcUrl` / `grpcToken` are passed but **inert** until 2.3.0 (see the setup skill's `sdk-knobs.md`). The SDK takes **no** Sui client.
- Calls: `sdk.getPoolsData(V1_TYPES): Promise<Map<poolId, PoolData>>` with `V1_TYPES = ["Lending", "Lp", "AutobalanceLp", "AlphaVault", "FungibleLending", "FungibleLp"]` (or the `--type` subset); `strategyContext.getPoolIdByPoolName(name): Promise<string | undefined>` for `--pool-name`; `strategyContext.getPoolLabel(poolId)` only to explain a non-v1 id; `strategyContext.coinInfoProvider.getAllCoins()` for symbols and decimals (one `api.alphalend.xyz` GraphQL call, cached in-process).
- `getPoolsData` fetches `${apiBaseUrl}/public/config` (pool labels, incl. `strategyType`) and `/public/apr` and reads every pool object over Sui GraphQL. A throw or `undefined` is `status: "unknown"` naming `api.alphafi.xyz` and exit 4 — never an empty list. An empty map is a genuine `empty`.

## Ids and how to get them

`poolId` is the pool's Sui object id. There is no `sdk.getPoolIdByName()` (G-V2): the script resolves `--pool-name` through `StrategyContext.getPoolIdByPoolName` (exact match), then case-insensitively over the v1 list with a `W_POOL_NAME_CASE` warning; `--pool-id` is verified against the v1 list. An id or name that only exists as a non-v1 label (`Looping`, `SingleAssetLooping`, `Lyf`, `Slush*`) exits 2 "not a v1 pool type (<type>)"; unknown exits 2. Every write script takes the same pool ref. Mainnet on 2026-08-30: 99 labels, 77 of them v1 (43 `Lp`, 17 `Lending`, 13 `AutobalanceLp`, 2 `FungibleLending`, 1 `FungibleLp`, 1 `AlphaVault` — `ALPHA`, `0x06a4…a6f8`); `CETUS-SUI` → `0xa87297a4…c21264`.

## Return shape — `PoolRow`

| Field                                  | Runtime unit                                                                                                                                                                                 | Source                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `poolId`, `poolName`, `strategyType`   | strings; `strategyType` is one of the six v1 values                                                                                                                                          | `PoolData`                                            |
| `coinType` / `coinAType` + `coinBType` | **long-form** coin types (`0x000…2::sui::SUI`); single-asset pools carry `coinType`, LP pools the A/B pair                                                                                   | `PoolData` (union by pool kind)                       |
| `apr.baseApr`, `apr.alphaMiningApr`    | percent, decimal strings (`null` at runtime ⇒ `"0"`)                                                                                                                                         | `PoolData.apr` raw keys `base_apr`/`alpha_mining_apr` |
| `apr.apy`                              | percent, **numeric string** coerced from the runtime string (`"0"` for most pools while the APR service is stale); non-numeric ⇒ `"unknown"`                                                 | raw key `apy` (typed `Decimal` — wrong)               |
| `apr.lastAutocompounded`               | **ISO timestamp** coerced from the runtime string; unparsable ⇒ `"unknown"`                                                                                                                  | raw key `last_autocompounded` (typed `Date` — wrong)  |
| `tvl.alphafiHuman`, `tvl.parentHuman`  | human units with symbols (`"0 CETUS + 1485.98 SUI"` for LP, `"10445.19 USDC"` for single-asset)                                                                                              | `PoolData.tvl.alphafi/parent` (`tokenAmount[A/B]`)    |
| `tvl.alphafiUsd`, `tvl.parentUsd`      | USD, decimal strings                                                                                                                                                                         | `usdValue`                                            |
| `warnings[]`                           | `W_LOW_TVL: …` when `tvl.alphafiUsd < 10000`, `W_APY_IMPLAUSIBLE: …` when `apy ≤ 0` or `> 1000` (the SPEC-ASK-003 §D8.4 thresholds; the same checks run as warn guardrails on every deposit) | script                                                |
| `currentLPPoolPrice`, `positionRange`  | LP pools only; decimal string / `{ lowerPrice, upperPrice }`                                                                                                                                 | `PoolData`                                            |

### "SDK doc comment disagrees" callouts

- **G-V10** — `PoolData.apr` is typed `{ baseApr, alphaMiningApr, apy: Decimal, lastAutocompounded: Date }` but at 2.2.0 the object is the raw `/public/apr` JSON: keys `base_apr`, `alpha_mining_apr`, `staking_apr`, `apy`, `last_autocompounded`, all **strings** (`alpha_mining_apr` may be `null`). The script reads both key forms so a future SDK fix needs no change. `poolLabel.isActive` is **not** on `PoolData`: retired pools list with stale APY — read the warnings.
- **G-V1** — `PoolData`, `AprData`, `TvlData`, `StrategyType` are not exported from the package entry; the script uses plain objects (`units-and-types.md`).

## Knobs at 2.2.0

`graphqlUrl` and `apiBaseUrl` are honoured; `grpcUrl`/`grpcToken` are accepted and ignored until 2.3.0 — `SUI_RPC_URL` governs only the script's own gRPC client (`sdk-knobs.md` in the setup skill).

## Hosts touched

`api.alphafi.xyz` (`/public/config`, `/public/apr` — mandatory), `api.alphalend.xyz` (coin symbols/decimals via the nested alphalend GraphQL), Sui GraphQL (`graphql.mainnet.sui.io` or `SUI_GRAPHQL_URL`, pool objects). No gRPC call and no key.

## Side effects

None (read-only).
