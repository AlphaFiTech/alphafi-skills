// @ts-check
// SPEC-ASK-007 §D1 matrix row `reads-stsui.test.mjs`: SPEC-ASK-006 V1
// info_fields (incl. the Q-SPEC-ASK-Q partial-unknown case), V2
// balances_zero_row, V5 ignore_cache (= SPEC-ASK-002 V10 stsui half), V8
// testnet_accepted, plus the SPEC-ASK-001 V9 / SPEC-ASK-002 V13
// real-script root-locate re-assertion on `info.mjs --help` (T45)
// (REQ-ASK-011, 014, 020, 024, 025, 044, 048, 050). Owned by Chunk 6
// (T42, T45). Offline: the stsui-sdk module and the gRPC client are stubs.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as info from "../../skills/alphafi-stsui/scripts/info.mjs";
import * as balances from "../../skills/alphafi-stsui/scripts/balances.mjs";
import {
  STSUI_COIN_TYPE,
  STSUI_DECIMALS,
  createStsuiHandle,
  graphqlHost,
} from "../../skills/alphafi-stsui/scripts/lib/sdk.mjs";
import { makeStsuiStub } from "../helpers/index.mjs";
import {
  GRAPHQL_MAINNET,
  LST_INFO,
  SENDER,
  STSUI,
  callsOf,
  lstInfoSdk,
  runStsuiScript,
} from "./stsui-harness.mjs";

const INFO_KEYS = [
  "exchangeRate",
  "apyPct",
  "aprPct",
  "windowDays",
  "totalStakedSui",
  "fees",
  "unavailable",
];

test("info_fields: the recorded fixture ⇒ every StSuiInfo field populated (rate, APY/APR percent, window 7, staked SUI, the four fee bps as strings), status ok, exit 0; --days 30 reaches both APY and APR; every read passes ignoreCache: true (REQ-ASK-024, 048)", async () => {
  const s = await lstInfoSdk();
  const r = await runStsuiScript(info, ["--json"], { sdk: s.sdk });
  assert.equal(r.exitCode, 0, r.stdout);
  const section = r.envelope.sections.stsui;
  assert.equal(section.status, "ok");
  assert.deepEqual(Object.keys(section.info), INFO_KEYS);
  assert.deepEqual(section.info, {
    exchangeRate: s.fx.exchangeRate,
    apyPct: s.fx.apyPct,
    aprPct: s.fx.aprPct,
    windowDays: 7,
    totalStakedSui: s.fx.totalStakedSui,
    fees: {
      suiMintFeeBps: "0",
      redeemFeeBps: "1",
      spreadFeeBps: "1000",
      redeemFeeDistributionComponentBps: "10000",
    },
    unavailable: [],
  });
  // V5 ignore_cache: the id-taking reads carry `true`; the window reads carry the days.
  assert.deepEqual(callsOf(r.sdkCalls, "stSuiExchangeRate")[0].args, [LST_INFO, true]);
  assert.deepEqual(callsOf(r.sdkCalls, "fetchTotalSuiStaked")[0].args, [LST_INFO, true]);
  assert.deepEqual(callsOf(r.sdkCalls, "getFees")[0].args, [LST_INFO, true]);
  assert.deepEqual(callsOf(r.sdkCalls, "fetchStSuiAPY")[0].args, [7]);
  assert.deepEqual(callsOf(r.sdkCalls, "fetchStSuiAPR")[0].args, [7]);
  assert.equal(r.loaded, 1, "the SDK module is loaded once");
  assert.deepEqual(callsOf(r.sdkCalls, "setConf")[0].args, ["production"]);
  assert.equal(callsOf(r.sdkCalls, "setGraphQLUrl").length, 0, "no override ⇒ no setGraphQLUrl");
  // No USD TVL call (api.alphafi.xyz stays off the runtime path).
  assert.equal(callsOf(r.sdkCalls, "stStuiCirculationSupply").length, 0);
  // The human rendering carries the same values.
  const human = await runStsuiScript(info, ["--days", "30"], { sdk: s.sdk });
  assert.equal(human.exitCode, 0, human.stdout);
  assert.match(human.stdout, /exchangeRate: 1\.0371082632627794905/);
  assert.match(human.stdout, /windowDays: 30/);
  assert.deepEqual(callsOf(human.sdkCalls, "fetchStSuiAPY")[0].args, [30]);
  assert.deepEqual(callsOf(human.sdkCalls, "fetchStSuiAPR")[0].args, [30]);
  // --days 0 is a usage error before any read (the SDK would answer "0").
  const zero = await runStsuiScript(info, ["--json", "--days", "0"], { sdk: s.sdk });
  assert.equal(zero.exitCode, 2);
  assert.equal(zero.loaded, 0);
});

