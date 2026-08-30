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
    SUI_PRIVATE_KEY: "suipriv" + "key1" + "q".repeat(50),
    SUI_RPC_TOKEN: "tok",
    SUI_KEYSTORE_PATH: "/nope",
  });
  assert.equal(withKey.hasKey, true);
  assert.equal(JSON.stringify(withKey).includes("key1"), false);
  assert.equal(JSON.stringify(withKey).includes("tok"), false);
  assert.equal(JSON.stringify(withKey).includes("/nope"), false);
  assert.equal(resolveEnv({ SUI_PRIVATE_KEY: "" }).hasKey, false);
});

// ---------------------------------------------------------------------------
// V8 probe_mapping (REQ-ASK-043): the lazy getReferenceGasPrice probe maps
// transport failures to exit 3 E_RPC_NOT_GRPC / E_RPC_UNREACHABLE.
// ---------------------------------------------------------------------------
import { createClient, mapProbeError } from "../../skills/alphafi-sui-setup/scripts/lib/client.mjs";
import { makeClientStub } from "../helpers/index.mjs";

/** Minimal stand-in for @protobuf-ts RpcError: `code` is the gRPC status name. */
class RpcErrorLike extends Error {
  /** @param {string} message @param {string} code */
  constructor(message, code) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

test("probe_mapping: the client is constructed once, lazily, with { network, baseUrl } and probed on first use (REQ-ASK-038, 043)", async () => {
  const { client: stub, calls } = makeClientStub({
    getReferenceGasPrice: { referenceGasPrice: "100" },
  });
  /** @type {any[]} */
  const constructed = [];
  const env = resolveEnv({});
  const handle = createClient(env, {
    factory: (opts) => {
      constructed.push(opts);
      return stub;
    },
  });
  assert.equal(constructed.length, 0, "no construction before first use");
  const c1 = handle.get();
  const c2 = handle.get();
  assert.equal(c1, c2);
  assert.deepEqual(constructed, [{ network: "mainnet", baseUrl: MAINNET_GRPC_URL }]);
  assert.equal(await handle.referenceGasPrice(), "100");
  assert.equal(await handle.referenceGasPrice(), "100");
  assert.equal(
    calls.filter((c) => c.method === "core.getReferenceGasPrice").length,
    1,
    "probe runs once",
  );
});

test("probe_mapping: HTTP/JSON answers ⇒ exit 3 E_RPC_NOT_GRPC with the gRPC hint (REQ-ASK-043)", async () => {
  const url = "https://fullnode.mainnet.sui.io:443";
  const jsonBody = new RpcErrorLike(
    "unexpected response content type: application/json",
    "INTERNAL",
  );
  for (const err of [
    jsonBody,
    new RpcErrorLike("Not Found", "UNIMPLEMENTED"),
    new RpcErrorLike("Method Not Allowed", "UNKNOWN"),
    Object.assign(new Error("Unexpected token < in JSON"), { status: 404 }),
    Object.assign(new Error("Bad Request"), { statusCode: 400 }),
  ]) {
    const mapped = mapProbeError(err, url);
    assert.equal(mapped.code, "E_RPC_NOT_GRPC", err.message);
    assert.equal(mapped.exitCode, 3);
    assert.match(mapped.message, /answered as JSON-RPC or HTTP/);
    assert.match(mapped.message, /SUI_RPC_URL must be a gRPC endpoint/);
    assert.match(mapped.message, /public fullnode JSON-RPC is deprecated/);
    assert.ok(mapped.message.includes(url));
  }
  // Through the lazy probe itself.
  const { client: stub } = makeClientStub({ getReferenceGasPrice: jsonBody });
  const handle = createClient(resolveEnv({}), { factory: () => stub });
  await assert.rejects(
    handle.referenceGasPrice(),
    (/** @type {any} */ e) => e.code === "E_RPC_NOT_GRPC" && e.exitCode === 3,
  );
});

test("probe_mapping: DNS / connection / timeout failures ⇒ exit 3 E_RPC_UNREACHABLE naming the URL (REQ-ASK-043)", async () => {
  const url = "https://grpc.invalid:443";
  for (const err of [
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND grpc.invalid"), { code: "ENOTFOUND" }),
    }),
    Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }),
    new RpcErrorLike("timeout 30000 ms exceeded", "DEADLINE_EXCEEDED"),
    new RpcErrorLike("upstream connect error", "UNAVAILABLE"),
    Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
  ]) {
    const mapped = mapProbeError(err, url);
    assert.equal(mapped.code, "E_RPC_UNREACHABLE", err.message);
    assert.equal(mapped.exitCode, 3);
    assert.ok(mapped.message.includes(url));
    assert.ok(mapped.message.includes(err.message) || mapped.message.includes("ENOTFOUND"));
  }
  const { client: stub } = makeClientStub({
    getReferenceGasPrice: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
  const handle = createClient(resolveEnv({ SUI_RPC_URL: url }), { factory: () => stub });
  await assert.rejects(
    handle.referenceGasPrice(),
    (/** @type {any} */ e) => e.code === "E_RPC_UNREACHABLE",
  );
  // An empty reference gas price (gRPC answered but with no epoch data) is not a gRPC endpoint we can use.
  const { client: empty } = makeClientStub({ getReferenceGasPrice: { referenceGasPrice: "" } });
  await assert.rejects(
    createClient(resolveEnv({}), { factory: () => empty }).referenceGasPrice(),
    (/** @type {any} */ e) => e.code === "E_RPC_NOT_GRPC",
  );
});

