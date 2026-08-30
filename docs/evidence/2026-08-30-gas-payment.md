# Live evidence — `gasData.payment` disconfirming test (SPEC-ASK-007 §D6 item 3; SPEC-ASK-002 Open Question 1; T63)

Read-only, no key, 2026-08-30 12:55 UTC, working tree `1593783`. Budget used: 1 approach, 6 tool calls.

## Question

SPEC-ASK-002 Open Question 1 recorded that `tx.getData().gasData.payment` was empty for the three random senders of the research probe, and asked for a disconfirming test with a sender whose SUI sits **only in `Coin<SUI>` objects** (address-balance component = 0).

## Method

1. Senders of the latest 50 mainnet transactions (Sui GraphQL); for each, gRPC `getBalance` (total) minus the sum of `listCoins` (Coin objects) = the address-balance component. Probe: `gas-probe.mjs` (throwaway). Selected: `0x764608cf4975823af0c480a19d3dd0ccf0003bbb625d9b328bf33159222d69d3` — 1.272318401 SUI in **one** Coin object, address balance **0** (a modest public wallet). Two contrasts: `0x94e3…b474` (mixed: 6.97 SUI across Coin objects **and** an address balance) and `0xffd4f043057226453aeba59732d41c6093516f54823ebc3a16d17f8a77d2f0ad` (691.58 SUI, **zero** Coin objects — address balance only).
2. `node skills/alphafi-stsui/scripts/stake.mjs --address <sender> --amount 0.01 --emit-tx --out <scratch>.json --json` for each (dry-run first, then the unsigned file; the file is mode 0600 and was not committed — it contains only unsigned bytes but is not needed as evidence), then `Transaction.from(txBytes).getData().gasData` decoded from the emitted file.

## Results

| Sender                | SUI layout                                    | Dry-run | `gasPaymentPinned` | Decoded `gasData.payment`                                                                           | Budget (MIST) | Inputs / commands |
| --------------------- | --------------------------------------------- | ------- | ------------------ | --------------------------------------------------------------------------------------------------- | ------------- | ----------------- |
| `0x7646…69d3`         | Coin objects only (1 coin), address balance 0 | success | **true**           | `[{ objectId: 0xbd94bd9a…9334a, version: 983714553, digest: GmGYJzme…LBi1 }]` — one pinned gas coin | 308,890       | 4 / 3             |
| `0x94e3…b474` (mixed) | Coin objects + address balance                | success | **true**           | `[{ objectId: 0xe71e9cbd…53a2f, version: 983612027, digest: 9f68g73S…bN3Qs }]`                      | 308,890       | 4 / 3             |
| `0xffd4…f0ad`         | address balance only (0 Coin objects)         | success | **false**          | `[]` — unpinned; the build withdraws gas from the address balance (two extra inputs and commands)   | 306,914       | 6 / 5             |

## Outcome

The "always empty" observation is **disconfirmed**: `gasData.payment` is pinned to one gas coin whenever the sender owns `Coin<SUI>` objects (Coin-only and mixed senders alike), and is empty only for a sender whose SUI sits entirely in the address balance — the research probe's three senders evidently were of that kind. The build succeeded and `Transaction.from` decoded the bytes for every sender, so per the plan's replan trigger this is a **wording-only** change: `gasPaymentPinned` was already computed from the actual build (SPEC-ASK-002 §D5.2), and the `notes[]` sentence in the emitted file is correct for both cases. Wording adjusted in `skills/alphafi-sui-setup/references/execution-modes.md` (§`--emit-tx`) and README §Execution modes: expect pinned bytes for most wallets; any other transaction from the sender invalidates them, so sign promptly or re-emit. Committed as `7978b62`.