test('info_fields: a "0" exchange rate ⇒ exchangeRate null, status unknown, exit 4 E_UPSTREAM naming exchangeRate and the GraphQL host; the other fields stay populated (REQ-ASK-024, 025)', async () => {
  const s = await lstInfoSdk({ stSuiExchangeRate: "0" });
  const r = await runStsuiScript(info, ["--json"], { sdk: s.sdk });
  assert.equal(r.exitCode, 4, r.stdout);
  const section = r.envelope.sections.stsui;
  assert.equal(section.status, "unknown");
  assert.equal(section.info.exchangeRate, null);
  assert.deepEqual(section.info.unavailable, ["exchangeRate"]);
  assert.equal(section.info.apyPct, s.fx.apyPct);
  assert.equal(section.info.totalStakedSui, s.fx.totalStakedSui);
  assert.equal(section.info.fees.redeemFeeBps, "1");
  assert.equal(r.envelope.ok, false);
  assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(r.envelope.errors[0].message, /stsui-sdk returned "0" for exchangeRate/);
  assert.match(r.envelope.errors[0].message, /GraphQL graphql\.mainnet\.sui\.io/);
});

test('info_fields (Q-SPEC-ASK-Q): a "0" APY only ⇒ status unknown, exit 4, unavailable: ["apyPct"], rate/APR/staked/fees still populated in the envelope; the human output prints `unavailable` for apyPct and the values for the rest, never 0; the error names apyPct and the GraphQL host (REQ-ASK-024, 025)', async () => {
  const s = await lstInfoSdk({ fetchStSuiAPY: "0" });
  const r = await runStsuiScript(info, ["--json"], { sdk: s.sdk });
  assert.equal(r.exitCode, 4, r.stdout);
  const section = r.envelope.sections.stsui;
  assert.equal(section.status, "unknown");
  assert.equal(section.info.apyPct, null);
  assert.deepEqual(section.info.unavailable, ["apyPct"]);
  assert.equal(section.info.exchangeRate, s.fx.exchangeRate);
  assert.equal(section.info.aprPct, s.fx.aprPct);
  assert.equal(section.info.totalStakedSui, s.fx.totalStakedSui);
  assert.deepEqual(Object.values(section.info.fees), ["0", "1", "1000", "10000"]);
  assert.equal(r.envelope.errors.length, 1);
  assert.match(
    r.envelope.errors[0].message,
    /^E_UPSTREAM: stsui-sdk returned "0" for apyPct — Sui GraphQL /,
  );
  assert.match(r.envelope.errors[0].message, new RegExp(GRAPHQL_MAINNET.replace(/[./]/g, "\\$&")));
  const human = await runStsuiScript(info, [], { sdk: s.sdk });
  assert.equal(human.exitCode, 4);
  assert.match(human.stdout, /unavailable:\n\s+- apyPct/);
  assert.match(human.stdout, /exchangeRate: 1\.0371082632627794905/);
  assert.match(human.stdout, /aprPct: 1\.223085301391258/);
  assert.match(human.stdout, /totalStakedSui: 8771355\.286459744/);
  assert.doesNotMatch(human.stdout, /apyPct: 0\b/);
  assert.match(human.stdout, /stsui-sdk returned "0" for apyPct/);
});

