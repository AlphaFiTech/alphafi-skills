// @ts-nocheck
// docs/evidence/scripts/gas-probe.mjs — the probe behind
// docs/evidence/2026-08-30-gas-payment.md (SPEC-ASK-007 §D6 item 3, T63).
// READ-ONLY: lists recent mainnet senders whose SUI sits only in Coin objects
// (address balance component 0) so a W8 `--emit-tx` can be built for one of
// them; no key is read, nothing is signed. Run from the repository root:
// `node docs/evidence/scripts/gas-probe.mjs`. Committed for reproducibility
// (review m9); not part of the test suite.
// T63 (SPEC-ASK-002 Open Question 1): find a recent mainnet sender whose SUI
// sits ONLY in Coin<SUI> objects (address balance component = 0), read-only.
import { SuiGrpcClient } from "@mysten/sui/grpc";
const c = new SuiGrpcClient({ network: "mainnet", baseUrl: "https://fullnode.mainnet.sui.io:443" });
const SUI = "0x2::sui::SUI";
const r = await fetch("https://graphql.mainnet.sui.io/graphql", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ query: `{ transactions(last: 50) { nodes { sender { address } } } }` }),
});
const senders = [
  ...new Set(
    (await r.json()).data.transactions.nodes.map((n) => n.sender?.address).filter(Boolean),
  ),
];
let shown = 0;
for (const owner of senders) {
  const total = BigInt((await c.core.getBalance({ owner, coinType: SUI })).balance.balance);
  if (total < 60_000_000n) continue; // need ≥ 0.06 SUI for a 0.01 SUI mint + gas headroom
  let coins = 0n,
    n = 0,
    cursor = null;
  do {
    const page = await c.core.listCoins({ owner, coinType: SUI, cursor, limit: 50 });
    for (const co of page.objects) {
      coins += BigInt(co.balance);
      n++;
    }
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor && n < 200);
  const addressBalance = total - coins;
  console.log(
    owner,
    "total",
    total,
    "coinObjects",
    n,
    "sumCoins",
    coins,
    "addressBalance",
    addressBalance,
    addressBalance === 0n ? "<-- Coin-only candidate" : "",
  );
  if (++shown >= 12) break;
}
