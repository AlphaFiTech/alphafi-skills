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
  // SUI_RPC_TOKEN → grpcToken (accepted but inert at the v1 pins; Q-IMPL-ASK-174), read
  // straight from the variables — never stored on RuntimeEnv (see env_semantics).
  assert.equal(sdkOptions(resolveEnv({}), {}).grpcToken, undefined);
  assert.equal(sdkOptions(resolveEnv({}), { SUI_RPC_TOKEN: "tok" }).grpcToken, "tok");
  assert.equal(sdkOptions(resolveEnv({}), { SUI_RPC_TOKEN: "" }).grpcToken, undefined);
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

// ---------------------------------------------------------------------------
// V8 probe_mapping — check-env half (T23, Chunk 3): `check-env.mjs` runs the
// probe eagerly and prints the reference gas price on the stub; a JSON-RPC
// answer ⇒ exit 3 with the gRPC hint; `--help` never constructs a client.
// ---------------------------------------------------------------------------
import { run as runCheckEnv, HOSTS } from "../../skills/alphafi-sui-setup/scripts/check-env.mjs";
import { captureOutput } from "../helpers/index.mjs";

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} envVars
 * @param {import("../helpers/client-stub.mjs").ClientStubResults} results
 */
async function runCheck(argv, envVars, results) {
  const { client: stub, calls } = makeClientStub(results);
  /** @type {unknown[]} */
  const constructed = [];
  const captured = await captureOutput((ctx) =>
    runCheckEnv({
      argv,
      envVars,
      stdout: ctx.stdout,
      stderr: ctx.stderr,
      stdoutIsTTY: false,
      clientFactory: (opts) => {
        constructed.push(opts);
        return stub;
      },
    }),
  );
  return {
    exitCode: captured.result,
    stdout: captured.stdout,
    stderr: captured.stderr,
    calls,
    constructed,
  };
}

test("probe_mapping (check-env): --help exits 0 and constructs no client (REQ-ASK-043, 049)", async () => {
  const r = await runCheck(["--help"], {}, {});
  assert.equal(r.exitCode, 0);
  assert.equal(r.constructed.length, 0);
  assert.equal(r.calls.length, 0);
  assert.match(r.stdout, /Usage: node skills\/alphafi-sui-setup\/scripts\/check-env\.mjs/);
  assert.match(r.stdout, /SUI_RPC_URL/);
  assert.match(r.stdout, /Exit codes:/);
});

test("probe_mapping (check-env): prints the reference gas price, presence-only key/address flags, Node version and the §D3.2 host list (REQ-ASK-042, 043)", async () => {
  const fakeKey = "suipriv" + "key1" + "q".repeat(50);
  const r = await runCheck(
    ["--json"],
    { SUI_PRIVATE_KEY: fakeKey, SUI_ADDRESS: ADDR },
    { getReferenceGasPrice: { referenceGasPrice: "100" } },
  );
  assert.equal(r.exitCode, 0, r.stdout + r.stderr);
  const envelope = JSON.parse(r.stdout);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.skill, "alphafi-sui-setup");
  assert.equal(envelope.script, "check-env.mjs");
  assert.equal(envelope.mode, "read");
  const e = envelope.sections.environment;
  assert.equal(e.status, "ok");
  assert.equal(e.network, "mainnet");
  assert.equal(e.rpcUrl, MAINNET_GRPC_URL);
  assert.equal(e.referenceGasPrice, "100");
  assert.equal(e.nodeVersion, process.version);
  assert.equal(e.suiAddressSet, true);
  assert.equal(e.suiPrivateKeySet, true);
  // The probe ran eagerly, exactly once, on a client built with the env.
  assert.equal(r.calls.filter((c) => c.method === "core.getReferenceGasPrice").length, 1);
  assert.deepEqual(r.constructed, [{ network: "mainnet", baseUrl: MAINNET_GRPC_URL }]);
  // Presence only: the key value never appears anywhere in the output.
  assert.equal((r.stdout + r.stderr).includes("key1"), false);
  // Host list per SPEC-ASK-001 §D3.2, keyed by skill.
  const hosts = envelope.sections.hosts;
  assert.equal(hosts.status, "ok");
  assert.deepEqual(Object.keys(HOSTS), [
    "alphafi-sui-setup",
    "alphafi-alphalend",
    "alphafi-vaults",
    "alphafi-stsui",
  ]);
  for (const [skill, list] of Object.entries(HOSTS)) assert.equal(hosts[skill], list.join(", "));
  assert.match(hosts["alphafi-sui-setup"], /fullnode\.mainnet\.sui\.io:443/);
  assert.match(
    hosts["alphafi-alphalend"],
    /graphql\.mainnet\.sui\.io.*api\.alphalend\.xyz.*api\.alphafi\.xyz/,
  );
  assert.match(hosts["alphafi-vaults"], /hermes\.pyth\.network/);
  assert.match(hosts["alphafi-stsui"], /api\.alphafi\.xyz/);
  assert.equal(hosts["alphafi-stsui"].includes("alphalend"), false);

  // Human rendering carries the same fields; unset variables are reported as absent.
  const h = await runCheck([], {}, { getReferenceGasPrice: { referenceGasPrice: "100" } });
  assert.equal(h.exitCode, 0);
  assert.match(h.stdout, /referenceGasPrice: 100/);
  assert.match(h.stdout, /suiAddressSet: false/);
  assert.match(h.stdout, /suiPrivateKeySet: false/);
  assert.match(h.stdout, /nodeVersion: v\d+/);
  assert.match(h.stdout, /fullnode\.mainnet\.sui\.io:443/);
  assert.match(h.stderr, /… probing/);
});

test("probe_mapping (check-env): a JSON-RPC URL ⇒ exit 3 E_RPC_NOT_GRPC with the gRPC hint; unreachable ⇒ E_RPC_UNREACHABLE (REQ-ASK-043)", async () => {
  const url = "https://fullnode.mainnet.sui.io:443";
  const json = await runCheck(
    ["--json"],
    { SUI_RPC_URL: url },
    {
      getReferenceGasPrice: new RpcErrorLike(
        "unexpected response content type: application/json",
        "INTERNAL",
      ),
    },
  );
  assert.equal(json.exitCode, 3);
  const envelope = JSON.parse(json.stdout);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.exitCode, 3);
  assert.equal(envelope.errors[0].code, "E_RPC_NOT_GRPC");
  assert.match(envelope.errors[0].message, /SUI_RPC_URL must be a gRPC endpoint/);
  assert.match(envelope.errors[0].message, /public fullnode JSON-RPC is deprecated/);
  assert.ok(envelope.errors[0].message.includes(url));
  assert.equal(envelope.sections?.environment?.referenceGasPrice, undefined);

  const down = await runCheck(
    [],
    { SUI_RPC_URL: "https://grpc.invalid:443" },
    {
      getReferenceGasPrice: Object.assign(new Error("getaddrinfo ENOTFOUND grpc.invalid"), {
        code: "ENOTFOUND",
      }),
    },
  );
  assert.equal(down.exitCode, 3);
  assert.match(down.stdout, /E_RPC_UNREACHABLE/);
  assert.match(down.stdout, /grpc\.invalid:443/);
});
