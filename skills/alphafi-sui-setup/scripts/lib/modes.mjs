// @ts-check
// Three-mode write sequence — `runWrite(journeySpec, flags, env, deps)`
// (SPEC-ASK-002 §D5, §D5.2, §D5.4; REQ-ASK-036, 037, 038, 039, 041, 046,
// 047, 081). Stages, in order: (1) pre-flight reads + pre-flight guardrails,
// (2) build + `setSenderIfNotSet` before any build/simulate, (3) simulate #1
// via gRPC `core.simulateTransaction` with no signer, (4) post-simulation
// guardrails (evaluate all, report all), (5) the dry-run summary, (6) mode
// dispatch. Domain scripts supply the `journeySpec`; the guardrail
// evaluator, summary builder and `--execute` path are injected through
// `deps` (SPEC-ASK-003 lands them in `guardrails.mjs`, `summary.mjs`,
// `keys.mjs`, `confirm.mjs`); this module ships the built-in `status` and
// `gas_cap` checks and a summary that satisfies the SPEC-ASK-003 §D5 shape.
import "./root.mjs";
import { chmod, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { toBase64 } from "@mysten/sui/utils";

import {
  assertGasCap,
  buildGasReport,
  gasCap,
  marginedBudget,
  simulatedGasMist,
  SUI_DECIMALS,
  SUI_TYPE,
  validateSimulationResult,
} from "./gas.mjs";
import { evaluatePostSimulation, evaluatePreflight } from "./guardrails.mjs";
import { ScriptError, applyError, causeText, progress, redact, usageError } from "./output.mjs";
import { formatAmount, parseHumanAmount, toHuman } from "./units.mjs";

/**
 * @typedef {import("./cli.mjs").ParsedFlags} ParsedFlags
 * @typedef {import("./env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {import("./client.mjs").ClientHandle} ClientHandle
 * @typedef {import("./output.mjs").Envelope} Envelope
 * @typedef {import("./output.mjs").ScriptContext} ScriptContext
 * @typedef {import("./gas.mjs").GasReport} GasReport
 * @typedef {import("./gas.mjs").BalanceChange} BalanceChange
 * @typedef {import("./gas.mjs").SimulationResult} SimulationResult
 *
 * @typedef {{ name: string, phase: "preflight" | "post-simulation", severity: "abort" | "warn" | "info",
 *   passed: boolean, message: string, observed?: string, limit?: string }} GuardrailResult
 * @typedef {{ code: string, text: string }} SideEffect
 * @typedef {import("./guardrails.mjs").ExpectedDebit} ExpectedDebit
 * @typedef {import("./guardrails.mjs").ExpectedOutcome} ExpectedOutcome
 * @typedef {import("./guardrails.mjs").ExpectedVsSimulated} ExpectedVsSimulated
 * @typedef {import("./guardrails.mjs").RiskProjection} RiskProjection
 * @typedef {{ symbol: string, coinType: string, decimals: number }} CoinInfo
 * @typedef {{
 *   action: { journey: string, network: string, sender: string, targets: Record<string, string>,
 *             coin: CoinInfo, amountHuman: string, amountBase: string },
 *   simulation: { success: boolean, error?: string },
 *   balanceChanges: BalanceChange[], foreignChanges: BalanceChange[],
 *   gas: GasReport,
 *   risk?: RiskProjection, expectedVsSimulated?: ExpectedVsSimulated,
 *   sideEffects: SideEffect[],
 *   guardrails: GuardrailResult[],
 *   nextStep: { execute: string, emitTx: string, emitPath?: string, recipe?: string },
 * }} DryRunSummary
 *
 * @typedef {{
 *   setSenderIfNotSet: (sender: string) => void,
 *   setGasBudget: (budget: string | bigint | number) => void,
 *   getData: () => any,
 *   build: (options?: { client?: unknown, onlyTransactionKind?: boolean }) => Promise<Uint8Array>,
 * }} TransactionLike
 *
 * @typedef {{
 *   skill: string, script: string, journey: string,
 *   coin?: CoinInfo,                                 // the amount coin (action line)
 *   targets?: Record<string, string>,                // e.g. { market: "SUI (1)" }
 *   params?: Record<string, string>,                 // extra journey inputs, human + base
 *   coins?: Record<string, { symbol: string, decimals: number }>, // metadata for balance changes
 *   preflight?: (rt: WriteRuntime) => Promise<{ guardrails?: GuardrailResult[], warnings?: string[], data?: unknown } | void>,
 *   build: (rt: WriteRuntime) => Promise<TransactionLike>,
 *   expectedDebits?: (rt: WriteRuntime) => Record<string, ExpectedDebit>, // SPEC-ASK-003 §D4: every leg the journey spends, by coin type ({} = gas only); `{ base, derived: true }` marks the derived LP leg
 *   expected?: (rt: WriteRuntime) => ExpectedOutcome | undefined,   // SPEC-ASK-003 §D9 (W6–W9): the outcome coin, expected base amount, direction, fee bps, basis
 *   maxDeviationBps?: number,                                      // journey default for --max-deviation-bps (W8/W9 10, W6/W7 100)
 *   risk?: (rt: WriteRuntime) => Promise<RiskProjection | undefined> | RiskProjection | undefined, // SPEC-ASK-003 §D6 (W2/W3/W4), evaluated pre-flight
 *   sideEffects?: (rt: WriteRuntime) => SideEffect[],
 *   afterExecute?: (rt: WriteRuntime) => Promise<void>,            // SPEC-ASK-002 §D9 (vaults: clearUserCaches)
 * }} JourneySpec
 *
 * @typedef {{
 *   journey: JourneySpec, flags: ParsedFlags, env: RuntimeEnv, ctx: ScriptContext,
 *   client: ClientHandle, envelope: Envelope,
 *   sender: string,
 *   amount?: { human: string, base: string },
 *   preflightData?: unknown,
 *   tx?: TransactionLike,
 *   fullBytes?: Uint8Array,
 *   gasBudgetBuilder?: bigint,
 *   referenceGasPrice?: string,
 *   simulation?: SimulationResult,
 *   guardrails: GuardrailResult[],
 *   risk?: RiskProjection,                       // set by the pre-flight evaluator from journey.risk
 *   expectedVsSimulated?: ExpectedVsSimulated,   // set by the post-simulation deviation check
 *   summary?: DryRunSummary,
 * }} WriteRuntime
 *
 * @typedef {{
 *   client: ClientHandle, envelope: Envelope, ctx: ScriptContext,
 *   argv?: string[],
 *   guardrails?: {
 *     preflight?: (rt: WriteRuntime) => Promise<GuardrailResult[]> | GuardrailResult[],
 *     postSimulation?: (rt: WriteRuntime) => Promise<GuardrailResult[]> | GuardrailResult[],
 *   },
 *   summary?: (rt: WriteRuntime) => DryRunSummary,
 *   writeFile?: (path: string, content: string) => Promise<void>,
 *   execute?: (rt: WriteRuntime) => Promise<void>,
 * }} WriteDeps
 */

export const SIMULATE_INCLUDE = Object.freeze({ effects: true, balanceChanges: true });

/** The safety layer's evaluators, used unless `deps.guardrails` overrides them. */
const DEFAULT_GUARDRAILS = Object.freeze({
  preflight: evaluatePreflight,
  postSimulation: evaluatePostSimulation,
});

/**
 * Run a write journey through the numbered stages. Records errors on the
 * envelope (never throws for a script-level failure) and returns the
 * envelope with its exit code; the caller (`runScript`) writes it.
 * @param {JourneySpec} journey
 * @param {ParsedFlags} flags
 * @param {RuntimeEnv} env
 * @param {WriteDeps} deps
 * @returns {Promise<{ envelope: Envelope, exitCode: number }>}
 */
export async function runWrite(journey, flags, env, deps) {
  const { envelope, ctx } = deps;
  envelope.mode = flags.mode === "read" ? "dry-run" : flags.mode;
  /** @type {WriteRuntime} */
  const rt = {
    journey,
    flags,
    env,
    ctx,
    client: deps.client,
    envelope,
    sender: "",
    guardrails: [],
  };
  try {
    resolveSender(rt);
    resolveAmount(rt);
    envelope.params = buildParams(rt);
    // Stage 1 — pre-flight reads and guardrails (abort ⇒ exit 5, no build).
    progress(ctx, "reading pre-flight state");
    const pre = await journey.preflight?.(rt);
    if (pre?.warnings) envelope.warnings.push(...pre.warnings);
    rt.preflightData = pre?.data;
    rt.guardrails.push(...(pre?.guardrails ?? []));
    const evaluators = deps.guardrails ?? DEFAULT_GUARDRAILS;
    if (evaluators.preflight) rt.guardrails.push(...(await evaluators.preflight(rt)));
    if (recordAborts(rt)) return finish(rt, deps);

    // Stage 2 — build; the sender is set before any build or simulate.
    progress(ctx, `building ${journey.journey} transaction`);
    rt.tx = await buildTransaction(rt);
    rt.tx.setSenderIfNotSet(rt.sender);

    // Stage 3 — simulate #1 via gRPC, no signer.
    rt.referenceGasPrice = await rt.client.referenceGasPrice();
    progress(ctx, "simulating");
    const client = rt.client.get();
    rt.fullBytes = await rt.tx.build({ client });
    rt.gasBudgetBuilder = BigInt(String(rt.tx.getData().gasData.budget ?? "0"));
    const raw = await client.core.simulateTransaction({
      transaction: rt.fullBytes,
      include: { ...SIMULATE_INCLUDE },
    });
    rt.simulation = toSimulationResult(raw, rt);

    // Stage 4 — post-simulation guardrails: status, gas cap, injected evaluator.
    rt.guardrails.push(statusGuardrail(rt.simulation), gasCapGuardrail(rt.simulation.gas));
    if (evaluators.postSimulation) rt.guardrails.push(...(await evaluators.postSimulation(rt)));
    if (recordAborts(rt)) return finish(rt, deps);

    // Stage 5 — summary; Stage 6 — mode dispatch.
    rt.summary = (deps.summary ?? defaultSummary)(rt);
    envelope.summary = rt.summary;
    if (flags.mode === "emit-tx") await emitTx(rt, deps);
    else if (flags.mode === "execute") {
      if (!deps.execute) {
        throw usageError(
          "E_USAGE: --execute is not available in this build of the runtime (the safety layer is not installed); use --dry-run or --emit-tx",
        );
      }
      await deps.execute(rt);
    }
  } catch (err) {
    applyError(envelope, err);
    if (rt.summary === undefined) envelope.summary ??= partialSummary(rt);
  }
  return finish(rt, deps);
}

/**
 * @param {WriteRuntime} rt
 * @param {WriteDeps} deps
 */
function finish(rt, deps) {
  const { envelope } = rt;
  if (envelope.summary === undefined) envelope.summary = rt.summary ?? partialSummary(rt);
  void deps;
  if (envelope.errors.length === 0) {
    envelope.ok = true;
    envelope.exitCode = 0;
  }
  return { envelope, exitCode: envelope.exitCode };
}

/** `--address` > `SUI_ADDRESS`; dry-run and emit-tx need an address, never a key. @param {WriteRuntime} rt */
function resolveSender(rt) {
  if (rt.env.address) {
    rt.sender = rt.env.address;
    rt.envelope.sender = rt.sender;
    return;
  }
  if (rt.flags.mode === "execute") return; // the key-derived address is resolved by the execute path
  throw usageError(
    `E_USAGE: ${rt.flags.mode} requires --address or SUI_ADDRESS as the sender (no key is required or read)`,
  );
}

/** Validate `--amount` against the journey coin's decimals. @param {WriteRuntime} rt */
function resolveAmount(rt) {
  if (rt.flags.amount === undefined || !rt.journey.coin) return;
  rt.amount = parseHumanAmount(rt.flags.amount, rt.journey.coin);
}

/** @param {WriteRuntime} rt @returns {Record<string, string>} */
function buildParams(rt) {
  /** @type {Record<string, string>} */
  const params = { ...(rt.journey.params ?? {}) };
  if (rt.amount) {
    params.amount = rt.amount.human;
    params.amountBase = rt.amount.base;
  }
  if (rt.flags.all) params.all = "true";
  return params;
}

/** SDK build failures are upstream (exit 4), never guardrails. @param {WriteRuntime} rt */
async function buildTransaction(rt) {
  try {
    return await rt.journey.build(rt);
  } catch (err) {
    if (err instanceof ScriptError) throw err;
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK failed to build the ${rt.journey.journey} transaction — ${causeText(err)}`,
      {
        cause: err,
      },
    );
  }
}

/**
 * Record every failing `abort` guardrail as an error (exit 6 for `status`,
 * exit 5 `E_GUARD_<NAME>` otherwise). Returns true when the run must stop.
 * @param {WriteRuntime} rt
 */
function recordAborts(rt) {
  const failing = rt.guardrails.filter((g) => g.severity === "abort" && !g.passed);
  for (const g of failing) {
    if (g.name === "status") {
      applyError(rt.envelope, new ScriptError("E_SIM_FAILED", `E_SIM_FAILED: ${g.message}`));
    } else {
      const code = `E_GUARD_${g.name.toUpperCase()}`;
      applyError(
        rt.envelope,
        new ScriptError(code, g.message.startsWith(code) ? g.message : `${code}: ${g.message}`),
      );
    }
  }
  for (const g of rt.guardrails) {
    if (g.severity !== "warn" || g.passed) continue;
    // recordAborts runs after each phase: never repeat a warning already recorded.
    const warning = `W_${g.name.toUpperCase()}: ${g.message}`;
    if (!rt.envelope.warnings.includes(warning)) rt.envelope.warnings.push(warning);
  }
  return failing.length > 0;
}

/**
 * Convert a gRPC `SimulateTransactionResult` (or an already-shaped
 * `SimulationResult`, as injected by fixtures) into the §D6 shape with the
 * builder budget and reference price captured in stage 3.
 * @param {any} raw
 * @param {WriteRuntime} rt
 * @returns {SimulationResult}
 */
export function toSimulationResult(raw, rt) {
  const maxGasSui = rt.flags.maxGas;
  const gasInputs = {
    referenceGasPrice: rt.referenceGasPrice ?? "0",
    gasBudgetBuilder: rt.gasBudgetBuilder ?? 0n,
    maxGasSui,
  };
  if (raw && typeof raw === "object" && typeof raw.$kind === "string") {
    const body = raw.$kind === "Transaction" ? raw.Transaction : raw.FailedTransaction;
    const effects = body?.effects;
    if (!effects)
      throw new ScriptError("E_UPSTREAM", "E_UPSTREAM: simulation returned no effects", {
        cause: raw,
      });
    const success = effects.status?.success === true;
    /** @type {SimulationResult} */
    const result = {
      success,
      gas: buildGasReport({ ...gasInputs, gasUsed: effects.gasUsed }),
      balanceChanges: (body.balanceChanges ?? []).map(
        (/** @type {{ coinType: string, address: string, amount: string }} */ c) =>
          toBalanceChange(c, rt),
      ),
    };
    if (!success) result.error = executionErrorText(effects.status?.error);
    return result;
  }
  // Fixture-shaped: keep gasUsed and balance changes, recapture the builder budget/price.
  const fx = validateSimulationResult(raw);
  /** @type {SimulationResult} */
  const result = {
    success: fx.success,
    gas: buildGasReport({ ...gasInputs, gasUsed: fx.gas.gasUsed }),
    balanceChanges: fx.balanceChanges.map((c) => ({ ...c, isSender: c.address === rt.sender })),
  };
  if (fx.error !== undefined) result.error = fx.error;
  return result;
}

/** @param {unknown} error */
function executionErrorText(error) {
  if (typeof error === "string") return error;
  if (
    error &&
    typeof error === "object" &&
    typeof (/** @type {any} */ (error).message) === "string"
  ) {
    return /** @type {any} */ (error).message;
  }
  return causeText(error);
}

/**
 * @param {{ coinType: string, address: string, amount: string }} c
 * @param {WriteRuntime} rt
 * @returns {BalanceChange}
 */
function toBalanceChange(c, rt) {
  const meta = coinMeta(c.coinType, rt);
  return {
    address: c.address,
    coinType: c.coinType,
    symbol: meta.symbol,
    decimals: meta.decimals,
    amountBase: String(c.amount),
    amountHuman: toHuman(String(c.amount), meta.decimals),
    isSender: c.address === rt.sender,
  };
}

/**
 * Coin metadata for a balance change: the journey's map, else SUI, else the
 * Move struct name with decimals 0 plus a `W_COIN_META_UNKNOWN` warning.
 * @param {string} coinType
 * @param {WriteRuntime} rt
 */
function coinMeta(coinType, rt) {
  const known = rt.journey.coins?.[coinType];
  if (known) return known;
  if (rt.journey.coin?.coinType === coinType) return rt.journey.coin;
  if (coinType === SUI_TYPE) return { symbol: "SUI", decimals: SUI_DECIMALS };
  const symbol = coinType.split("::").pop() ?? coinType;
  const warning = `W_COIN_META_UNKNOWN: no decimals known for ${coinType}; ${symbol} amounts are shown in base units`;
  if (!rt.envelope.warnings.includes(warning)) rt.envelope.warnings.push(warning);
  return { symbol, decimals: 0 };
}

/** @param {SimulationResult} sim @returns {GuardrailResult} */
function statusGuardrail(sim) {
  return {
    name: "status",
    phase: "post-simulation",
    severity: "abort",
    passed: sim.success,
    message: sim.success ? "simulation succeeded" : (sim.error ?? "simulation failed"),
  };
}

/** @param {GasReport} gas @returns {GuardrailResult} */
function gasCapGuardrail(gas) {
  const { withinCap } = gasCap(gas.gasBudget, gas.maxGasSui);
  let message = `gas budget ${formatAmount(gas.gasBudget, "SUI", SUI_DECIMALS)} within --max-gas ${gas.maxGasSui} SUI`;
  if (!withinCap) {
    try {
      assertGasCap(gas.gasBudget, gas.maxGasSui);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    name: "gas_cap",
    phase: "post-simulation",
    severity: "abort",
    passed: withinCap,
    message,
    observed: `${toHuman(gas.gasBudget, SUI_DECIMALS)} SUI`,
    limit: `${gas.maxGasSui} SUI`,
  };
}

/**
 * Re-invocation commands with the same flags plus the mode flag
 * (SPEC-ASK-003 §D5 `nextStep`).
 * @param {WriteRuntime} rt
 * @param {string[]} [argv]
 */
export function nextStepCommands(rt, argv) {
  const base = `node skills/${rt.journey.skill}/scripts/${rt.journey.script}`;
  /** @type {string[]} */
  const kept = [];
  const src = argv ?? [];
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    const name = t.startsWith("--") ? t.slice(2).split("=")[0] : "";
    if (["dry-run", "emit-tx", "execute", "yes", "out", "json"].includes(name)) {
      if (name === "out" && !t.includes("=")) i++;
      continue;
    }
    kept.push(t);
  }
  if (!kept.some((t) => t.startsWith("--address"))) kept.unshift("--address", rt.sender);
  const tail = kept.length ? " " + kept.join(" ") : "";
  return { execute: `${base}${tail} --execute`, emitTx: `${base}${tail} --emit-tx` };
}

/**
 * The built-in summary (SPEC-ASK-003 §D5 shape). `summary.mjs` (Chunk 2)
 * replaces it through `deps.summary` with the full rendering contract.
 * @param {WriteRuntime} rt
 * @returns {DryRunSummary}
 */
export function defaultSummary(rt) {
  const sim = /** @type {SimulationResult} */ (rt.simulation);
  /** @type {DryRunSummary} */
  const summary = {
    action: actionLine(rt),
    simulation: sim.success ? { success: true } : { success: false, error: sim.error ?? "" },
    balanceChanges: sim.balanceChanges.filter((c) => c.isSender),
    foreignChanges: sim.balanceChanges.filter((c) => !c.isSender),
    gas: sim.gas,
    sideEffects: rt.journey.sideEffects?.(rt) ?? [],
    guardrails: rt.guardrails,
    nextStep: nextStepCommands(rt, rt.ctx.argv),
  };
  // Optional sections (SPEC-ASK-003 §D6/§D9) only when the journey produced them.
  if (rt.risk) summary.risk = rt.risk;
  if (rt.expectedVsSimulated) summary.expectedVsSimulated = rt.expectedVsSimulated;
  return summary;
}

/** Summary for runs that stopped before a simulation existed. @param {WriteRuntime} rt */
function partialSummary(rt) {
  const sim = rt.simulation;
  return {
    action: actionLine(rt),
    simulation: sim
      ? sim.success
        ? { success: true }
        : { success: false, error: sim.error ?? "" }
      : { success: false, error: "not simulated" },
    balanceChanges: sim?.balanceChanges.filter((c) => c.isSender) ?? [],
    foreignChanges: sim?.balanceChanges.filter((c) => !c.isSender) ?? [],
    gas: sim?.gas,
    sideEffects: rt.journey.sideEffects?.(rt) ?? [],
    guardrails: rt.guardrails,
    nextStep: nextStepCommands(rt, rt.ctx.argv),
    ...(rt.risk ? { risk: rt.risk } : {}),
    ...(rt.expectedVsSimulated ? { expectedVsSimulated: rt.expectedVsSimulated } : {}),
  };
}

/** @param {WriteRuntime} rt */
function actionLine(rt) {
  const coin = rt.journey.coin ?? { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS };
  return {
    journey: rt.journey.journey,
    network: rt.env.network,
    sender: rt.sender,
    targets: rt.journey.targets ?? {},
    coin,
    amountHuman: rt.amount?.human ?? (rt.flags.all ? "all" : ""),
    amountBase: rt.amount?.base ?? "",
  };
}

/**
 * @typedef {{
 *   schemaVersion: 1, journey: string, skill: string, network: string,
 *   sender: string, params: Record<string, string>,
 *   txBytes: string, txKindBytes: string,
 *   gasBudgetBuilder: string, gasBudget: string, gasMargin: number,
 *   referenceGasPrice: string, gasPaymentPinned: boolean,
 *   createdAt: string, notes: string[],
 * }} EmitTxFile
 */

/** The recipe printed for every emitted file (SPEC-ASK-002 §D5.2). */
export const EMIT_RECIPE = "sui client execute-signed-tx --tx-bytes <txBytes> --signatures <sig>";

/**
 * `--emit-tx` (SPEC-ASK-002 §D5.2; REQ-ASK-039, 081): margined budget, cap
 * assertion (never clamp), `setGasBudget`, full + kind bytes, the
 * `EmitTxFile` at mode 0600, the printed recipe. No key is read; a key that
 * happens to be set only adds `W_KEY_IGNORED_IN_EMIT`.
 * @param {WriteRuntime} rt
 * @param {WriteDeps} deps
 */
async function emitTx(rt, deps) {
  const { flags, env, ctx, envelope } = rt;
  const tx = /** @type {TransactionLike} */ (rt.tx);
  const sim = /** @type {SimulationResult} */ (rt.simulation);
  const summary = /** @type {DryRunSummary} */ (rt.summary);
  if (env.hasKey) {
    envelope.warnings.push(
      "W_KEY_IGNORED_IN_EMIT: SUI_PRIVATE_KEY is set but --emit-tx never reads it; the bytes are for an external signer",
    );
  }
  const builder = /** @type {bigint} */ (rt.gasBudgetBuilder);
  const gasBudget = marginedBudget(builder, simulatedGasMist(sim.gas.gasUsed), flags.gasMargin);
  assertGasCap(gasBudget, flags.maxGas);
  tx.setGasBudget(gasBudget);
  progress(ctx, "building transaction bytes");
  const client = rt.client.get();
  const txBytes = await tx.build({ client });
  const txKindBytes = await tx.build({ client, onlyTransactionKind: true });
  const gasPaymentPinned = (tx.getData().gasData?.payment?.length ?? 0) > 0;
  const createdAt = ctx.now().toISOString();
  const gas = buildGasReport({
    gasUsed: sim.gas.gasUsed,
    referenceGasPrice: sim.gas.referenceGasPrice,
    gasBudgetBuilder: builder,
    gasBudget,
    gasMargin: flags.gasMargin,
    maxGasSui: flags.maxGas,
  });
  const notes = [
    `These bytes embed the current gas price, budget (already including the ${flags.gasMargin} % margin because they cannot be re-simulated before signing) and any oracle updates; sign promptly.`,
    "`gasPaymentPinned` = true means the bytes reference specific gas coin versions and become stale after any other transaction from this sender.",
    "`txBytes` is the full transaction for `" +
      EMIT_RECIPE +
      "`; `txKindBytes` is for sponsors/wallets that re-hydrate via `Transaction.fromKind`.",
  ];
  /** @type {EmitTxFile} */
  const file = {
    schemaVersion: 1,
    journey: rt.journey.journey,
    skill: rt.journey.skill,
    network: env.network,
    sender: rt.sender,
    params: envelope.params ?? {},
    txBytes: toBase64(txBytes),
    txKindBytes: toBase64(txKindBytes),
    gasBudgetBuilder: builder.toString(),
    gasBudget: gasBudget.toString(),
    gasMargin: flags.gasMargin,
    referenceGasPrice: sim.gas.referenceGasPrice,
    gasPaymentPinned,
    createdAt,
    notes,
  };
  const path = flags.out
    ? resolve(ctx.cwd, flags.out)
    : join(ctx.cwd, defaultEmitFileName(rt.journey.journey, createdAt));
  const write = deps.writeFile ?? writeEmitFile;
  await write(path, redact(JSON.stringify(file, null, 2) + "\n"));
  sim.gas = gas;
  summary.gas = gas;
  summary.nextStep.emitPath = path;
  summary.nextStep.recipe = [`${EMIT_RECIPE} (txBytes from ${path})`, ...notes].join("\n");
  envelope.emit = { path, gasBudget: gasBudget.toString() };
}

/**
 * `./alphafi-tx-<journey>-<UTC ts>.json` — never the address (Q-SPEC-ASK-G).
 * @param {string} journey
 * @param {string} isoUtc
 */
export function defaultEmitFileName(journey, isoUtc) {
  const ts = isoUtc.replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  return `alphafi-tx-${journey}-${ts}.json`;
}

/**
 * Write the emit file with mode 0600 (created or replaced).
 * @param {string} path
 * @param {string} content
 */
async function writeEmitFile(path, content) {
  await writeFile(path, content, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
}
