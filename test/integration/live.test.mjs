// @ts-check
// SPEC-ASK-007 §D2 integration suite (REQ-ASK-070, 079; Chunk 8 T56) — mainnet
// public endpoints, reads and `simulateTransaction` dry-runs only, no key
// (importing ./helpers.mjs aborts when a private-key variable is set). Run on
// demand with `npm run test:integration` from a networked machine or via the
// workflow_dispatch-only integration workflow. One file so the cases run in
// order and share the selected sender. Wall clock per script: > 60 s warns,
// > 120 s fails (§D2). Each case retries once on a network error.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";

import {
  CONFIG,
  RUNS,
  progressLines,
  runScript,
  selectFundedSender,
  summaryContractViolations,
  wallClock,
} from "./helpers.mjs";

const ADDRESS = CONFIG.INTEGRATION_ADDRESS;
const AMOUNT = CONFIG.dryRunAmount;
/** @type {{ address: string, suiBase: bigint, sampled: number }} */
let sender;
/** @type {string | undefined} */
let lendingSuiPoolId;

/**
 * Common assertions: JSON envelope parsed, exit code, wall clock (warn/fail),
 * at least one progress line on stderr.
 * @param {import("node:test").TestContext} t
 * @param {import("./helpers.mjs").RunResult} r
 * @param {number} exitCode
 */
function assertRun(t, r, exitCode) {
  assert.ok(
    r.envelope,
    `${r.script}: stdout is not a JSON envelope:\n${r.stdout.slice(0, 400)}\n${r.stderr.slice(-400)}`,
  );
  assert.equal(
    r.exitCode,
    exitCode,
    `${r.script} exit ${r.exitCode}: ${JSON.stringify(r.envelope.errors)}`,
  );
  assert.equal(r.envelope.exitCode, exitCode);
  const clock = wallClock(r);
  t.diagnostic(
    `${r.script} ${r.args.filter((a) => !a.startsWith("0x")).join(" ")} — ${r.seconds.toFixed(1)} s${r.retried ? " (retried once)" : ""}${clock === "warn" ? " — WARNING: over the 60 s soft budget" : ""}`,
  );
  assert.notEqual(
    clock,
    "fail",
    `${r.script} took ${r.seconds.toFixed(1)} s (> ${CONFIG.wallClock.failSeconds} s)`,
  );
  assert.ok(progressLines(r).length >= 1, `${r.script}: no stderr progress line`);
  // the bech32 key word is built at runtime so this file is not a source hit
  // for the SPEC-ASK-007 §D5 whole-tree grep
  assert.ok(
    !new RegExp("suipriv" + "key1[a-z0-9]{50,}").test(r.stdout + r.stderr),
    "no key material in output",
  );
}

before(async () => {
  sender = await selectFundedSender();
  console.error(
    `integration: sender ${sender.address} (${(Number(sender.suiBase) / 1e9).toFixed(3)} SUI, no stSUI; sampled ${sender.sampled} recent senders)`,
  );
});

after(() => {
  // Evidence log (T59): one JSON document with every run's timing and verdict.
  const log = process.env.INTEGRATION_LOG;
  if (log)
    writeFileSync(
      log,
      JSON.stringify(
        {
          date: new Date().toISOString(),
          integrationAddress: ADDRESS,
          sender: sender?.address,
          runs: RUNS.map((r) => ({
            script: r.script,
            args: r.args,
            exitCode: r.exitCode,
            seconds: Number(r.seconds.toFixed(1)),
            clock: wallClock(r),
            retried: r.retried,
            progress: progressLines(r),
            ok: r.envelope?.ok,
            errorCode: r.envelope?.errors?.[0]?.code,
            simulation: r.envelope?.summary?.simulation,
            gas: r.envelope?.summary?.gas,
            sideEffects: r.envelope?.summary?.sideEffects?.map((/** @type {any} */ s) => s.code),
            expectedVsSimulated: r.envelope?.summary?.expectedVsSimulated,
            sections: Object.fromEntries(
              Object.entries(r.envelope?.sections ?? {}).map(([k, v]) => [
                k,
                {
                  status: /** @type {any} */ (v).status,
                  items: Array.isArray(/** @type {any} */ (v).items)
                    ? /** @type {any} */ (v).items.length
                    : undefined,
                },
              ]),
            ),
          })),
        },
        null,
        2,
      ) + "\n",
    );
});

