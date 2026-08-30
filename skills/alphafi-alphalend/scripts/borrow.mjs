// @ts-check
// `borrow.mjs` — W3 AlphaLend borrow (SPEC-ASK-004 §D5.3, §D4; SPEC-ASK-003
// §D6.2, §D6.4, §D8.2; REQ-ASK-028, 057, 060, 061). Identical plumbing to
// withdraw.mjs through position-plumbing.mjs (one implementation under
// test). Builder `client.borrow({ marketId, amount, coinType, positionCapId,
// address, priceUpdateCoinTypes })`. Pre-flight prints the four inputs
// (availableLiquidity, allowedBorrowAmount, headroomUsd, borrowFeePct) and
// `MaxBorrow` with its binding component; `amount ≤ maxBorrow` (abort
// E_GUARD_MAX_BORROW naming the binding component); `--max` borrows
// maxBorrow lowered to the largest amount whose HF_after ≥ --min-hf;
// `HF_after_borrow ≥ --min-hf` (abort). Build reaches the Lazer proxy
// (exit 4 on failure). Proceeds land in the address balance.
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Root-first import layout (Q-IMPL-ASK-104): only the dependency-free
// `root.mjs` is imported statically above, so a checkout without
// `node_modules` exits 3 `E_DEPS_MISSING` before any package import;
// every SDK-dependent module is loaded here, after that check (each
// slot is annotated with the module it comes from).
const [
  { progress, runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { toBaseFloor }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { healthFactor, hfBoundedMaxBorrow, maxBorrow, maxBorrowGuardrail, projectRisk }, // from "./lib/health-factor.mjs"
  { MARKET_REF_FLAGS, coinInfo, marketRisk }, // from "./lib/market-resolve.mjs"
  { POSITION_CAP_FLAG, hfInputs, positionPlumbing, priceUpdateCoinTypes }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
  { coinsFor, marketTarget, runAlphalendWrite, sdkBuild }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/health-factor.mjs"),
  import("./lib/market-resolve.mjs"),
  import("./lib/position-plumbing.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);

/** `--max` (SPEC-ASK-004 §D1). @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} */
export const MAX_FLAG = {
  name: "max",
  key: "max",
  type: "boolean",
  description:
    "borrow the maximum: min(headroom, availableLiquidity, allowedBorrowAmount), lowered so the projected health factor stays ≥ --min-hf",
};

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "borrow.mjs",
  journey: "W3",
  kind: "write",
  description:
    "Borrow from an AlphaLend market against the position's collateral. Market ref: exactly one of --market-id / --coin-type / --symbol; --amount in human units or --max. Pre-flight: the maximum borrow (headroom, liquidity, allowedBorrowAmount — the binding one is named) and the projected health factor (abort below --min-hf). Build fetches a Lazer price update from api.alphalend.xyz. Proceeds are credited to the address balance. Default mode is --dry-run.",
  flags: [...MARKET_REF_FLAGS, POSITION_CAP_FLAG, MAX_FLAG],
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function borrowJourney({ rt, alphalend, rows, ref: maybeRef }) {
  const ref = /** @type {import("./lib/market-resolve.mjs").MarketRef} */ (maybeRef);
  const coin = coinInfo(ref);
  const market = marketRisk(ref.market);
  /** @type {import("./lib/position-plumbing.mjs").PositionPlumbing | undefined} */
  let plumbing;
  /** @type {string[]} */
  let updateTypes = [];
  /** @type {import("./lib/health-factor.mjs").MaxBorrow | undefined} */
  let mbForSummary;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W3",
    coin,
    targets: marketTarget(ref),
    coins: coinsFor(ref),
    proceedsCoin: coin,
    async preflight(w) {
      plumbing = await positionPlumbing(alphalend, w.sender, rt.flags, rows, w.envelope.warnings);
      updateTypes = priceUpdateCoinTypes(plumbing, ref.coinType);
      const inputs = hfInputs(plumbing.portfolio);
      const before = healthFactor(inputs);
      // §D6.4 MaxBorrow from the four pre-flight inputs.
      const mb = maxBorrow({
        inputs,
        market,
        availableLiquidity: ref.market.availableLiquidity,
        allowedBorrowAmount: ref.market.allowedBorrowAmount,
        borrowFeePct: ref.market.borrowFeePct,
      });
      mbForSummary = mb;
      /** @type {string[]} */
      const warnings = [];
      if (w.flags.max === true) {
        const bounded = hfBoundedMaxBorrow({ inputs, market, minHf: w.flags.minHf, maxBorrow: mb });
        mbForSummary = bounded.maxBorrow;
        if (bounded.reducedByHf) {
          warnings.push(
            `W_MAX_REDUCED_BY_HF: --max reduced from ${mb.value} to ${bounded.maxBorrow.value} ${ref.symbol} (binding: ${mb.binding}) so the projected health factor stays ≥ --min-hf ${w.flags.minHf}`,
          );
        }
        const human = bounded.maxBorrow.value;
        // A maximum floors at the base-unit conversion (never rounds up; Q-IMPL-ASK-173).
        w.amount = { human, base: toBaseFloor(human, ref.decimals) };
      }
      const amountHuman = w.amount?.human ?? "0";
      w.envelope.params = {
        ...(w.envelope.params ?? {}),
        ...(w.flags.max === true ? { max: "true" } : {}),
        amount: amountHuman,
        amountBase: w.amount?.base ?? "0",
        positionCapId: plumbing.capId,
        availableLiquidity: ref.market.availableLiquidity,
        allowedBorrowAmount: ref.market.allowedBorrowAmount,
        headroomUsd: before.headroomUsd,
        borrowFeePct: ref.market.borrowFeePct,
        maxBorrow: mb.value,
        maxBorrowBinding: mb.binding,
      };
      progress(
        w.ctx,
        `pre-flight: availableLiquidity ${ref.market.availableLiquidity} ${ref.symbol}; allowedBorrowAmount ${ref.market.allowedBorrowAmount} ${ref.symbol}; headroomUsd ${before.headroomUsd} USD; borrowFeePct ${ref.market.borrowFeePct} %; maxBorrow ${mb.value} ${ref.symbol} (binding: ${mb.binding})`,
      );
      return {
        warnings,
        guardrails: [maxBorrowGuardrail(amountHuman, mb, coin)],
        data: { capId: plumbing.capId, priceUpdateCoinTypes: updateTypes, maxBorrow: mb },
      };
    },
    risk: (w) =>
      projectRisk({
        action: "borrow",
        inputs: hfInputs(/** @type {any} */ (plumbing).portfolio),
        market,
        amountHuman: w.amount?.human ?? "0",
        minHf: w.flags.minHf,
        availableLiquidity: ref.market.availableLiquidity,
        maxBorrow: mbForSummary,
      }),
    build: (w) =>
      sdkBuild(
        "borrow",
        async () => {
          const client = await alphalend.get();
          return client.borrow({
            marketId: String(ref.marketId),
            amount: BigInt(/** @type {{ base: string }} */ (w.amount).base),
            coinType: ref.coinType,
            positionCapId: /** @type {any} */ (plumbing).capId,
            address: w.sender,
            priceUpdateCoinTypes: updateTypes,
          });
        },
        { lazer: true },
      ),
    expectedDebits: () => ({}),
    sideEffects: () => [sideEffect("ADDRESS_BALANCE_PROCEEDS")],
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export function main(rt, alphalend) {
  return runAlphalendWrite(rt, alphalend, { altKey: "max", altFlag: "--max" }, borrowJourney);
}

/**
 * @param {import("./markets.mjs").AlphalendRunOptions} [options]
 * @returns {Promise<number>} exit code
 */
export function run(options) {
  return runScript(SPEC, (rt) => main(rt, handleFrom(options, rt.env)), options);
}

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync(resolve(p));
  } catch {
    return resolve(p);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(safeRealpath(process.argv[1])).href) {
  process.exitCode = await run();
}
