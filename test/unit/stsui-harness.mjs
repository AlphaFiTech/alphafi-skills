// @ts-check
// Non-test helper (no `.test.mjs` suffix, not collected) owned with the
// Chunk 6 test files: runs a REAL `alphafi-stsui` script end to end through
// its exported `run(options)` against the Chunk 0 client stub and the
// `@alphafi/stsui-sdk` stub (test/helpers), with captured stdout/stderr, an
// optional scripted TTY and throwaway keys supplied only through `envVars`.
// The stub module is handed to the script's own `createStsuiHandle` through
// `loadStsui`, so `setConf` / `setGraphQLUrl` / `getConf` are exercised by
// production code and recorded. Nothing here touches the network.
import {
  captureOutput,
  loadFixture,
  makeClientStub,
  makeStsuiStub,
  makeTty,
} from "../helpers/index.mjs";

export const SENDER = "0x" + "a".repeat(64);
export const SUI = "0x2::sui::SUI";
export const SUI_LONG = "0x" + "0".repeat(63) + "2::sui::SUI";
export const STSUI =
  "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";
export const LST_INFO = "0x1adb343ab351458e151bc392fbf1558b3332467f23bda45ae67cd355a57fd5f5";
export const NOW = "2026-08-30T10:11:12.000Z";
export const GRAPHQL_MAINNET = "https://graphql.mainnet.sui.io/graphql";

/**
 * @typedef {import("../helpers/client-stub.mjs").RecordedCall} RecordedCall
 * @typedef {import("../helpers/client-stub.mjs").StubResult} StubResult
 */

/**
 * Stub results over the recorded `lst-info.json` snapshot: every stsui-sdk
 * read the scripts make answers the fixture value; `overrides` replace any
 * of them (a `"0"` sentinel, an `Error`, a function).
 * @param {Record<string, StubResult>} [overrides]
 */
export async function lstInfoSdk(overrides = {}) {
  const fx = await loadFixture("lst-info.json");
  return {
    fx,
    /** @type {Record<string, StubResult>} */
    sdk: {
      setConf: undefined,
      setGraphQLUrl: undefined,
      getConf: fx.conf,
      stSuiExchangeRate: fx.exchangeRate,
      fetchStSuiAPY: fx.apyPct,
      fetchStSuiAPR: fx.aprPct,
      fetchTotalSuiStaked: fx.totalStakedSui,
      getFees: fx.fees,
      getBalances: [],
      ...overrides,
    },
  };
}

/**
 * Run a real script module's `run(options)`.
 * @param {{ run: (options?: any) => Promise<number> }} script
 * @param {string[]} argv
 * @param {{
 *   sdk?: Record<string, StubResult>,
 *   simulation?: unknown, simulations?: unknown[],
 *   execution?: unknown, getBalance?: StubResult,
 *   envVars?: Record<string, string>,
 *   tty?: { isTTY?: boolean, answers?: string[], stdoutIsTTY?: boolean },
 * }} [setup]
 */
export async function runStsuiScript(script, argv, setup = {}) {
  const sims = setup.simulations ?? [
    setup.simulation ?? (await loadFixture("simulation-14657220.json")),
  ];
  let simCount = 0;
  const { client, calls } = makeClientStub({
    getReferenceGasPrice: { referenceGasPrice: "100" },
    simulateTransaction: () => sims[Math.min(simCount++, sims.length - 1)],
    executeTransaction: setup.execution,
    getBalance: setup.getBalance,
  });
  const stub = makeStsuiStub(setup.sdk ?? (await lstInfoSdk()).sdk);
  const tty = makeTty({ isTTY: setup.tty?.isTTY ?? false, answers: setup.tty?.answers ?? [] });
  let constructed = 0;
  let loaded = 0;
  const captured = await captureOutput(async (cap) =>
    script.run({
      argv,
      envVars: setup.envVars ?? {},
      stdout: cap.stdout,
      stderr: cap.stderr,
      stdin: tty.stdin,
      stdoutIsTTY: setup.tty?.stdoutIsTTY ?? setup.tty?.isTTY ?? false,
      cwd: cap.dir,
      now: () => new Date(NOW),
      clientFactory: () => {
        constructed++;
        return client;
      },
      loadStsui: async () => {
        loaded++;
        return stub.sdk;
      },
    }),
  );
  const json = argv.includes("--json") ? JSON.parse(captured.stdout) : undefined;
  return {
    exitCode: captured.result,
    stdout: captured.stdout,
    stderr: captured.stderr,
    files: captured.files,
    fileContents: captured.fileContents,
    calls,
    sdkCalls: stub.calls,
    constructed,
    loaded,
    /** @type {any} */
    envelope: json,
  };
}

/** gRPC getBalance stub: `balanceBase` for every coin (or a per-coin map by exact type). @param {string | Record<string, string>} balances */
export const balanceOf = (balances) => (/** @type {any} */ o) => {
  const base = typeof balances === "string" ? balances : (balances[o.coinType] ?? "0");
  return {
    balance: { coinType: o.coinType, balance: base, coinBalance: "0", addressBalance: "0" },
  };
};

/** The recorded stsui-sdk calls of one method. @param {RecordedCall[]} calls @param {string} method */
export const callsOf = (calls, method) => calls.filter((c) => c.method === method);
