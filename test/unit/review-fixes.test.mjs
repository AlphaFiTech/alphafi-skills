// @ts-check
// Implement-review fixes (2026-08-30, T71): the dedicated V-item tests the
// review asked for by name (m7) — SPEC-ASK-002 V10 cache_bypass (alphalend
// instance), SPEC-ASK-004 V12 hosts_doc, SPEC-ASK-006 V5 write-side
// ignore_cache — plus two custody checks: only `keys.mjs` reads the value of
// `SUI_PRIVATE_KEY`, and the integration setup aborts when the key is set
// (SPEC-ASK-007 V3, `test/integration/helpers.mjs`). Offline; the only
// process spawned is `node` on a local module with a synthetic variable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import * as positions from "../../skills/alphafi-alphalend/scripts/positions.mjs";
import { HOSTS } from "../../skills/alphafi-sui-setup/scripts/check-env.mjs";
import * as stake from "../../skills/alphafi-stsui/scripts/stake.mjs";
import * as unstake from "../../skills/alphafi-stsui/scripts/unstake.mjs";
import { HOSTS_BY_SKILL, REPO_ROOT, SKILL_NAMES, parseFrontmatter } from "../checks/lib.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  SENDER,
  loadMarketsFixture,
  loadPortfolioFixture,
  runAlphalendScript,
} from "./alphalend-harness.mjs";
import { LST_INFO, balanceOf, callsOf, lstInfoSdk, runStsuiScript } from "./stsui-harness.mjs";
import { makeTxStub } from "./write-harness.mjs";

test("cache_bypass (SPEC-ASK-002 V10, alphalend instance): positions.mjs reads the markets with getAllMarkets({ useCache: false }) and the portfolio fresh from the cap id on every run — two runs, two uncached reads each, nothing served from the first run (REQ-ASK-020, 048)", async () => {
  const fx = await loadMarketsFixture();
  const pf = await loadPortfolioFixture("two-cap");
  /** @type {any[]} */
  const marketCalls = [];
  /** @type {any[]} */
  const portfolioCalls = [];
  const sdk = {
    getAllMarkets: (/** @type {any} */ o) => {
      marketCalls.push(o);
      return fx.markets;
    },
    fetchCoinMetadataMap: fx.coinMetadataMap,
    getUserPortfolioFromPositionCapId: (/** @type {any} */ capId) => {
      portfolioCalls.push(capId);
      return pf.portfolio;
    },
  };
  for (let i = 0; i < 2; i++) {
    const r = await runAlphalendScript(positions, ["--json", "--address", SENDER], {
      sdk,
      caps: pf.caps,
    });
    assert.equal(r.exitCode, 0, r.stdout);
  }
  assert.deepEqual(marketCalls, [{ useCache: false }, { useCache: false }]);
  assert.equal(portfolioCalls.length, 2);
});

test("hosts_doc (SPEC-ASK-004 V12 / SPEC-ASK-001 §D3.2): one host list per skill — check-env HOSTS, HOSTS_BY_SKILL (check:frontmatter), every SKILL.md compatibility, README §Prerequisites and alphafi-sui-setup/SKILL.md name the same hosts, ws.stsui.com included for alphalend (REQ-ASK-008, 042, 045)", () => {
  const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
  const setup = readFileSync(join(REPO_ROOT, "skills", "alphafi-sui-setup", "SKILL.md"), "utf8");
  const envDoc = readFileSync(
    join(REPO_ROOT, "skills", "alphafi-sui-setup", "references", "environment.md"),
    "utf8",
  );
  /** The bare host name of a HOSTS entry (`api.alphafi.xyz (USD TVL only)` ⇒ `api.alphafi.xyz`). */
  const bare = (/** @type {string} */ h) => /[a-z0-9.-]+\.[a-z]+(?::\d+)?/.exec(h)?.[0] ?? h;
  /** "Sui GraphQL" in a doc row or HOSTS entry stands for graphql.mainnet.sui.io (SPEC-ASK-001 §D3.2 table). */
  const mentions = (/** @type {string} */ text, /** @type {string} */ host) =>
    text.includes(host) || (host === "graphql.mainnet.sui.io" && text.includes("Sui GraphQL"));
  assert.deepEqual([...Object.keys(HOSTS)].sort(), [...SKILL_NAMES].sort());
  for (const skill of SKILL_NAMES) {
    const named = HOSTS[skill].map(bare).filter((h) => h.includes("."));
    const hostsText = HOSTS[skill].join(", ");
    const compat = String(
      parseFrontmatter(readFileSync(join(REPO_ROOT, "skills", skill, "SKILL.md"), "utf8")).data
        .compatibility,
    );
    // The row of the skill in the host table: the LAST `| \`<skill>\`` row of the file
    // (README's first such row is the "What this is" SDK table, not the host list).
    const rowOf = (/** @type {string} */ text) =>
      text
        .split("\n")
        .filter((l) => l.startsWith(`| \`${skill}\``))
        .at(-1) ?? "";
    for (const host of named) {
      assert.ok(mentions(compat, host), `${skill} compatibility names ${host}`);
      assert.ok(
        mentions(rowOf(readme), host),
        `README prerequisites row for ${skill} names ${host}`,
      );
      assert.ok(mentions(rowOf(setup), host), `setup SKILL.md host row for ${skill} names ${host}`);
      assert.ok(
        mentions(rowOf(envDoc), host),
        `environment.md host row for ${skill} names ${host}`,
      );
    }
    for (const host of HOSTS_BY_SKILL[skill]) {
      assert.ok(
        mentions(hostsText, host),
        `HOSTS_BY_SKILL ${skill} host ${host} is in check-env HOSTS`,
      );
      assert.ok(mentions(compat, host), `${skill} compatibility names ${host}`);
    }
  }
  assert.ok(HOSTS["alphafi-alphalend"].some((h) => h.startsWith("ws.stsui.com")));
  assert.ok(HOSTS_BY_SKILL["alphafi-alphalend"].includes("ws.stsui.com"));
});

