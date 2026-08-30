// @ts-check
// SPEC-ASK-007 §D1 matrix row `env-and-probe.test.mjs`: SPEC-ASK-002 V7
// env_semantics, V8 probe_mapping, V12 unknown_vs_empty (REQ-ASK-025, 042,
// 043, 044, 050). V10 (cache bypass) is domain-owned (Q-PLAN-ASK-H).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  resolveEnv,
  sdkOptions,
  MAINNET_GRPC_URL,
} from "../../skills/alphafi-sui-setup/scripts/lib/env.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";

const ADDR = "0x" + "ab".repeat(32);

/** @param {() => unknown} fn @param {string} code @returns {ScriptError} */
function expectScriptError(fn, code) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ScriptError, `expected ScriptError, got ${String(e)}`);
    assert.equal(e.code, code);
    return e;
  }
  assert.fail("expected a throw");
}

test("env_semantics: both variables unset ⇒ mainnet and the gRPC default endpoint (REQ-ASK-042)", () => {
  const env = resolveEnv({});
  assert.equal(env.network, "mainnet");
  assert.equal(env.rpcUrl, MAINNET_GRPC_URL);
  assert.equal(env.rpcUrl, "https://fullnode.mainnet.sui.io:443");
  assert.equal(env.hasKey, false);
  assert.equal(env.address, undefined);
  assert.equal(env.graphqlUrl, undefined);
  assert.equal(env.alphafiApiUrl, undefined);
});

test("env_semantics: SUI_NETWORK=testnet without SUI_RPC_URL ⇒ exit 2 naming the variable, before any client (REQ-ASK-042, 050)", () => {
  const err = expectScriptError(() => resolveEnv({ SUI_NETWORK: "testnet" }), "E_USAGE");
  assert.equal(err.exitCode, 2);
  assert.match(err.message, /SUI_RPC_URL is required when SUI_NETWORK=testnet/);
  // With the URL set, testnet is accepted best-effort (REQ-ASK-050).
  const env = resolveEnv({
    SUI_NETWORK: "testnet",
    SUI_RPC_URL: "https://grpc.testnet.example:443",
  });
  assert.equal(env.network, "testnet");
  assert.equal(env.rpcUrl, "https://grpc.testnet.example:443");
});

test("env_semantics: SUI_NETWORK=foo ⇒ exit 2 (REQ-ASK-042)", () => {
  const err = expectScriptError(() => resolveEnv({ SUI_NETWORK: "foo" }), "E_USAGE");
  assert.equal(err.exitCode, 2);
  assert.match(err.message, /SUI_NETWORK/);
  assert.match(err.message, /mainnet|testnet/);
});

test("env_semantics: override values reach the SDK constructor options (REQ-ASK-044, 050)", () => {
  const env = resolveEnv({
    SUI_NETWORK: "testnet",
    SUI_RPC_URL: "https://grpc.example:443",
    SUI_GRAPHQL_URL: "https://gql.example/graphql",
    ALPHAFI_API_URL: "https://api.example",
  });
  /** @type {any[]} */
  const constructed = [];
  class AlphaFiSdkStub {
    /** @param {any} opts */
    constructor(opts) {
      constructed.push(opts);
    }
  }
  const opts = sdkOptions(env);
  new AlphaFiSdkStub(opts);
  assert.equal(constructed[0].network, "testnet");
  assert.equal(constructed[0].graphqlUrl, "https://gql.example/graphql");
  assert.equal(constructed[0].apiBaseUrl, "https://api.example");
  // grpcUrl is passed even at the v1 pins (ignored there; activates on re-pin).
  assert.equal(constructed[0].grpcUrl, "https://grpc.example:443");
  // stsui-sdk uses setConf("testing") for testnet (SPEC-ASK-002 §D2).
  assert.equal(opts.stsuiConf, "testing");
  assert.equal(sdkOptions(resolveEnv({})).stsuiConf, "mainnet");
  assert.equal(sdkOptions(resolveEnv({})).graphqlUrl, undefined);
});

test("env_semantics: sender is --address > SUI_ADDRESS, normalized; key presence only, value never stored (REQ-ASK-046, 051)", () => {
  const short = "0x1";
  const envFlag = resolveEnv({ SUI_ADDRESS: ADDR }, { address: short });
  assert.equal(envFlag.address, "0x" + "0".repeat(63) + "1");
  const envVar = resolveEnv({ SUI_ADDRESS: ADDR });
  assert.equal(envVar.address, ADDR);
  expectScriptError(() => resolveEnv({}, { address: "not-an-address" }), "E_USAGE");
  // The key is never copied into RuntimeEnv; reserved variables are not read.
  const withKey = resolveEnv({
    SUI_PRIVATE_KEY: "suiprivkey1" + "q".repeat(50),
    SUI_RPC_TOKEN: "tok",
    SUI_KEYSTORE_PATH: "/nope",
  });
  assert.equal(withKey.hasKey, true);
  assert.equal(JSON.stringify(withKey).includes("suiprivkey"), false);
  assert.equal(JSON.stringify(withKey).includes("tok"), false);
  assert.equal(JSON.stringify(withKey).includes("/nope"), false);
  assert.equal(resolveEnv({ SUI_PRIVATE_KEY: "" }).hasKey, false);
});