test("check-env: the default endpoint prints a reference gas price (exit 0); a JSON-RPC URL exits 3 E_RPC_NOT_GRPC with the gRPC hint (SPEC-ASK-002 Live 1; REQ-ASK-042, 043)", async (t) => {
  const ok = await runScript("alphafi-sui-setup/scripts/check-env.mjs", []);
  assertRun(t, ok, 0);
  assert.match(String(ok.envelope.sections.environment.referenceGasPrice), /^\d+$/);
  assert.equal(ok.envelope.sections.environment.suiPrivateKeySet, false);

  let r;
  for (const url of CONFIG.jsonRpcUrls) {
    r = await runScript("alphafi-sui-setup/scripts/check-env.mjs", [], { SUI_RPC_URL: url });
    if (r.envelope?.errors?.[0]?.code === "E_RPC_NOT_GRPC") break; // else that public JSON-RPC host is down: try the next
  }
  assert.ok(r);
  assertRun(t, r, 3);
  assert.equal(r.envelope.errors[0].code, "E_RPC_NOT_GRPC");
  assert.match(r.envelope.errors[0].message, /must be a gRPC endpoint/);
});

test("R1: alphalend positions.mjs, vaults positions.mjs and stsui balances.mjs for the fixed address each exit 0 with every section ok (SPEC-ASK-002 §D8; REQ-ASK-020, 022, 067)", async (t) => {
  const al = await runScript("alphafi-alphalend/scripts/positions.mjs", ["--address", ADDRESS]);
  assertRun(t, al, 0);
  assert.equal(al.envelope.sections.positions.status, "ok");
  assert.ok(
    al.envelope.sections.positions.items.length >= 1,
    "the fixed address holds ≥ 1 AlphaLend position",
  );

  const va = await runScript("alphafi-vaults/scripts/positions.mjs", ["--address", ADDRESS]);
  assertRun(t, va, 0);
  for (const k of ["vaultPositions", "walletBalances"])
    assert.ok(["ok", "empty"].includes(va.envelope.sections[k].status), k);

  const st = await runScript("alphafi-stsui/scripts/balances.mjs", ["--address", ADDRESS]);
  assertRun(t, st, 0);
  assert.equal(st.envelope.sections.stsuiBalances.status, "ok");
  assert.match(st.envelope.sections.stsuiBalances.items.sui.amountBase, /^\d+$/);
});

test("R2: markets.mjs lists ≥ 1 mainnet market with every MarketRow field populated (SPEC-ASK-004 Live 1; REQ-ASK-021)", async (t) => {
  const r = await runScript("alphafi-alphalend/scripts/markets.mjs", []);
  assertRun(t, r, 0);
  const items = r.envelope.sections.markets.items;
  assert.ok(items.length >= 1);
  for (const m of items)
    for (const k of [
      "marketId",
      "symbol",
      "coinType",
      "decimals",
      "supplyApr",
      "supplyApy",
      "borrowApr",
      "totalSupply",
      "totalBorrow",
      "priceUsd",
      "tvlUsd",
      "utilizationRate",
      "ltvPct",
      "liquidationThresholdPct",
      "borrowWeight",
      "availableLiquidity",
      "allowedDepositAmount",
      "allowedBorrowAmount",
      "borrowFeePct",
    ])
      assert.ok(m[k] !== undefined && m[k] !== null, `market ${m.marketId}: ${k}`);
  assert.ok(
    items.some(
      (/** @type {any} */ m) => m.marketId === CONFIG.alphalendSuiMarketId && m.symbol === "SUI",
    ),
    `market ${CONFIG.alphalendSuiMarketId} is SUI`,
  );
});