// ---------------------------------------------------------------------------
// V12 unknown_vs_empty (REQ-ASK-025): SDK stub returning undefined / throwing
// / the stsui "0" sentinel ⇒ exit 4 `status: "unknown"` with a cause naming
// the host; empty array ⇒ exit 0 `status: "empty"`.
// ---------------------------------------------------------------------------
import {
  readSections,
  createEnvelope,
  finalizeEnvelope,
} from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { makeAlphalendStub, makeStsuiStub } from "../helpers/index.mjs";

function freshEnvelope() {
  return createEnvelope({
    skill: "alphafi-alphalend",
    script: "positions.mjs",
    journey: "R1",
    network: "mainnet",
    mode: "read",
  });
}

test("unknown_vs_empty: undefined ⇒ exit 4 unknown naming api.alphalend.xyz (REQ-ASK-025)", async () => {
  const { sdk } = makeAlphalendStub({ getUserPortfolio: undefined });
  const envelope = freshEnvelope();
  await readSections(envelope, [
    { name: "alphalend", host: "api.alphalend.xyz", read: () => sdk.getUserPortfolio("0x1") },
  ]);
  finalizeEnvelope(envelope);
  assert.equal(envelope.exitCode, 4);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.sections?.alphalend.status, "unknown");
  assert.match(String(envelope.sections?.alphalend.cause), /api\.alphalend\.xyz/);
  assert.equal(envelope.errors[0].code, "E_UPSTREAM");
  assert.match(envelope.errors[0].message, /api\.alphalend\.xyz/);
});

test("unknown_vs_empty: a throw ⇒ unknown with the SDK's console.error noise quoted as cause (REQ-ASK-025)", async () => {
  const { sdk } = makeAlphalendStub({
    getUserPortfolio: () => {
      console.error("GraphQL request failed: 502 Bad Gateway");
      throw new Error("boom from sdk");
    },
  });
  const envelope = freshEnvelope();
  await readSections(envelope, [
    { name: "alphalend", host: "api.alphalend.xyz", read: () => sdk.getUserPortfolio("0x1") },
  ]);
  finalizeEnvelope(envelope);
  assert.equal(envelope.exitCode, 4);
  const section = envelope.sections?.alphalend;
  assert.equal(section.status, "unknown");
  assert.match(section.cause, /boom from sdk/);
  assert.match(section.cause, /502 Bad Gateway/);
  assert.match(section.cause, /api\.alphalend\.xyz/);
});

test('unknown_vs_empty: the stsui "0" / "Infinity" sentinels ⇒ unknown naming the GraphQL host (REQ-ASK-025)', async () => {
  for (const sentinel of ["0", "Infinity"]) {
    const { sdk } = makeStsuiStub({ getApy: sentinel });
    const envelope = freshEnvelope();
    await readSections(envelope, [
      { name: "apy", host: "graphql.mainnet.sui.io", read: () => sdk.getApy() },
    ]);
    finalizeEnvelope(envelope);
    assert.equal(envelope.exitCode, 4, sentinel);
    assert.equal(envelope.sections?.apy.status, "unknown");
    assert.match(envelope.sections?.apy.cause, /graphql\.mainnet\.sui\.io/);
    assert.match(envelope.sections?.apy.cause, new RegExp(`"${sentinel}"`));
  }
});

test("unknown_vs_empty: [] ⇒ exit 0 status empty; a value ⇒ status ok; sections keep their order (REQ-ASK-025)", async () => {
  const { sdk } = makeAlphalendStub({ getUserPortfolio: [], getAllMarkets: [{ marketId: 1 }] });
  const envelope = freshEnvelope();
  await readSections(envelope, [
    { name: "positions", host: "api.alphalend.xyz", read: () => sdk.getUserPortfolio("0x1") },
    { name: "markets", host: "api.alphalend.xyz", read: () => sdk.getAllMarkets() },
    {
      name: "balance",
      host: "fullnode",
      read: async () => ({ coinType: "0x2::sui::SUI", balance: "0" }),
    },
    { name: "map", host: "fullnode", read: async () => new Map() },
  ]);
  finalizeEnvelope(envelope);
  assert.equal(envelope.exitCode, 0);
  assert.equal(envelope.ok, true);
  assert.deepEqual(envelope.sections?.positions, { status: "empty", items: [] });
  assert.deepEqual(envelope.sections?.markets, { status: "ok", items: [{ marketId: 1 }] });
  assert.deepEqual(envelope.sections?.balance, {
    status: "ok",
    coinType: "0x2::sui::SUI",
    balance: "0",
  });
  assert.deepEqual(envelope.sections?.map, { status: "empty", items: [] });
  assert.deepEqual(Object.keys(envelope.sections ?? {}), [
    "positions",
    "markets",
    "balance",
    "map",
  ]);
  assert.deepEqual(envelope.errors, []);
});
