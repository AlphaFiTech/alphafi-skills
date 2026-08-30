# Units and types — runtime truth vs SDK doc comments

The `@alphafi/alphalend-sdk` 4.1.0 doc comments are wrong about units in several places (research gaps G-A2, G-A3). The scripts and these references follow the **runtime** behaviour verified against live mainnet reads and the SDK source; never rescale a value on the strength of a doc comment.

| Field                                                                                            | Runtime truth                                                                                 | SDK doc says   |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------- |
| `MarketData.totalSupply/totalBorrow/availableLiquidity/allowedDepositAmount/allowedBorrowAmount` | human units                                                                                   | base (wrong)   |
| `UserPortfolio.suppliedAmounts/borrowedAmounts`                                                  | human units, `Map<number, Decimal>`                                                           | base (wrong)   |
| `ltv`, `liquidationThreshold` (MarketData)                                                       | percent (85, 90)                                                                              | 0–1 (wrong)    |
| `UserPortfolio.liquidationThreshold`, `borrowLimitUsed`, `safeBorrowLimit`                       | USD amounts                                                                                   | ratios (wrong) |
| `MarketData.borrowWeight`                                                                        | already `/1e18` (≈ 1.0)                                                                       | —              |
| `marketId`                                                                                       | string on `MarketData` + write params; number on `getMarketDataFromId` and portfolio map keys | —              |
| write `amount`                                                                                   | base `bigint`                                                                                 | —              |
| `decimalDigit`                                                                                   | decimals exponent (9 for SUI)                                                                 | —              |

Further runtime facts:

| Field                                                                       | Runtime truth                                                                                        | SDK doc says           |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------- |
| `supplyApr.interestApr`, `stakingApr`, `rewards[].rewardApr`, `borrowApr.*` | **percent** (2.57 = 2.57 %)                                                                          | "as a decimal" (wrong) |
| `MarketData.utilizationRate`                                                | ratio 0–1                                                                                            | 0–1                    |
| `MarketData.borrowFee`                                                      | percent (`borrowFeeBps / 100`)                                                                       | "decimal percentage"   |
| `MarketData.price`                                                          | USD per human unit                                                                                   | USD                    |
| `UserPortfolio.rewardsToClaim[].rewardAmount`                               | human units                                                                                          | —                      |
| `getUserPositionCapIds()`                                                   | `(string \| undefined)[] \| undefined` — oldest first; `undefined` = upstream failure, `[]` = no cap | —                      |

## The `marketId` string/number asymmetry

`MarketData.marketId` and every write parameter (`SupplyParams`, `WithdrawParams`, `BorrowParams`, `RepayParams`) carry a numeric **string** (`"1"`), while `getMarketDataFromId(marketId: number)` takes a **number** and `UserPortfolio.suppliedAmounts` / `borrowedAmounts` are `Map<number, Decimal>`. The scripts keep `marketId` a string everywhere and convert with `Number(marketId)` only at the two boundaries (indexing the portfolio maps; `getMarketDataFromId`, which they do not call) — never compare across the two representations with `===`.

## "SDK doc comment disagrees" callouts

- **G-A2** — `UserPortfolio.borrowLimitUsed` is documented as "percentage of the borrow limit … (0.0 to 1.0)" and `liquidationThreshold` as a threshold; both are **USD sums** (weighted debt and the liquidation value). The health factor is their ratio; there is no SDK method for it.
- **G-A3** — `MarketData.totalSupply`, `totalBorrow`, `availableLiquidity`, `allowedBorrowAmount`, `allowedDepositAmount` are documented "in base units" but are **human** units; `ltv` / `liquidationThreshold` are documented "0.0 to 1.0" but are **percent**; `suppliedAmounts` / `borrowedAmounts` are documented in base units but are human. APR fields are documented "as a decimal" but are **percent**.

## Amounts on the command line

`--amount` is always in human units with at most `decimals` fractional digits (more ⇒ exit 2 naming the coin's decimals); the action line of every summary shows `<human> <SYMBOL> (<base> base units)`. Balance changes and the post-execution total balance are rendered the same way.
