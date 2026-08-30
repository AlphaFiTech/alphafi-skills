// @ts-nocheck
// docs/evidence/scripts/hf-compare.mjs — the probe behind
// docs/evidence/2026-08-30-hf-cross-check.md (SPEC-ASK-007 §D6 item 2, T62).
// READ-ONLY: runs health.mjs for each address given on the command line and
// reads the latest on-chain PositionUpdateEvent for the same position over
// Sui GraphQL; no key is read, nothing is signed. Run from the repository
// root: `node docs/evidence/scripts/hf-compare.mjs <address> [<address> …]`.
// Committed for reproducibility (review m9); not part of the test suite.
// T62: for each address, run health.mjs (our derived HF) and read the latest
// on-chain PositionUpdateEvent for the same position (liquidation_value /
// weighted_spot_total_loan_usd), both timestamped. Read-only.
import { spawnSync } from "node:child_process";
import { SuiGrpcClient } from "@mysten/sui/grpc";
const PKG = "0xd631cd66138909636fc3f73ed75820d0c5b76332d1644608ed1c85ea2b8219b4";
const c = new SuiGrpcClient({ network: "mainnet", baseUrl: "https://fullnode.mainnet.sui.io:443" });
async function gql(query, variables) {
  const r = await fetch("https://graphql.mainnet.sui.io/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  return r.json();
}
for (const addr of process.argv.slice(2)) {
  const t0 = new Date().toISOString();
  const run = spawnSync(
    process.execPath,
    ["skills/alphafi-alphalend/scripts/health.mjs", "--address", addr, "--json", "--quiet"],
    { encoding: "utf8" },
  );
  const env = JSON.parse(run.stdout);
  const h = env.sections.health;
  const cap = h.positionCaps?.used;
  const obj = await c.core.getObject({ objectId: cap, include: { json: true } });
  const positionId = obj.object?.json?.position_id;
  const ev = await gql(
    `query($t:String!,$s:SuiAddress!){ events(last:20, filter:{type:$t, sender:$s}){ nodes{ timestamp transaction{digest} contents{ json } } } }`,
    { t: `${PKG}::events::Event<${PKG}::position::PositionUpdateEvent>`, s: addr },
  );
  const nodes = (ev.data?.events?.nodes ?? []).filter(
    (n) => n.contents.json.event.position_id === positionId,
  );
  const last = nodes.at(-1);
  const j = last?.contents.json.event;
  const lv = j ? Number(j.liquidation_value.value ?? j.liquidation_value) / 1e18 : NaN;
  const wl = j
    ? Number(j.weighted_spot_total_loan_usd.value ?? j.weighted_spot_total_loan_usd) / 1e18
    : NaN;
  const onchain = lv / wl;
  const ours = Number(h.report?.hf);
  console.log(
    JSON.stringify(
      {
        addr,
        ourRunAt: t0,
        exit: run.status,
        cap,
        positionId,
        ours: h.report,
        eventAt: last?.timestamp,
        digest: last?.transaction?.digest,
        liquidation_value: lv,
        weighted_spot_total_loan_usd: wl,
        onchainHf: onchain,
        deviationPct: (((ours - onchain) / onchain) * 100).toFixed(4),
        otherCaps: h.positionCaps?.others,
      },
      null,
      1,
    ),
  );
}
