# Live evidence — health-factor cross-check (SPEC-ASK-007 §D6 item 2; SPEC-ASK-003 §D6.3, Q-SPEC-ASK-I; T62)

Read-only, no key, 2026-08-30 12:48–12:50 UTC, working tree `1593783`.

## Method

Our value is `HealthFactorReport.hf` from `node skills/alphafi-alphalend/scripts/health.mjs --address <addr> --json` (derived client-side from the SDK `UserPortfolio` as `liquidationThreshold / borrowLimitUsed`, SPEC-ASK-003 §D6.1). The on-chain reference is the latest `PositionUpdateEvent` the protocol emits for the same position (`alpha_lending::position::PositionUpdateEvent`, emitted wrapped as `<pkg>::events::Event<…PositionUpdateEvent>` with `pkg = 0xd631cd66138909636fc3f73ed75820d0c5b76332d1644608ed1c85ea2b8219b4`, the introducing package): `HF_onchain = liquidation_value / weighted_spot_total_loan_usd` (both `Number` at 1e18 scale) — the exact pair `is_position_liquidatable` compares (`position.move:813`, research RQ4 finding 6). The public `api.alphalend.xyz/public/graphql` schema exposes only `coinInfo` (introspected), so no UI/API value was available; the AlphaLend UI shows only a connected wallet's own position.

Probe (throwaway, read-only; queries the events by type + sender over Sui GraphQL, maps the PositionCap to its `position_id` over gRPC `getObject`, runs `health.mjs`, and prints both values with their timestamps):

```
node docs/evidence/scripts/hf-compare.mjs 0x13c0746ae1db07a561a1db560e9a256e2e2bdfb08fc2683d55385ac4c32673fe 0x94e31851047fd988a1e595bc17de11c13a8144c07ecfd870819a1b29e922b474
```

## Results

| Address (position)                                                                                                                                                                   | Our `hf` (run at, UTC)  | On-chain event (at, digest)                              | `liquidation_value` / `weighted_spot_total_loan_usd` | On-chain HF | Deviation    | Verdict    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | -------------------------------------------------------- | ---------------------------------------------------- | ----------- | ------------ | ---------- |
| `0x13c0…73fe` (position `0x72de37f3…bd23e`, cap `0xaa0e…79d6`) — a public borrower whose bot refreshes the position every few minutes, so the event is **2 min** older than our read | **1.334786** (12:49:56) | 12:48:03, `EqK6ZS4iQiGrA3oZHFya7JCaB1d3LUqJ3vBXG5TPe9N8` | 430,872.5214 / 325,544.5894 USD                      | 1.323544    | **+0.849 %** | within 2 % |
| `0x94e3…b474` (position `0xd18e13b8…ecc304`, cap `0xa60d…bd7b`) — the item-1 address; its last event is **3 h 10 min** older than our read (prices moved in between)                 | **1.466949** (12:50:08) | 09:39:30, `8WmtPtGFT8ruQJZcKrcWz3nWPqCSxq7XSXLB87pDazcQ` | 21,745.0556 / 14,987.8734 USD                        | 1.450843    | **+1.110 %** | within 2 % |

Both deviations are inside the 2 % tolerance Q-SPEC-ASK-I sets; **no defect, no replan trigger**. The sign matches the research prediction: our value is marginally optimistic because the SDK prices both sides with one resolved price while Move applies the spot price to the liquidation test (RQ4 finding 6, `references/positions-and-health.md` §Price-source caveat) — and, for the second row, because three hours of price movement separate the samples. The 1.2 default `--min-hf` margin covers a ≈ 1 % drift comfortably.
