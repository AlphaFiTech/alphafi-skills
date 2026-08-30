// @ts-check
// `health.mjs` — R3 AlphaLend health factor (SPEC-ASK-004 §D1, §D2.4;
// SPEC-ASK-003 §D6.1; REQ-ASK-022). Same cap selection and fresh portfolio
// as positions.mjs, then the Move-verified derivation
// `HF = liquidationThreshold / borrowLimitUsed` from `health-factor.mjs`
// (the SDK has no HF method) plus one `MarketRisk` row per market the
// position touches; supply-only prints `∞ / no debt`. Read-only.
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
  { runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { POSITION_CAP_FLAG, healthReport, runPositionRead }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("./lib/position-plumbing.mjs"),
  import("./lib/sdk.mjs"),
]);
// Side-effect import kept from the static layout (same module graph).
await import("./lib/health-factor.mjs");

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "health.mjs",
  journey: "R3",
  kind: "read",
  description:
    "Derive an address's AlphaLend health factor (liquidationThreshold / borrowLimitUsed, liquidatable below 1), borrow-limit utilisation and USD headroom, with the per-market risk parameters (LTV, liquidation threshold, borrow weight, price). Supply-only positions show '∞ / no debt'. Read-only; reaches api.alphalend.xyz and Sui GraphQL.",
  flags: [POSITION_CAP_FLAG],
};

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export async function main(rt, alphalend) {
  await runPositionRead(rt, alphalend, "health", (portfolio, rows) =>
    healthReport(portfolio, rows),
  );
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
