// @ts-check
// `supply.mjs` — W1 AlphaLend supply (SPEC-ASK-004 §D5.1; SPEC-ASK-003
// §D8.1; REQ-ASK-026, 057, 062). Builder `client.supply({ marketId, amount,
// coinType, address, positionCapId? })` — the D4-selected cap is passed
// explicitly when the sender owns one; with none the SDK creates a
// PositionCap (warn + POSITION_CAP_CREATED). Pre-flight: balance with the
// --max-gas headroom for SUI, `amount ≤ allowedDepositAmount`. Expected
// debit: the amount. No AlphaFi HTTP host during build.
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
  { balanceGuardrail, capGuardrail, positionCapGuardrail }, // from "../../alphafi-sui-setup/scripts/lib/guardrails.mjs"
  { runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { toBase }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { MARKET_REF_FLAGS, coinInfo }, // from "./lib/market-resolve.mjs"
  { POSITION_CAP_FLAG, multiCapLine, selectPositionCap }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
  { coinsFor, marketTarget, runAlphalendWrite, sdkBuild, totalBalance }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/guardrails.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/market-resolve.mjs"),
  import("./lib/position-plumbing.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);
// Side-effect import kept from the static layout (same module graph).
await import("./lib/health-factor.mjs");

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "supply.mjs",
  journey: "W1",
  kind: "write",
  description:
    "Supply (add collateral to) an AlphaLend market. Market ref: exactly one of --market-id / --coin-type / --symbol; --amount in human units. Pre-flight: balance (minus the --max-gas headroom for SUI) and the market's allowedDepositAmount; a first-time sender gets a PositionCap created. Default mode is --dry-run.",
  flags: [...MARKET_REF_FLAGS, POSITION_CAP_FLAG],
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function supplyJourney({ rt, alphalend, ref: maybeRef }) {
  const ref = /** @type {import("./lib/market-resolve.mjs").MarketRef} */ (maybeRef);
  const coin = coinInfo(ref);
  /** @type {string | undefined} */
  let capId;
  let capCount = 0;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W1",
    coin,
    targets: marketTarget(ref),
    coins: coinsFor(ref),
    async preflight(w) {
      const amountBase = w.amount?.base ?? "0";
      // D4 with zero caps allowed: the SDK creates one for a first-time sender.
      const sel = await selectPositionCap(alphalend, w.sender, rt.flags, { required: false });
      capId = sel.capId;
      capCount = sel.caps.length;
      const line = multiCapLine(sel);
      const balanceBase = await totalBalance(w, ref.coinType);
      return {
        warnings: line ? [line] : [],
        guardrails: [
          balanceGuardrail({ amountBase, balanceBase, coin, maxGasSui: w.flags.maxGas }),
          capGuardrail({
            name: "deposit_cap",
            constraint: "allowedDepositAmount",
            amountBase,
            capBase: toBase(ref.market.allowedDepositAmount, ref.decimals),
            coin,
          }),
          positionCapGuardrail(capCount),
        ],
        data: { capId, capCount, balanceBase },
      };
    },
    build: (w) =>
      sdkBuild("supply", async () => {
        const client = await alphalend.get();
        return client.supply({
          marketId: String(ref.marketId),
          amount: BigInt(/** @type {{ base: string }} */ (w.amount).base),
          coinType: ref.coinType,
          address: w.sender,
          ...(capId ? { positionCapId: capId } : {}),
        });
      }),
    expectedDebits: (w) => ({ [ref.coinType]: /** @type {{ base: string }} */ (w.amount).base }),
    sideEffects: (w) =>
      capCount === 0 ? [sideEffect("POSITION_CAP_CREATED", { sender: w.sender })] : [],
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export function main(rt, alphalend) {
  return runAlphalendWrite(rt, alphalend, {}, supplyJourney);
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
