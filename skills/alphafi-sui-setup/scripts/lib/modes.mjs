// @ts-check
// Three-mode write sequence — `runWrite(journeySpec, flags, env, deps)`
// (SPEC-ASK-002 §D5, §D5.2, §D5.4; REQ-ASK-036, 037, 038, 039, 041, 046,
// 047, 081). Stages, in order: (1) pre-flight reads + pre-flight guardrails,
// (2) build + `setSenderIfNotSet` before any build/simulate, (3) simulate #1
// via gRPC `core.simulateTransaction` with no signer, (4) post-simulation
// guardrails (evaluate all, report all), (5) the dry-run summary, (6) mode
// dispatch. Domain scripts supply the `journeySpec`; the guardrail
// evaluators (`guardrails.mjs`), the summary builder (`summary.mjs`) and
// the `--execute` path (`keys.mjs` + `confirm.mjs`, §D5.3 below) are the
// defaults behind the `deps` hooks, which tests may override. This module
// ships the built-in `status` and `gas_cap` checks.
import "./root.mjs";
import { chmod, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { normalizeStructTag, toBase64 } from "@mysten/sui/utils";

import {
  assertGasCap,
  buildGasReport,
  gasCap,
  marginedBudget,
  signedBudget,
  simulatedGasMist,
  SUI_DECIMALS,
  SUI_TYPE,
  validateSimulationResult,
} from "./gas.mjs";
import { confirmExecute } from "./confirm.mjs";
import { evaluatePostSimulation, evaluatePreflight } from "./guardrails.mjs";
import { assertSignerMatches, loadSigner } from "./keys.mjs";
import { ScriptError, applyError, causeText, progress, redact, usageError } from "./output.mjs";
import { addressBalanceLines, buildSummary, partialSummary, renderSummary } from "./summary.mjs";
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
 * @typedef {import("./confirm.mjs").ConfirmationRecord} ConfirmationRecord
 * @typedef {import("./keys.mjs").LoadedSigner} LoadedSigner
 * @typedef {{ symbol: string, coinType: string, decimals: number }} CoinInfo
 * @typedef {{ coinType: string, symbol: string, decimals: number, totalBalanceBase: string, totalBalanceHuman: string, note: string[] }} AddressBalance
 * @typedef {{ digest: string, success: boolean, error?: string, gas: GasReport,
 *   balanceChanges: BalanceChange[], confirmation: ConfirmationRecord,
 *   addressBalance?: AddressBalance }} ExecutionReport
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
 *   proceedsCoin?: CoinInfo,                                       // SPEC-ASK-003 §D7 (W2/W3/W5/W7/W9): the coin whose post-execution total balance is printed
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
 *   signer?: LoadedSigner,                       // --execute only: loaded by keys.mjs (see executePath)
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
    rt.summary = (deps.summary ?? buildSummary)(rt);
    envelope.summary = rt.summary;
    if (flags.mode === "emit-tx") await emitTx(rt, deps);
    else if (flags.mode === "execute") await (deps.execute ?? executePath)(rt, deps);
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
  if (rt.flags.mode === "execute") {
    // Key only: the sender must be derived from the key before stage 1 (the
    // pre-flight reads and the build need it) — Q-IMPL-ASK-031. keys.mjs
    // stays the only reader; the signer is kept for the execute path.
    rt.signer = loadSigner(rt.ctx.envVars ?? process.env);
    rt.sender = rt.signer.address;
    rt.envelope.sender = rt.sender;
    return;
  }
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
  // gRPC returns canonical long-form types; the journey may key by either
  // spelling — compare on the normalised form (Q-IMPL-ASK-177).
  const norm = normalizeCoinTypeSafe(coinType);
  const known = rt.journey.coins?.[coinType] ?? rt.journey.coins?.[norm];
  if (known) return known;
  const journeyCoin = rt.journey.coin;
  if (journeyCoin && normalizeCoinTypeSafe(journeyCoin.coinType) === norm) return journeyCoin;
  if (norm === normalizeCoinTypeSafe(SUI_TYPE)) return { symbol: "SUI", decimals: SUI_DECIMALS };
  const symbol = coinType.split("::").pop() ?? coinType;
  const warning = `W_COIN_META_UNKNOWN: no decimals known for ${coinType}; ${symbol} amounts are shown in base units`;
  if (!rt.envelope.warnings.includes(warning)) rt.envelope.warnings.push(warning);
  return { symbol, decimals: 0 };
}