test('info_fields: "Infinity" / undefined / a throw / a missing FeeConfig each mark their field unknown (with the cause) and exit 4; several at once are all named (REQ-ASK-024, 025)', async () => {
  const s = await lstInfoSdk({
    fetchStSuiAPR: "Infinity",
    fetchTotalSuiStaked: new Error("GraphQL request failed: 502"),
    getFees: undefined,
  });
  const r = await runStsuiScript(info, ["--json"], { sdk: s.sdk });
  assert.equal(r.exitCode, 4, r.stdout);
  const section = r.envelope.sections.stsui;
  assert.equal(section.status, "unknown");
  assert.equal(section.info.aprPct, null);
  assert.equal(section.info.totalStakedSui, null);
  assert.equal(section.info.fees, null);
  assert.deepEqual(section.info.unavailable, ["aprPct", "totalStakedSui", "fees"]);
  assert.equal(section.info.exchangeRate, s.fx.exchangeRate);
  assert.equal(section.info.apyPct, s.fx.apyPct);
  // Worded by cause (review m5, Q-IMPL-ASK-176): Infinity / throw / undefined are not "returned 0".
  assert.match(
    r.envelope.errors[0].message,
    /returned "Infinity" for aprPct; threw for totalStakedSui; returned undefined for fees/,
  );
  assert.match(String(r.envelope.errors[0].cause ?? ""), /502/);
  const graphqlOverride = await runStsuiScript(info, ["--json"], {
    sdk: (await lstInfoSdk({ stSuiExchangeRate: undefined })).sdk,
    envVars: { SUI_GRAPHQL_URL: "https://gql.example.test/graphql" },
  });
  assert.equal(graphqlOverride.exitCode, 4);
  assert.match(graphqlOverride.envelope.errors[0].message, /GraphQL gql\.example\.test/);
  assert.deepEqual(callsOf(graphqlOverride.sdkCalls, "setGraphQLUrl")[0].args, [
    "https://gql.example.test/graphql",
  ]);
});

test('balances_zero_row: getBalances [] ⇒ both balances 0 (status empty, exit 0); a STSUI-only row ⇒ SUI 0 and valueInSui = amount × rate; a throw ⇒ unknown naming Sui GraphQL, exit 4; a "0" rate ⇒ valueInSui null + exit 4 with the amounts still populated; no address ⇒ exit 2 (REQ-ASK-020, 025)', async () => {
  const empty = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [] })).sdk,
  });
  assert.equal(empty.exitCode, 0, empty.stdout);
  const e = empty.envelope.sections.stsuiBalances;
  assert.equal(e.status, "empty");
  assert.deepEqual(e.items, {
    stsui: { amountHuman: "0", amountBase: "0", valueInSui: "0" },
    sui: { amountHuman: "0", amountBase: "0" },
  });
  assert.deepEqual(callsOf(empty.sdkCalls, "getBalances")[0].args, [SENDER, ["STSUI", "SUI"]]);
  assert.deepEqual(callsOf(empty.sdkCalls, "stSuiExchangeRate")[0].args, [LST_INFO, true]);

  const one = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [{ tokenName: "STSUI", balance: "2500000000" }] })).sdk,
  });
  assert.equal(one.exitCode, 0, one.stdout);
  const o = one.envelope.sections.stsuiBalances;
  assert.equal(o.status, "ok");
  assert.equal(o.items.stsui.amountBase, "2500000000");
  assert.equal(o.items.stsui.amountHuman, "2.5");
  assert.equal(o.items.stsui.valueInSui, "2.59277065815694872625");
  assert.deepEqual(o.items.sui, { amountHuman: "0", amountBase: "0" });
  const human = await runStsuiScript(balances, ["--address", SENDER], {
    sdk: (
      await lstInfoSdk({
        getBalances: [
          { tokenName: "STSUI", balance: "2500000000" },
          { tokenName: "SUI", balance: "1000000000" },
        ],
      })
    ).sdk,
  });
  assert.equal(human.exitCode, 0, human.stdout);
  assert.match(human.stdout, /stsui:\n\s+amountHuman: 2\.5\n\s+amountBase: 2500000000/);
  assert.match(human.stdout, /sui:\n\s+amountHuman: 1\n\s+amountBase: 1000000000/);
  assert.match(human.stdout, /valueInSui: 2\.59277065815694872625/);

  const thrown = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: new Error("fetch failed") })).sdk,
  });
  assert.equal(thrown.exitCode, 4, thrown.stdout);
  assert.equal(thrown.envelope.sections.stsuiBalances.status, "unknown");
  assert.match(thrown.envelope.sections.stsuiBalances.cause, /Sui GraphQL/);
  assert.match(thrown.envelope.sections.stsuiBalances.cause, /fetch failed/);
  assert.equal(thrown.envelope.errors[0].code, "E_UPSTREAM");

  const noRate = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (
      await lstInfoSdk({
        getBalances: [{ tokenName: "STSUI", balance: "2500000000" }],
        stSuiExchangeRate: "0",
      })
    ).sdk,
  });
  assert.equal(noRate.exitCode, 4, noRate.stdout);
  const n = noRate.envelope.sections.stsuiBalances;
  assert.equal(n.status, "unknown");
  assert.equal(n.items.stsui.amountBase, "2500000000");
  assert.equal(n.items.stsui.valueInSui, null);
  assert.match(noRate.envelope.errors[0].message, /exchangeRate/);

  const noAddress = await runStsuiScript(balances, ["--json"], {
    sdk: (await lstInfoSdk()).sdk,
  });
  assert.equal(noAddress.exitCode, 2);
  assert.equal(noAddress.loaded, 0, "usage errors precede the SDK load");
});

