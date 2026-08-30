// @ts-check
// Non-test helper (no `.test.mjs` suffix, not collected) owned with the
// Chunk 2 test files: runs a synthetic write journey end to end through
// `runScript` → `runWrite` against the Chunk 0 client stub, with an
// optional scripted TTY, a second simulation result for the --execute
// re-simulation, a mocked execution result and a mocked `getBalance`.
// Nothing here touches the network; keys are throwaway keys from
// test/helpers/keys.mjs supplied through `envVars`.
import { runWrite } from "../../skills/alphafi-sui-setup/scripts/lib/modes.mjs";
import { runScript } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { captureOutput, loadFixture, makeClientStub, makeTty } from "../helpers/index.mjs";

export const SENDER = "0x" + "a".repeat(64);
export const SUI = "0x2::sui::SUI";
export const STSUI =
  "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";
export const USDC =
  "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";
export const NOW = "2026-08-30T10:11:12.000Z";

/**
 * @typedef {import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} JourneySpec
 * @typedef {import("../../skills/alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} CliSpec
 * @typedef {{ method: string, args: unknown[] }} Call
 */

/**
 * Recording stand-in for the SDK-built `Transaction`. `build()` returns the
 * configured bytes; the bytes change after `setGasBudget` so a test can
 * prove the signer received the final build's output.
 * @param {{ budget?: string, budgets?: string[], price?: string, payment?: unknown[], senderPreset?: string, fullBytes?: Uint8Array, kindBytes?: Uint8Array }} [opts]
 */
export function makeTxStub(opts = {}) {
  /** @type {Call[]} */
  const calls = [];
  /** @type {string | undefined} */
  let sender = opts.senderPreset;
  // `budgets` = the builder budget produced by each successive full build
  // (simulate #1, simulate #2, …); the last one repeats.
  const budgets = opts.budgets ?? [opts.budget ?? "14757220"];
  let builds = 0;
  let budget = budgets[0];
  let explicitBudget = false;
  const fullBytes = opts.fullBytes ?? new Uint8Array([1, 2, 3, 4]);
  const kindBytes = opts.kindBytes ?? new Uint8Array([9, 9]);
  const tx = {
    setSenderIfNotSet(/** @type {string} */ s) {
      calls.push({ method: "setSenderIfNotSet", args: [s] });
      if (sender === undefined) sender = s;
    },
    setGasBudget(/** @type {string | bigint | number} */ b) {
      calls.push({ method: "setGasBudget", args: [b] });
      budget = String(b);
      explicitBudget = true;
    },
    getData() {
      return {
        version: 2,
        sender: sender ?? null,
        gasData: { budget, price: opts.price ?? "100", owner: null, payment: opts.payment ?? [] },
      };
    },
    async build(/** @type {{ client?: unknown, onlyTransactionKind?: boolean }} */ options = {}) {
      calls.push({ method: "build", args: [options] });
      if (sender === undefined && !options.onlyTransactionKind)
        throw new Error("Sender must be set to resolve CoinWithBalance");
      if (options.onlyTransactionKind) return kindBytes;
      if (!explicitBudget) {
        budget = budgets[Math.min(builds, budgets.length - 1)];
        builds++;
      }
      // Bytes encode the budget so byte-identity can be asserted.
      const tail = new TextEncoder().encode(`|budget=${budget}`);
      const out = new Uint8Array(fullBytes.length + tail.length);
      out.set(fullBytes);
      out.set(tail, fullBytes.length);
      return out;
    },
  };
  return { tx, calls };
}

/**
 * A synthetic journeySpec; `extra` overrides any field.
 * @param {ReturnType<typeof makeTxStub>["tx"]} tx
 * @param {Partial<JourneySpec>} [extra]
 * @returns {JourneySpec}
 */
export function makeJourney(tx, extra = {}) {
  return {
    skill: "alphafi-stsui",
    script: "stake.mjs",
    journey: "W8",
    coin: { symbol: "SUI", coinType: SUI, decimals: 9 },
    targets: { lst: "stSUI" },
    coins: {
      [SUI]: { symbol: "SUI", decimals: 9 },
      [STSUI]: { symbol: "stSUI", decimals: 9 },
      [USDC]: { symbol: "USDC", decimals: 6 },
    },
    async build() {
      return tx;
    },
    expectedDebits: (rt) =>
      /** @type {Record<string, import("../../skills/alphafi-sui-setup/scripts/lib/guardrails.mjs").ExpectedDebit>} */ (
        rt.amount ? { [SUI]: rt.amount.base } : {}
      ),
    sideEffects: () => [
      {
        code: "SUI_FROM_GAS_COIN",
        text: "SUI is split from the gas coin: the sender needs amount + gas.",
      },
    ],
    ...extra,
  };
}