test("ignore_cache (SPEC-ASK-006 V5, write side): stake.mjs and unstake.mjs pre-flights call stSuiExchangeRate(LST_INFO, true) and getFees(LST_INFO, true) — ignoreCache on every write, never the cached value (REQ-ASK-048)", async () => {
  /** @type {[any, string[]][]} */
  const cases = [
    [stake, ["--json", "--address", SENDER, "--amount", "0.01"]],
    [unstake, ["--json", "--address", SENDER, "--amount", "0.01"]],
  ];
  for (const [script, argv] of cases) {
    const s = await lstInfoSdk({
      getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
      mint: () => makeTxStub().tx,
      redeem: () => makeTxStub().tx,
    });
    const r = await runStsuiScript(script, argv, {
      sdk: s.sdk,
      simulation: await loadFixture("simulation-14657220.json"),
      getBalance: balanceOf("1000000000"),
    });
    assert.deepEqual(callsOf(r.sdkCalls, "stSuiExchangeRate")[0]?.args, [LST_INFO, true]);
    assert.deepEqual(callsOf(r.sdkCalls, "getFees")[0]?.args, [LST_INFO, true]);
  }
});

test("key_reader_single (SPEC-ASK-003 §D2): only skills/alphafi-sui-setup/scripts/lib/keys.mjs reads the value of SUI_PRIVATE_KEY; env.mjs tests presence only through readVar; no other runtime file dereferences the variable (REQ-ASK-050, 051)", () => {
  /** @type {string[]} */
  const files = [];
  const walk = (/** @type {string} */ dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".mjs")) files.push(p);
    }
  };
  walk(join(REPO_ROOT, "skills"));
  const valueRead = /(?:\.|\[["'])SUI_PRIVATE_KEY(?:["']\])?(?!\s*!==\s*undefined)/;
  const readers = files.filter((f) => {
    const code = readFileSync(f, "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
      .join("\n");
    return valueRead.test(code);
  });
  assert.deepEqual(
    readers.map((f) => f.slice(REPO_ROOT.length + 1)),
    ["skills/alphafi-sui-setup/scripts/lib/keys.mjs"],
  );
  const envSource = readFileSync(
    join(REPO_ROOT, "skills", "alphafi-sui-setup", "scripts", "lib", "env.mjs"),
    "utf8",
  );
  const envMentions = envSource.match(/SUI_PRIVATE_KEY/g) ?? [];
  const presenceOnly = envSource.match(/readVar\(vars, "SUI_PRIVATE_KEY"\) !== undefined/g) ?? [];
  assert.equal(presenceOnly.length, 1);
  // Every other mention in env.mjs is a comment.
  const codeMentions = envSource
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && l.includes("SUI_PRIVATE_KEY"));
  assert.equal(codeMentions.length, 1, envMentions.join(" | "));
});

test("integration_setup_aborts (SPEC-ASK-007 V3): importing test/integration/helpers.mjs with SUI_PRIVATE_KEY set throws before anything else happens; without it the import succeeds (REQ-ASK-077)", () => {
  const helper = join(REPO_ROOT, "test", "integration", "helpers.mjs");
  const run = (/** @type {Record<string, string>} */ extra) =>
    spawnSync(
      process.execPath,
      ["-e", `import(${JSON.stringify(helper)}).then(() => process.exit(0))`],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...extra },
      },
    );
  const withKey = run({ SUI_PRIVATE_KEY: "suipriv" + "key1" + "q".repeat(50) });
  assert.notEqual(withKey.status, 0);
  assert.match(
    withKey.stderr,
    /SUI_PRIVATE_KEY is set in the environment — the integration suite never signs/,
  );
  const without = run({});
  assert.equal(without.status, 0, without.stderr);
});
