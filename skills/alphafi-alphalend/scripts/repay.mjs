// @ts-check
// `repay.mjs` — W4 AlphaLend repay (SPEC-ASK-004 §D5.4; SPEC-ASK-003 §D6.2,
// §D8.3, Q-SPEC-ASK-H; REQ-ASK-029, 057, 060). Builder `client.repay({
// marketId, amount, coinType, positionCapId, address })`. The SDK has no
// repay-all sentinel (G-A5): `--all` = `ceil(debt × 10^decimals × 1.001)`
// (10 bps overshoot for interest accrued between read and execution), which
// must fit the wallet balance (else E_GUARD_BALANCE naming the shortfall —
// pass a smaller --amount instead). `HF_after_repay` is shown and never
// aborts. Expected debit: the amount; the over-payment is refunded to the
// address balance (REPAY_REFUND). No AlphaFi HTTP host during build.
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
  { Decimal }, // from "decimal.js"
  { balanceGuardrail, guardrail }, // from "../../alphafi-sui-setup/scripts/lib/guardrails.mjs"
  { runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { toHuman }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { projectRisk }, // from "./lib/health-factor.mjs"
  { MARKET_REF_FLAGS, coinInfo, marketRisk }, // from "./lib/market-resolve.mjs"
  { POSITION_CAP_FLAG, amountsOf, hfInputs, positionPlumbing }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
  { coinsFor, marketTarget, runAlphalendWrite, sdkBuild, totalBalance }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("decimal.js"),
  import("../../alphafi-sui-setup/scripts/lib/guardrails.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/health-factor.mjs"),
  import("./lib/market-resolve.mjs"),
  import("./lib/position-plumbing.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);

const D = Decimal.clone({ precision: 40, toExpNeg: -40, toExpPos: 40 });
/** §D8.3: 10 bps overshoot on `--all`. */
export const REPAY_ALL_OVERSHOOT = "1.001";

/**
 * `ceil(debtHuman × 10^decimals × 1.001)` as a base-unit string (Q-SPEC-ASK-H).
 * @param {string} debtHuman
 * @param {number} decimals
 */
export function repayAllBase(debtHuman, decimals) {
  return new D(debtHuman)
    .mul(new D(10).pow(decimals))
    .mul(REPAY_ALL_OVERSHOOT)
    .toDecimalPlaces(0, Decimal.ROUND_CEIL)
    .toFixed(0);
}

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "repay.mjs",
  journey: "W4",
  kind: "write",
  description:
    "Repay a debt in an AlphaLend market. Market ref: exactly one of --market-id / --coin-type / --symbol; --amount in human units or --all (the debt plus a 0.1 % overshoot for accrued interest; the excess is refunded to the address balance). Pre-flight: wallet balance (the shortfall is named). The projected health factor is shown and never aborts. Default mode is --dry-run.",
  flags: [...MARKET_REF_FLAGS, POSITION_CAP_FLAG],
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function repayJourney({ rt, alphalend, rows, ref: maybeRef }) {
  const ref = /** @type {import("./lib/market-resolve.mjs").MarketRef} */ (maybeRef);
  const coin = coinInfo(ref);
  /** @type {import("./lib/position-plumbing.mjs").PositionPlumbing | undefined} */
  let plumbing;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W4",
    coin,
    targets: marketTarget(ref),
    coins: coinsFor(ref),
    async preflight(w) {
      plumbing = await positionPlumbing(alphalend, w.sender, rt.flags, rows, w.envelope.warnings);
      const debt = amountsOf(plumbing.portfolio.borrowedAmounts).get(Number(ref.marketId)) ?? "0";
      /** @type {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").GuardrailResult[]} */
      const guardrails = [];
      if (w.flags.all) {
        if (new D(debt).lte(0)) {
          guardrails.push(
            guardrail(
              "debt",
              "preflight",
              "abort",
              false,
              `nothing borrowed in market ${ref.marketId} (borrowedAmounts[${ref.marketId}] = 0 ${ref.symbol}); nothing to repay`,
            ),
          );
        }
        const base = repayAllBase(debt, ref.decimals);
        w.amount = { human: toHuman(base, ref.decimals), base };
      }
      const amountBase = w.amount?.base ?? "0";
      w.envelope.params = {
        ...(w.envelope.params ?? {}),
        amount: w.amount?.human ?? "0",
        amountBase,
        positionCapId: plumbing.capId,
        debt,
      };
      const balanceBase = await totalBalance(w, ref.coinType);
      guardrails.push(
        balanceGuardrail({ amountBase, balanceBase, coin, maxGasSui: w.flags.maxGas }),
      );
      return { guardrails, data: { capId: plumbing.capId, debt, balanceBase } };
    },
    risk: (w) =>
      projectRisk({
        action: "repay",
        inputs: hfInputs(/** @type {any} */ (plumbing).portfolio),
        market: marketRisk(ref.market),
        amountHuman: w.amount?.human ?? "0",
        minHf: w.flags.minHf,
        availableLiquidity: ref.market.availableLiquidity,
      }),
    build: (w) =>
      sdkBuild("repay", async () => {
        const client = await alphalend.get();
        return client.repay({
          marketId: String(ref.marketId),
          amount: BigInt(/** @type {{ base: string }} */ (w.amount).base),
          coinType: ref.coinType,
          positionCapId: /** @type {any} */ (plumbing).capId,
          address: w.sender,
        });
      }),
    expectedDebits: (w) => ({ [ref.coinType]: /** @type {{ base: string }} */ (w.amount).base }),
    sideEffects: () => [sideEffect("REPAY_REFUND"), sideEffect("ADDRESS_BALANCE_PROCEEDS")],
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export function main(rt, alphalend) {
  return runAlphalendWrite(rt, alphalend, { altKey: "all", altFlag: "--all" }, repayJourney);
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
