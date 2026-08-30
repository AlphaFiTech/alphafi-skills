// @ts-check
// `withdraw.mjs` — W2 AlphaLend withdraw (SPEC-ASK-004 §D5.2, §D4;
// SPEC-ASK-003 §D6.2, §D8.2; REQ-ASK-027, 041, 057, 060, 063). Builder
// `client.withdraw({ marketId, amount, coinType, positionCapId, address,
// priceUpdateCoinTypes })` with the D4 cap and the complete price-update
// union; `--all` ⇒ `MAX_U64` with the supplied amount as the guardrail
// expectation. Pre-flight: `amount ≤ suppliedAmounts[Number(marketId)]`,
// `amount ≤ availableLiquidity`, `HF_after_withdraw ≥ --min-hf` (abort).
// The SDK does not set the sender (G-A7): the harness does before build.
// Build reaches `api.alphalend.xyz/lazer/update` (Lazer) — a failure there
// is exit 4 naming it. Proceeds land in the address balance.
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
  { capGuardrail, guardrail }, // from "../../alphafi-sui-setup/scripts/lib/guardrails.mjs"
  { runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { formatAmount, toBase }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { projectRisk }, // from "./lib/health-factor.mjs"
  { MARKET_REF_FLAGS, coinInfo, marketRisk }, // from "./lib/market-resolve.mjs"
  { POSITION_CAP_FLAG, amountsOf, hfInputs, positionPlumbing, priceUpdateCoinTypes }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
  { coinsFor, marketTarget, runAlphalendWrite, sdkBuild }, // from "./lib/write-runner.mjs"
] = await Promise.all([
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

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "withdraw.mjs",
  journey: "W2",
  kind: "write",
  description:
    "Withdraw supplied collateral from an AlphaLend market. Market ref: exactly one of --market-id / --coin-type / --symbol; --amount in human units or --all (MAX_U64). Pre-flight: supplied amount, market liquidity and the projected health factor (abort below --min-hf). Build fetches a Lazer price update from api.alphalend.xyz. Proceeds are credited to the address balance. Default mode is --dry-run.",
  flags: [...MARKET_REF_FLAGS, POSITION_CAP_FLAG],
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function withdrawJourney({ rt, alphalend, rows, ref: maybeRef }) {
  const ref = /** @type {import("./lib/market-resolve.mjs").MarketRef} */ (maybeRef);
  const coin = coinInfo(ref);
  /** @type {import("./lib/position-plumbing.mjs").PositionPlumbing | undefined} */
  let plumbing;
  /** @type {string[]} */
  let updateTypes = [];
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W2",
    coin,
    targets: marketTarget(ref),
    coins: coinsFor(ref),
    proceedsCoin: coin,
    async preflight(w) {
      plumbing = await positionPlumbing(alphalend, w.sender, rt.flags, rows, w.envelope.warnings);
      w.envelope.params = { ...(w.envelope.params ?? {}), positionCapId: plumbing.capId };
      updateTypes = priceUpdateCoinTypes(plumbing, ref.coinType);
      const supplied =
        amountsOf(plumbing.portfolio.suppliedAmounts).get(Number(ref.marketId)) ?? "0";
      const suppliedBase = toBase(supplied, ref.decimals);
      if (w.flags.all) {
        // The guardrail expectation for --all is the supplied amount (MAX_U64 goes to the builder).
        w.amount = { human: supplied, base: suppliedBase };
        w.envelope.params.amount = supplied;
        w.envelope.params.amountBase = suppliedBase;
      }
      const amountBase = w.amount?.base ?? "0";
      /** @type {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").GuardrailResult[]} */
      const guardrails = [];
      if (w.flags.all && BigInt(suppliedBase) === 0n) {
        guardrails.push(
          guardrail(
            "supplied",
            "preflight",
            "abort",
            false,
            `nothing supplied in market ${ref.marketId} (suppliedAmounts[${ref.marketId}] = 0 ${ref.symbol}); nothing to withdraw`,
          ),
        );
      } else {
        guardrails.push(
          capGuardrail({
            name: "supplied",
            constraint: `suppliedAmounts[${ref.marketId}]`,
            amountBase,
            capBase: suppliedBase,
            coin,
          }),
        );
      }
      guardrails.push(
        capGuardrail({
          name: "liquidity",
          constraint: "availableLiquidity",
          amountBase,
          capBase: toBase(ref.market.availableLiquidity, ref.decimals),
          coin,
        }),
      );
      return {
        guardrails,
        data: {
          capId: plumbing.capId,
          priceUpdateCoinTypes: updateTypes,
          supplied: formatAmount(suppliedBase, ref.symbol, ref.decimals),
        },
      };
    },
    risk: (w) =>
      projectRisk({
        action: "withdraw",
        inputs: hfInputs(/** @type {any} */ (plumbing).portfolio),
        market: marketRisk(ref.market),
        amountHuman: w.amount?.human ?? "0",
        minHf: w.flags.minHf,
        availableLiquidity: ref.market.availableLiquidity,
      }),
    build: (w) =>
      sdkBuild(
        "withdraw",
        async () => {
          const client = await alphalend.get();
          return client.withdraw({
            marketId: String(ref.marketId),
            amount: w.flags.all
              ? alphalend.MAX_U64
              : BigInt(/** @type {{ base: string }} */ (w.amount).base),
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
  return runAlphalendWrite(rt, alphalend, { altKey: "all", altFlag: "--all" }, withdrawJourney);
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
