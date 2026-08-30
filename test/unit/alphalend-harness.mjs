// @ts-check
// Non-test helper (no `.test.mjs` suffix, not collected) owned with the
// Chunk 4 test files: runs a REAL `alphafi-alphalend` script end to end
// through its exported `run(options)` against the Chunk 0 client stub and
// the alphalend SDK stub (test/helpers), with captured stdout/stderr, an
// optional scripted TTY and throwaway keys supplied only through `envVars`.
// Nothing here touches the network.
import {
  captureOutput,
  loadFixture,
  makeAlphalendStub,
  makeClientStub,
  makeTty,
} from "../helpers/index.mjs";

export const SENDER = "0x" + "a".repeat(64);
export const SUI = "0x2::sui::SUI";
export const NOW = "2026-08-30T10:11:12.000Z";
/** Two synthetic PositionCap ids (oldest first, as getUserPositionCapIds sorts them). */
export const CAP_OLD = "0x" + "c1".repeat(32);
export const CAP_NEW = "0x" + "c2".repeat(32);
/** A synthetic PositionCap id the address does NOT own. */
export const CAP_FOREIGN = "0x" + "c9".repeat(32);

/**
 * @typedef {import("../helpers/client-stub.mjs").RecordedCall} RecordedCall
 * @typedef {import("../helpers/client-stub.mjs").StubResult} StubResult
 * @typedef {import("../../skills/alphafi-alphalend/scripts/lib/sdk.mjs").AlphalendHandle} AlphalendHandle
 */

/**
 * Load the pinned markets fixture in the shape the SDK returns: the
 * `MarketData[]` (Decimal fields as strings — every consumer stringifies
 * them) and the `Map<coinType, CoinMetadata>`.
 */
export async function loadMarketsFixture() {
  const fx = await loadFixture("markets-34.json");
  /** @type {Map<string, any>} */
  const coinMetadataMap = new Map();
  for (const c of fx.coinMetadata) coinMetadataMap.set(c.coinType, c);
  return { markets: /** @type {any[]} */ (fx.markets), coinMetadataMap };
}

/**
 * Load a `portfolio-<name>.json` fixture: `{ caps: string[], portfolio }`
 * where `portfolio` is a `UserPortfolio` with the two amount maps as
 * plain objects (converted to `Map<number, string>` here, the SDK's key
 * type) or `null` for the SDK's `undefined` answer.
 * @param {string} name e.g. "two-cap"
 */
export async function loadPortfolioFixture(name) {
  const fx = await loadFixture(`portfolio-${name}.json`);
  /** @type {any} */
  let portfolio = fx.portfolio ?? undefined;
  if (portfolio) {
    portfolio = { ...portfolio };
    for (const k of ["suppliedAmounts", "borrowedAmounts"]) {
      const m = new Map();
      for (const [id, v] of Object.entries(portfolio[k] ?? {})) m.set(Number(id), v);
      portfolio[k] = m;
    }
  }
  return { caps: /** @type {string[]} */ (fx.caps ?? []), portfolio };
}

/**
 * An injectable `AlphalendHandle` over the recording SDK stub.
 * @param {{ sdk?: Record<string, StubResult>, caps?: string[] | Error, maxU64?: bigint }} [setup]
 */
export function makeAlphalendHandle(setup = {}) {
  const stub = makeAlphalendStub(setup.sdk ?? {});
  /** @type {RecordedCall[]} */
  const capCalls = [];
  /** @type {AlphalendHandle} */
  const handle = {
    async get() {
      return stub.sdk;
    },
    async positionCapIds(address) {
      capCalls.push({ method: "getUserPositionCapIds", args: [address] });
      if (setup.caps instanceof Error) throw setup.caps;
      return [...(setup.caps ?? [])];
    },
    MAX_U64: setup.maxU64 ?? 18446744073709551615n,
  };
  return { handle, sdkCalls: stub.calls, capCalls };
}

/**
 * Run a real script module's `run(options)`.
 * @param {{ run: (options?: any) => Promise<number> }} script
 * @param {string[]} argv
 * @param {{
 *   sdk?: Record<string, StubResult>,
 *   caps?: string[] | Error,
 *   simulation?: unknown, simulations?: unknown[],
 *   execution?: unknown, getBalance?: StubResult,
 *   envVars?: Record<string, string>,
 *   tty?: { isTTY?: boolean, answers?: string[], stdoutIsTTY?: boolean },
 * }} [setup]
 */
export async function runAlphalendScript(script, argv, setup = {}) {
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
  const { handle, sdkCalls, capCalls } = makeAlphalendHandle({ sdk: setup.sdk, caps: setup.caps });
  const tty = makeTty({ isTTY: setup.tty?.isTTY ?? false, answers: setup.tty?.answers ?? [] });
  let constructed = 0;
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
      alphalend: handle,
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
    sdkCalls,
    capCalls,
    constructed,
    /** @type {any} */
    envelope: json,
  };
}