/** @param {Partial<CliSpec>} [extra] @returns {CliSpec} */
export function makeSpec(extra = {}) {
  return {
    skill: "alphafi-stsui",
    script: "stake.mjs",
    journey: "W8",
    kind: "write",
    description: "Stake SUI for stSUI (synthetic journey).",
    defaults: { maxDeviationBps: 10 },
    ...extra,
  };
}

/**
 * Run a synthetic write end to end.
 * @param {string[]} argv
 * @param {{
 *   spec?: CliSpec,
 *   journey: JourneySpec,
 *   simulation?: unknown,             // simulate #1 result (fixture or raw); default simulation-14657220.json
 *   simulations?: unknown[],          // successive results for simulate #1, #2, …
 *   execution?: unknown,              // core.executeTransaction result
 *   getBalance?: unknown,             // core.getBalance result
 *   envVars?: Record<string, string>,
 *   deps?: Record<string, unknown>,
 *   tty?: { isTTY?: boolean, answers?: string[], stdoutIsTTY?: boolean },
 * }} setup
 */
export async function runSyntheticWrite(argv, setup) {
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
  const tty = makeTty({ isTTY: setup.tty?.isTTY ?? false, answers: setup.tty?.answers ?? [] });
  let constructed = 0;
  const captured = await captureOutput(async (cap) => {
    const exitCode = await runScript(
      setup.spec ?? makeSpec(),
      (rt) =>
        runWrite(setup.journey, rt.flags, rt.env, {
          client: rt.client,
          envelope: rt.envelope,
          ctx: rt.ctx,
          argv,
          ...(setup.deps ?? {}),
        }).then(() => undefined),
      {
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
      },
    );
    return exitCode;
  });
  const json = argv.includes("--json") ? JSON.parse(captured.stdout) : undefined;
  return {
    exitCode: captured.result,
    stdout: captured.stdout,
    stderr: captured.stderr,
    files: captured.files,
    fileContents: captured.fileContents,
    calls,
    constructed,
    /** @type {any} */
    envelope: json,
  };
}

/**
 * Clone a fixture with the debit/credit of `coinType` for `meta.address`
 * (default: the synthetic sender) set to `amountBase` — added when absent.
 * When the address is a new sender (a throwaway key's address), the
 * fixture's existing sender row for that coin is re-addressed rather than
 * duplicated, so the fixture never grows a phantom foreign debit; pass
 * `meta.foreign: true` to add a row for another address instead.
 * @param {any} fixture
 * @param {string} coinType
 * @param {bigint | string} amountBase negative for a debit
 * @param {{ symbol?: string, decimals?: number, address?: string, foreign?: boolean }} [meta]
 */
export function withChange(fixture, coinType, amountBase, meta = {}) {
  const fx = structuredClone(fixture);
  const address = meta.address ?? SENDER;
  const base = String(amountBase);
  let row = fx.balanceChanges.find(
    (/** @type {any} */ c) => c.coinType === coinType && c.address === address,
  );
  if (!row && !meta.foreign) {
    row = fx.balanceChanges.find((/** @type {any} */ c) => c.coinType === coinType && c.isSender);
    if (row) row.address = address;
  }
  if (row) {
    row.amountBase = base;
    row.amountHuman = base;
    row.isSender = !meta.foreign;
  } else {
    fx.balanceChanges.push({
      address,
      coinType,
      symbol: meta.symbol ?? coinType.split("::").pop(),
      decimals: meta.decimals ?? 9,
      amountBase: base,
      amountHuman: base,
      isSender: !meta.foreign,
    });
  }
  // Every other sender row follows the new sender address too.
  if (!meta.foreign) {
    for (const c of fx.balanceChanges) if (c.isSender) c.address = address;
  }
  return fx;
}

/** ceil(x × bps / 10 000) as bigint. @param {bigint} x @param {number} bps */
export function bpsOf(x, bps) {
  return (x * BigInt(bps) + 9999n) / 10000n;
}