test('testnet_accepted: SUI_NETWORK=testnet SUI_RPC_URL=<x> ⇒ setConf("testing") called on the stub, no rejection, exit 0; mainnet ⇒ setConf("production") (REQ-ASK-050)', async () => {
  const s = await lstInfoSdk();
  const r = await runStsuiScript(info, ["--json"], {
    sdk: s.sdk,
    envVars: { SUI_NETWORK: "testnet", SUI_RPC_URL: "https://fullnode.testnet.sui.io:443" },
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.envelope.network, "testnet");
  assert.deepEqual(callsOf(r.sdkCalls, "setConf")[0].args, ["testing"]);
  assert.match(r.envelope.warnings.join("\n"), /W_TESTNET_BEST_EFFORT/);
  const main = await runStsuiScript(info, ["--json"], { sdk: s.sdk });
  assert.deepEqual(callsOf(main.sdkCalls, "setConf")[0].args, ["production"]);
  assert.equal(main.envelope.warnings.length, 0);
});

test("sdk handle: createStsuiHandle loads the module once, applies setConf + setGraphQLUrl (only when SUI_GRAPHQL_URL is set) before the first read, and exposes LST_INFO / STSUI_COIN_TYPE from getConf (REQ-ASK-017, 044)", async () => {
  const stub = makeStsuiStub({ getConf: { LST_INFO, STSUI_COIN_TYPE: STSUI } });
  let loads = 0;
  const handle = createStsuiHandle(
    {
      network: "mainnet",
      rpcUrl: "https://fullnode.mainnet.sui.io:443",
      graphqlUrl: "https://gql.example.test/graphql",
      hasKey: false,
    },
    {
      load: async () => {
        loads++;
        return stub.sdk;
      },
    },
  );
  assert.equal(loads, 0, "lazy");
  const [mod, conf] = await Promise.all([handle.get(), handle.conf()]);
  assert.equal(loads, 1);
  assert.equal(mod, stub.sdk);
  assert.deepEqual(conf, { LST_INFO, STSUI_COIN_TYPE: STSUI });
  await handle.get();
  assert.equal(loads, 1);
  assert.deepEqual(
    stub.calls.map((c) => c.method),
    ["setConf", "setGraphQLUrl", "getConf"],
  );
  assert.deepEqual(stub.calls[1].args, ["https://gql.example.test/graphql"]);
  assert.equal(STSUI_COIN_TYPE, STSUI);
  assert.equal(STSUI_DECIMALS, 9);
  assert.equal(
    graphqlHost({ network: "mainnet", rpcUrl: "x", hasKey: false }),
    "Sui GraphQL graphql.mainnet.sui.io (https://graphql.mainnet.sui.io/graphql)",
  );
  assert.equal(
    graphqlHost({ network: "testnet", rpcUrl: "x", hasKey: false }),
    "Sui GraphQL graphql.testnet.sui.io (https://graphql.testnet.sui.io/graphql)",
  );
  assert.equal(
    graphqlHost({
      network: "mainnet",
      rpcUrl: "x",
      graphqlUrl: "https://g.example/x",
      hasKey: false,
    }),
    "Sui GraphQL g.example (https://g.example/x)",
  );
});

test("--help on the two stsui read scripts exits 0 with the flags rendered, no client construction and no SDK load (REQ-ASK-011)", async () => {
  for (const [script, flag] of /** @type {const} */ ([
    [info, "--days"],
    [balances, "--address"],
  ])) {
    const r = await runStsuiScript(script, ["--help"]);
    assert.equal(r.exitCode, 0, r.stdout);
    assert.match(r.stdout, new RegExp(flag));
    assert.equal(r.constructed, 0);
    assert.equal(r.loaded, 0);
  }
});

// ---------------------------------------------------------------------------
// T45 — SPEC-ASK-001 V9 root_locate / SPEC-ASK-002 V13 root_and_deps
// re-asserted on the REAL script `skills/alphafi-stsui/scripts/info.mjs
// --help` (T8 proved them on a synthetic probe). Run as child processes:
// (a) from `/` as cwd, (b) through a symlinked `.claude/skills/alphafi-stsui/`
// path, (c) in a copy of the repo tree whose `node_modules` is absent —
// the same state as a checkout with `node_modules` renamed away — where the
// script must exit 3 with `E_DEPS_MISSING` and the `npm install` instruction
// before any package import is attempted (Q-IMPL-ASK-104).
// ---------------------------------------------------------------------------
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = await realpath(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const INFO_REL = join("skills", "alphafi-stsui", "scripts", "info.mjs");

/**
 * @param {string[]} args
 * @param {{ cwd?: string }} [opts]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runNode(args, { cwd = "/" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("root_locate (real script): info.mjs --help run from / exits 0 with the help text and no network (REQ-ASK-011)", async () => {
  const { code, stdout, stderr } = await runNode([join(repoRoot, INFO_REL), "--help"], {
    cwd: "/",
  });
  assert.equal(code, 0, stderr);
  assert.match(stdout, /--days/);
  assert.match(stdout, /SUI_RPC_URL/);
  assert.equal(stderr, "");
});

test("root_locate (real script): info.mjs --help through a symlinked .claude/skills/alphafi-stsui/ path exits 0 (REQ-ASK-011)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alphafi-stsui-root-"));
  try {
    const skillsDir = join(dir, ".claude", "skills");
    await mkdir(skillsDir, { recursive: true });
    await symlink(join(repoRoot, "skills", "alphafi-stsui"), join(skillsDir, "alphafi-stsui"));
    const viaSymlink = join(skillsDir, "alphafi-stsui", "scripts", "info.mjs");
    const { code, stdout, stderr } = await runNode([viaSymlink, "--help"], { cwd: dir });
    assert.equal(code, 0, stderr);
    assert.match(stdout, /--days/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("root_and_deps (real script): a repo copy without node_modules ⇒ info.mjs --help exits 3 E_DEPS_MISSING naming npm install, before any package import (REQ-ASK-014)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alphafi-stsui-deps-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "alphafi-skills" }));
    for (const rel of ["skills/alphafi-sui-setup/scripts", "skills/alphafi-stsui/scripts"]) {
      await mkdir(join(dir, rel), { recursive: true });
      await cp(join(repoRoot, rel), join(dir, rel), { recursive: true });
    }
    const { code, stderr, stdout } = await runNode([join(dir, INFO_REL), "--help"], { cwd: dir });
    assert.equal(code, 3, stderr);
    assert.match(stderr, /E_DEPS_MISSING/);
    assert.match(stderr, /npm install/);
    assert.doesNotMatch(stderr, /ERR_MODULE_NOT_FOUND/);
    assert.equal(stdout, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("balances_zero_row (gRPC cross-check, Q-IMPL-ASK-105): getBalances [] while gRPC getBalance reports SUI 640.3 / stSUI 0 ⇒ the gRPC total is shown with W_SDK_BALANCE_ROW_MISSING naming the coin, status ok, exit 0 — never a silent zero; gRPC 0 confirms the empty row without a warning; a present SDK row is used as-is with no gRPC read for that coin (REQ-ASK-020, 025)", async () => {
  const { balanceOf } = await import("./stsui-harness.mjs");
  const SUI_LONG = "0x" + "0".repeat(63) + "2::sui::SUI";
  const cross = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [] })).sdk,
    getBalance: balanceOf({ "0x2::sui::SUI": "640297797220", [STSUI]: "0" }),
  });
  assert.equal(cross.exitCode, 0, cross.stdout);
  const c = cross.envelope.sections.stsuiBalances;
  assert.equal(c.status, "ok");
  assert.deepEqual(c.items.sui, { amountHuman: "640.29779722", amountBase: "640297797220" });
  assert.deepEqual(c.items.stsui, { amountHuman: "0", amountBase: "0", valueInSui: "0" });
  assert.equal(cross.envelope.warnings.length, 1);
  assert.match(cross.envelope.warnings[0], /^W_SDK_BALANCE_ROW_MISSING: .*SUI/);
  assert.doesNotMatch(cross.envelope.warnings[0], /stSUI/);
  const grpcCalls = cross.calls.filter((x) => x.method === "core.getBalance");
  assert.deepEqual(
    grpcCalls.map((x) => /** @type {any} */ (x.args[0]).coinType).sort(),
    [STSUI, "0x2::sui::SUI"].sort(),
  );
  assert.equal(SUI_LONG.endsWith("::sui::SUI"), true);

  const confirmed = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [] })).sdk,
    getBalance: balanceOf("0"),
  });
  assert.equal(confirmed.exitCode, 0);
  assert.equal(confirmed.envelope.sections.stsuiBalances.status, "empty");
  assert.equal(confirmed.envelope.warnings.length, 0);

  const rowPresent = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [{ tokenName: "STSUI", balance: "2500000000" }] })).sdk,
    getBalance: balanceOf({ "0x2::sui::SUI": "5", [STSUI]: "999" }),
  });
  assert.equal(rowPresent.exitCode, 0);
  assert.equal(rowPresent.envelope.sections.stsuiBalances.items.stsui.amountBase, "2500000000");
  assert.equal(rowPresent.envelope.sections.stsuiBalances.items.sui.amountBase, "5");
  assert.deepEqual(
    rowPresent.calls
      .filter((x) => x.method === "core.getBalance")
      .map((x) => /** @type {any} */ (x.args[0]).coinType),
    ["0x2::sui::SUI"],
  );
  // A gRPC failure during the cross-check is unknown (exit 4), not a zero.
  const grpcDown = await runStsuiScript(balances, ["--json", "--address", SENDER], {
    sdk: (await lstInfoSdk({ getBalances: [] })).sdk,
    getBalance: new Error("UNAVAILABLE: connection refused"),
  });
  assert.equal(grpcDown.exitCode, 4, grpcDown.stdout);
  assert.equal(grpcDown.envelope.sections.stsuiBalances.status, "unknown");
  assert.match(grpcDown.envelope.sections.stsuiBalances.cause, /connection refused/);
});
