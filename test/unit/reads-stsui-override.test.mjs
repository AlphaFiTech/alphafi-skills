// @ts-check
// Chunk 9 (T66 finding) — `SUI_GRAPHQL_URL` propagation into @alphafi/stsui-sdk
// 2.0.3, whose package entry does not re-export `setGraphQLUrl` (it lives in
// the unexported `common/graphql.js`; the `exports` map allows only "."). The
// handle must reach the internal module by file URL and, if that also fails,
// fail loudly naming the SDK — never `TypeError: mod.setGraphQLUrl is not a
// function` (observed live, docs/evidence/2026-08-30-endpoint-propagation.md).
// Family `reads-stsui*` (SPEC-ASK-007 §D1 row `reads-*.test.mjs`).
import assert from "node:assert/strict";
import { test } from "node:test";

import { makeStsuiStub } from "../helpers/index.mjs";
import { createStsuiHandle } from "../../skills/alphafi-stsui/scripts/lib/sdk.mjs";

const LST_INFO = "0x1adb343ab17b0f7d57e2ad1cd35ab8e21d9ab6d3b5c4f8c8cc4d2f2b1b2fd5f5";
const STSUI = "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";
/**
 * The recorder stub is a Proxy; hide `setGraphQLUrl` the way the 2.0.3
 * package entry does (every other free function stays recorded).
 * @param {any} sdk
 */
const withoutSetGraphQLUrl = (sdk) =>
  new Proxy(sdk, { get: (t, prop) => (prop === "setGraphQLUrl" ? undefined : t[prop]) });

const env = /** @type {any} */ ({
  network: "mainnet",
  rpcUrl: "https://fullnode.mainnet.sui.io:443",
  graphqlUrl: "https://gql.example.test/graphql",
  hasKey: false,
});

test("graphql_override_fallback: a stsui-sdk module without setGraphQLUrl ⇒ the handle applies the override through the internal graphql module loader, once, before getConf (REQ-ASK-044)", async () => {
  const stub = makeStsuiStub({ getConf: { LST_INFO, STSUI_COIN_TYPE: STSUI } });
  const bare = withoutSetGraphQLUrl(stub.sdk); // the 2.0.3 package entry shape
  /** @type {string[]} */
  const applied = [];
  let loads = 0;
  const handle = createStsuiHandle(env, {
    load: async () => bare,
    loadGraphql: async () => {
      loads++;
      return { setGraphQLUrl: (/** @type {string} */ url) => void applied.push(url) };
    },
  });
  const conf = await handle.conf();
  assert.deepEqual(conf, { LST_INFO, STSUI_COIN_TYPE: STSUI });
  assert.deepEqual(applied, ["https://gql.example.test/graphql"]);
  assert.equal(loads, 1);
  assert.deepEqual(
    stub.calls.map((c) => c.method),
    ["setConf", "getConf"],
    "the missing export is never called on the module",
  );
});

test("graphql_override_unavailable: neither the export nor the internal module offers setGraphQLUrl ⇒ the handle rejects naming @alphafi/stsui-sdk and SUI_GRAPHQL_URL, never a TypeError (REQ-ASK-044)", async () => {
  const stub = makeStsuiStub({ getConf: { LST_INFO, STSUI_COIN_TYPE: STSUI } });
  const bare = withoutSetGraphQLUrl(stub.sdk);
  const handle = createStsuiHandle(env, {
    load: async () => bare,
    loadGraphql: async () => {
      throw new Error("ERR_PACKAGE_PATH_NOT_EXPORTED");
    },
  });
  await assert.rejects(handle.get(), (err) => {
    assert.ok(!(err instanceof TypeError), "not a TypeError");
    assert.match(String(/** @type {Error} */ (err).message), /@alphafi\/stsui-sdk/);
    assert.match(String(/** @type {Error} */ (err).message), /SUI_GRAPHQL_URL/);
    return true;
  });
});

test("graphql_override_exported: a module that does export setGraphQLUrl keeps the direct path (no internal loader call) (REQ-ASK-044)", async () => {
  const stub = makeStsuiStub({ getConf: { LST_INFO, STSUI_COIN_TYPE: STSUI } });
  let loads = 0;
  const handle = createStsuiHandle(env, {
    load: async () => stub.sdk,
    loadGraphql: async () => {
      loads++;
      return {};
    },
  });
  await handle.get();
  assert.equal(loads, 0);
  assert.deepEqual(
    stub.calls.map((c) => c.method),
    ["setConf", "setGraphQLUrl", "getConf"],
  );
});

test('sdk_stdout_noise_captured: the SDK\'s console.log("error", …) during a read (stsui-sdk common/utils.js) never reaches stdout — `--json` stdout stays the envelope alone and the noise lands in the unknown cause (REQ-ASK-024, 025, 049)', async () => {
  const { runStsuiScript, lstInfoSdk } = await import("./stsui-harness.mjs");
  const info = await import("../../skills/alphafi-stsui/scripts/info.mjs");
  /** @type {unknown[][]} */
  const leaked = [];
  const originalLog = console.log;
  // The real stdout is the test reporter's channel, so the leak detector is
  // the process-level console.log: anything the SDK logs outside the read
  // capture window would land here.
  const detector = (/** @type {unknown[]} */ ...args) => void leaked.push(args);
  console.log = detector;
  let r;
  try {
    r = await runStsuiScript(info, ["--json"], {
      sdk: (
        await lstInfoSdk({
          fetchStSuiAPY: () => {
            console.log("error", new Error("boom from the SDK"));
            return "0";
          },
        })
      ).sdk,
    });
    assert.equal(console.log, detector, "console.log restored to the pre-read function");
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(leaked, [], "nothing reached the process-level console.log");
  assert.equal(r.exitCode, 4);
  assert.equal(r.envelope.sections.stsui.status, "unknown");
  assert.match(String(r.envelope.errors[0].cause), /apyPct: error boom from the SDK/);
});