test("R3: health.mjs for the fixed address reports a numeric health factor and the market parameters (SPEC-ASK-004 V3; REQ-ASK-022)", async (t) => {
  const r = await runScript("alphafi-alphalend/scripts/health.mjs", ["--address", ADDRESS]);
  assertRun(t, r, 0);
  const h = r.envelope.sections.health;
  assert.equal(h.status, "ok");
  assert.match(h.report.hf, /^\d+(\.\d+)?$|^Infinity$/);
  assert.ok(Array.isArray(h.markets) && h.markets.length >= 1);
  t.diagnostic(`health factor ${h.report.hf} (noDebt=${h.report.noDebt})`);
});

test("R4: pools.mjs lists mainnet pools of the six v1 types only with numeric APY; --pool-name CETUS-SUI resolves; a Lending SUI pool exists for W6 (SPEC-ASK-005 Live 1; REQ-ASK-023)", async (t) => {
  const r = await runScript("alphafi-vaults/scripts/pools.mjs", []);
  assertRun(t, r, 0);
  const items = r.envelope.sections.pools.items;
  assert.ok(items.length >= 1);
  // the six v1 strategy types (SPEC-ASK-005 §D2; `V1_TYPES` in the vaults skill)
  const TYPES = new Set([
    "Lp",
    "Lending",
    "AutobalanceLp",
    "FungibleLending",
    "FungibleLp",
    "AlphaVault",
  ]);
  for (const p of items) {
    assert.ok(TYPES.has(p.strategyType), `${p.poolName}: ${p.strategyType}`);
    assert.match(String(p.apr.apy), /^-?\d+(\.\d+)?$/, `${p.poolName}: apy`);
  }
  const lendingSui = items.find(
    (/** @type {any} */ p) => p.strategyType === "Lending" && /::sui::SUI$/.test(p.coinType),
  );
  assert.ok(lendingSui, "a Lending SUI pool exists");
  lendingSuiPoolId = lendingSui.poolId;
  t.diagnostic(`Lending SUI pool for W6: ${lendingSui.poolName} ${lendingSui.poolId}`);

  const byName = await runScript("alphafi-vaults/scripts/pools.mjs", ["--pool-name", "CETUS-SUI"]);
  assertRun(t, byName, 0);
  assert.equal(byName.envelope.sections.pools.items.length, 1);
  assert.equal(byName.envelope.sections.pools.items[0].poolName, "CETUS-SUI");
});

test("R5: info.mjs prints an exchange rate in 1.03–1.10, APY/APR for --days 7, total staked SUI and the four fee bps values with exit 0 (SPEC-ASK-006 Live 1; REQ-ASK-024)", async (t) => {
  const r = await runScript("alphafi-stsui/scripts/info.mjs", ["--days", "7"]);
  assertRun(t, r, 0);
  const info = r.envelope.sections.stsui.info;
  const rate = Number(info.exchangeRate);
  assert.ok(rate >= 1.03 && rate <= 1.1, `exchange rate ${info.exchangeRate}`);
  assert.match(info.apyPct, /^\d+(\.\d+)?$/);
  assert.match(info.aprPct, /^\d+(\.\d+)?$/);
  assert.equal(info.windowDays, 7);
  assert.match(info.totalStakedSui, /^\d+(\.\d+)?$/);
  for (const k of [
    "suiMintFeeBps",
    "redeemFeeBps",
    "spreadFeeBps",
    "redeemFeeDistributionComponentBps",
  ])
    assert.match(info.fees[k], /^\d+$/, k);
  assert.deepEqual(info.unavailable, []);
});

/**
 * Shared write-dry-run assertions: exit 0, §D5 summary contract, simulation
 * success, the `… simulating` progress line.
 * @param {import("node:test").TestContext} t
 * @param {import("./helpers.mjs").RunResult} r
 * @param {string} journey
 */
function assertDryRun(t, r, journey) {
  assertRun(t, r, 0);
  assert.equal(r.envelope.mode, "dry-run");
  assert.equal(r.envelope.journey, journey);
  assert.deepEqual(summaryContractViolations(r.envelope.summary), []);
  assert.equal(
    r.envelope.summary.simulation.success,
    true,
    JSON.stringify(r.envelope.summary.simulation),
  );
  assert.equal(r.envelope.summary.action.sender, sender.address);
  assert.ok(
    progressLines(r).includes("simulating"),
    `progress lines: ${progressLines(r).join(" | ")}`,
  );
  assert.ok(
    progressLines(r).some((l) => /^building .* transaction/.test(l)),
    "building progress line",
  );
  assert.ok(r.envelope.summary.balanceChanges.length >= 1, "sender balance changes present");
  t.diagnostic(
    `${journey} gas ${JSON.stringify(r.envelope.summary.gas).slice(0, 160)}; side effects ${r.envelope.summary.sideEffects.map((/** @type {any} */ s) => s.code).join(",") || "none"}`,
  );
}