/** `normalizeStructTag` that returns the input on a malformed tag. @param {string} coinType */
function normalizeCoinTypeSafe(coinType) {
  try {
    return normalizeStructTag(coinType);
  } catch {
    return coinType;
  }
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

/** Re-exports so existing callers keep one import site (the bodies live in summary.mjs). */
export { nextStepCommands, buildSummary as defaultSummary } from "./summary.mjs";

// ---------------------------------------------------------------------------
// --execute (SPEC-ASK-002 §D5.3, normative order; SPEC-ASK-003 §D2, §D3,
// §D7, §D10; REQ-ASK-040, 047, 052, 053, 067)
// ---------------------------------------------------------------------------

/**
 * The default `deps.execute`: runs after stage 4 passed. Order: key
 * (`keys.mjs`, read only now unless the sender had to be derived from it)
 * → signer/sender assertion → confirmation gate → simulate #2 unless
 * `--yes` with no wait (rebuild, `budget₂`, re-run the §D4 refusals,
 * failure ⇒ exit 6) → `budget = max(budget₁, budget₂)` → gas cap on
 * `budget` (never set a refused budget) → `setGasBudget` → final rebuild →
 * sign exactly those bytes (split `signTransaction` →
 * `core.executeTransaction` form) → `ExecutionReport` → `afterExecute` →
 * address-balance hint. Errors are recorded on the envelope by the caller.
 * @param {WriteRuntime} rt
 * @param {WriteDeps} deps
 */
export async function executePath(rt, deps) {
  const { flags, ctx, envelope } = rt;
  const tx = /** @type {TransactionLike} */ (rt.tx);
  const client = rt.client.get();
  // Step 1 — key and signer/sender assertion, before any sign call.
  const loaded = rt.signer ?? loadSigner(ctx.envVars ?? process.env);
  rt.signer = loaded;
  assertSignerMatches(loaded.signer, rt.sender);
  const summary = /** @type {DryRunSummary} */ (rt.summary);

  // Step 2 — confirmation gate; the rendered summary precedes an interactive prompt.
  const interactive = !flags.yes && Boolean(ctx.stdin?.isTTY) && Boolean(ctx.stdoutIsTTY);
  if (interactive) {
    ctx.stderr.write(redact(renderSummary(summary, { color: ctx.stdoutIsTTY }).join("\n") + "\n"));
  }
  const confirmation = await confirmExecute({
    yes: flags.yes,
    ctx,
    actionLine: `${rt.journey.journey} ${rt.journey.script} on ${rt.env.network} as ${rt.sender}${rt.amount ? ` — ${formatAmount(rt.amount.base, summary.action.coin.symbol, summary.action.coin.decimals)}` : ""}`,
    executeCommand: summary.nextStep.execute,
  });

  // Step 3 — simulate #2 unless --yes with no prompt wait.
  const budget1 = /** @type {bigint} */ (rt.gasBudgetBuilder);
  /** @type {bigint | undefined} */
  let budget2;
  if (confirmation.resimulated) {
    progress(ctx, "re-simulating after the confirmation wait");
    rt.fullBytes = await tx.build({ client });
    budget2 = BigInt(String(tx.getData().gasData.budget ?? "0"));
    rt.gasBudgetBuilder = budget2;
    const raw = await client.core.simulateTransaction({
      transaction: rt.fullBytes,
      include: { ...SIMULATE_INCLUDE },
    });
    rt.simulation = toSimulationResult(raw, rt);
    rt.gasBudgetBuilder = budget1;
    // Re-run the post-simulation refusals on the new result (replace, never duplicate).
    rt.guardrails = rt.guardrails.filter((g) => g.phase !== "post-simulation");
    rt.guardrails.push(statusGuardrail(rt.simulation), gasCapGuardrail(rt.simulation.gas));
    const evaluators = deps.guardrails ?? DEFAULT_GUARDRAILS;
    if (evaluators.postSimulation) rt.guardrails.push(...(await evaluators.postSimulation(rt)));
    rt.summary = (deps.summary ?? buildSummary)(rt);
    envelope.summary = rt.summary;
    if (recordAborts(rt)) return;
  }

  // Step 4 — signed budget = max(budget₁, budget₂); cap; set; final rebuild; sign those bytes.
  const budget = signedBudget(budget1, budget2);
  assertGasCap(budget, flags.maxGas);
  tx.setGasBudget(budget);
  progress(ctx, "building the transaction to sign");
  const signedBytes = await tx.build({ client });
  const { signature } = await loaded.signer.signTransaction(signedBytes);
  progress(ctx, "executing");
  const raw = await client.core.executeTransaction({
    transaction: signedBytes,
    signatures: [signature],
    include: { ...SIMULATE_INCLUDE },
  });

  // Step 5 — ExecutionReport; exit 8 on an on-chain failure; afterExecute; address-balance hint.
  const sim = /** @type {SimulationResult} */ (rt.simulation);
  const report = toExecutionReport(raw, rt, budget, confirmation);
  sim.gas = report.gas;
  /** @type {DryRunSummary} */ (rt.summary).gas = report.gas;
  envelope.execution = report;
  if (!report.success) {
    throw new ScriptError(
      "E_EXEC_FAILED",
      `E_EXEC_FAILED: transaction ${report.digest} failed on chain — ${report.error ?? "unknown error"}`,
    );
  }
  await rt.journey.afterExecute?.(rt);
  const proceeds = rt.journey.proceedsCoin;
  if (proceeds) {
    progress(ctx, "reading the post-execution total balance");
    const balance = await client.core.getBalance({ owner: rt.sender, coinType: proceeds.coinType });
    const base = String(balance?.balance?.balance ?? balance?.balance ?? "0");
    report.addressBalance = {
      coinType: proceeds.coinType,
      symbol: proceeds.symbol,
      decimals: proceeds.decimals,
      totalBalanceBase: base,
      totalBalanceHuman: toHuman(base, proceeds.decimals),
      note: addressBalanceLines({
        symbol: proceeds.symbol,
        decimals: proceeds.decimals,
        balanceBase: base,
      }),
    };
  }
}

/**
 * Convert the gRPC `executeTransaction` result (same `$kind` shape as a
 * simulation) into the §D6 `ExecutionReport`; `gasBudget` is the signed budget.
 * @param {any} raw
 * @param {WriteRuntime} rt
 * @param {bigint} budget
 * @param {ConfirmationRecord} confirmation
 * @returns {ExecutionReport}
 */
function toExecutionReport(raw, rt, budget, confirmation) {
  const body =
    raw?.$kind === "FailedTransaction" ? raw.FailedTransaction : (raw?.Transaction ?? raw);
  const effects = body?.effects;
  if (!effects || typeof body.digest !== "string") {
    throw new ScriptError(
      "E_UPSTREAM",
      "E_UPSTREAM: executeTransaction returned no effects/digest",
      {
        cause: raw,
      },
    );
  }
  const success = effects.status?.success === true;
  const sim = /** @type {SimulationResult} */ (rt.simulation);
  /** @type {ExecutionReport} */
  const report = {
    digest: body.digest,
    success,
    gas: buildGasReport({
      gasUsed: effects.gasUsed ?? sim.gas.gasUsed,
      referenceGasPrice: rt.referenceGasPrice ?? sim.gas.referenceGasPrice,
      gasBudgetBuilder: rt.gasBudgetBuilder ?? budget,
      gasBudget: budget,
      maxGasSui: rt.flags.maxGas,
    }),
    balanceChanges: (body.balanceChanges ?? []).map(
      (/** @type {{ coinType: string, address: string, amount: string }} */ c) =>
        toBalanceChange(c, rt),
    ),
    confirmation,
  };
  if (!success) report.error = executionErrorText(effects.status?.error);
  return report;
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
  if (env.hasKey) {
    envelope.warnings.push(
      "W_KEY_IGNORED_IN_EMIT: SUI_PRIVATE_KEY is set but --emit-tx never reads it; the bytes are for an external signer",
    );
  }
  const builder = /** @type {bigint} */ (rt.gasBudgetBuilder);
  const gasBudget = marginedBudget(builder, simulatedGasMist(sim.gas.gasUsed), flags.gasMargin);
  const gas = buildGasReport({
    gasUsed: sim.gas.gasUsed,
    referenceGasPrice: sim.gas.referenceGasPrice,
    gasBudgetBuilder: builder,
    gasBudget,
    gasMargin: flags.gasMargin,
    maxGasSui: flags.maxGas,
  });
  // The cap is re-evaluated on the margined budget as the `gas_cap` guardrail
  // row (replacing the builder-budget row), so a refusal here is listed in
  // `summary.guardrails` like every other reason (SPEC-ASK-003 §D1;
  // Q-IMPL-ASK-168) — never a bare throw with a passing row left behind.
  const marginedCap = gasCapGuardrail(gas);
  marginedCap.message = `--emit-tx margined budget: ${marginedCap.message}`;
  rt.guardrails = rt.guardrails.map((g) => (g.name === "gas_cap" ? marginedCap : g));
  sim.gas = gas; // the summary reports the margined budget, refused or not
  rt.summary = (deps.summary ?? buildSummary)(rt);
  envelope.summary = rt.summary;
  if (recordAborts(rt)) return;
  assertGasCap(gasBudget, flags.maxGas); // belt and braces: the row above already refused
  tx.setGasBudget(gasBudget);
  progress(ctx, "building transaction bytes");
  const client = rt.client.get();
  const txBytes = await tx.build({ client });
  const txKindBytes = await tx.build({ client, onlyTransactionKind: true });
  const gasPaymentPinned = (tx.getData().gasData?.payment?.length ?? 0) > 0;
  const createdAt = ctx.now().toISOString();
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
  const summary = /** @type {DryRunSummary} */ (rt.summary);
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
