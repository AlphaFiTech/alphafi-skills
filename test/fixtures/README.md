# Test fixtures

JSON snapshots consumed by the offline unit suite through
`loadFixture(name)` (`test/helpers/fixtures.mjs`). The set is fixed by
SPEC-ASK-007 §D1; each file is authored by the chunk that owns the code it
exercises.

| File                | Shape                                                                                                                                                                                                                                      | Authored by       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| `markets-34.json`   | `{ markets: MarketData[], coinMetadata: CoinMetadata[] }` — 34 mainnet markets + the coin metadata map from `@alphafi/alphalend-sdk` `getAllMarkets()` / `fetchCoinMetadataMap()` (Decimal fields as strings)                              | Chunk 4 (T28)     |
| `portfolio-*.json`  | `UserPortfolio` snapshots per scenario (e.g. no position, supplied only, borrowed)                                                                                                                                                         | Chunk 4 (T28/T29) |
| `pools-77.json`     | `{ recordedAt, source, pools: PoolData[], coins }` — the mainnet `getPoolsData()` snapshot from `@alphafi/alphafi-sdk` (99 labels of every strategy type, **77 of the six v1 types**; `apr` with its raw runtime keys) + the coin-info map | Chunk 5 (T35)     |
| `lst-info.json`     | stSUI `LstInfo` / fee / rate snapshot from `@alphafi/stsui-sdk`                                                                                                                                                                            | Chunk 6 (T42)     |
| `simulation-*.json` | `SimulationResult` per SPEC-ASK-002 §D6: `{ success, error?, gas: GasReport, balanceChanges[] }`                                                                                                                                           | Chunk 1 (T13a)    |

`GasReport` (SPEC-ASK-002 §D5.4): `{ referenceGasPrice, gasUsed: { computationCost, storageCost, storageRebate, nonRefundableStorageFee }, netGasMist, netGasSui, gasBudgetBuilder, gasBudget, gasMargin, maxGasSui, withinCap }`.
`BalanceChange`: `{ address, coinType, symbol, decimals, amountBase, amountHuman, isSender }`.

`keys/` is **never** committed (git-ignored): throwaway keypairs are generated
in-test by `test/helpers/keys.mjs` and live only in memory.

`simulation-*.json` set (Chunk 1, T13a): `simulation-ok.json` (stSUI mint,
178,508 MIST net / 278,508 budget), `simulation-failed.json` (verbatim Move
abort, `success: false`), `simulation-14657220.json` /
`simulation-14757220.json` (the SPEC-ASK-002 V4 budget pair: 14,657,220
simulated with builder 14,757,220, and 14,757,220 simulated with builder
14,857,220), `simulation-lending-64069780.json` (`Lending`/Navi deposit,
64,069,780 budget) and `simulation-foreign-debit.json` (two-address
`balanceChanges` for the foreign-debit refusals). Addresses are synthetic.