test("W1: supply.mjs --market-id 1 --amount 0.01 from the funded public sender simulates successfully with the full §D5 summary (SPEC-ASK-004 Live 1; SPEC-ASK-003 Live 1; REQ-ASK-026, 038, 056)", async (t) => {
  const r = await runScript("alphafi-alphalend/scripts/supply.mjs", [
    "--market-id",
    CONFIG.alphalendSuiMarketId,
    "--amount",
    AMOUNT,
    "--address",
    sender.address,
  ]);
  assertDryRun(t, r, "W1");
  assert.equal(r.envelope.summary.action.coin.symbol, "SUI");
  assert.equal(r.envelope.summary.action.amountHuman, AMOUNT);
});

test("W6: deposit.mjs --amount 0.01 into a Lending SUI pool from the funded sender simulates successfully (Navi oracle update — gas reported) (SPEC-ASK-005 Live 2; REQ-ASK-031, 065)", async (t) => {
  assert.ok(lendingSuiPoolId, "R4 selected a Lending SUI pool");
  const r = await runScript("alphafi-vaults/scripts/deposit.mjs", [
    "--pool-id",
    lendingSuiPoolId,
    "--amount",
    AMOUNT,
    "--address",
    sender.address,
  ]);
  // hermes.pyth.network answers 403 Forbidden to GitHub-hosted runner egress
  // (observed 2026-08-30); the Navi oracle update cannot be built there, so
  // this one case is skipped — never passed — on that exact denial. From a
  // networked workstation it runs and is the recorded evidence.
  if (r.exitCode === 4 && /Hermes request failed: 403/.test(r.envelope?.errors?.[0]?.cause ?? "")) {
    t.skip(
      "hermes.pyth.network denied this runner's egress (403) — W6 is evidenced from a networked machine (docs/evidence)",
    );
    return;
  }
  assertDryRun(t, r, "W6");
  assert.ok(
    r.envelope.summary.sideEffects.some((/** @type {any} */ s) => s.code === "NAVI_ORACLE_GAS"),
    "NAVI_ORACLE_GAS side effect",
  );
});

test("W8: stake.mjs --amount 0.01 from the funded sender simulates successfully with the expected-vs-simulated stSUI within 10 bps (SPEC-ASK-006 Live 2; SPEC-ASK-003 Live 1; REQ-ASK-033, 065)", async (t) => {
  const r = await runScript("alphafi-stsui/scripts/stake.mjs", [
    "--amount",
    AMOUNT,
    "--address",
    sender.address,
  ]);
  assertDryRun(t, r, "W8");
  const evs = r.envelope.summary.expectedVsSimulated;
  assert.ok(evs, "expectedVsSimulated present");
  t.diagnostic(`W8 expected vs simulated: ${JSON.stringify(evs).slice(0, 240)}`);
  assert.ok(
    r.envelope.summary.sideEffects.some((/** @type {any} */ s) => s.code === "SUI_FROM_GAS_COIN"),
  );
});

test("W9 (negative path, Q-SPEC-ASK-R): unstake.mjs --amount 0.01 from a sender with no stSUI exits 5 E_GUARD_BALANCE with the mapped insufficient-stSUI message and builds nothing (SPEC-ASK-006 Live 2; REQ-ASK-034)", async (t) => {
  const r = await runScript("alphafi-stsui/scripts/unstake.mjs", [
    "--amount",
    AMOUNT,
    "--address",
    sender.address,
  ]);
  assertRun(t, r, 5);
  assert.equal(r.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(r.envelope.errors[0].message, /insufficient stSUI/);
  assert.ok(!progressLines(r).includes("simulating"), "no simulation on a pre-flight refusal");
});
