// @ts-check
// `markets.mjs` — R2 AlphaLend markets (SPEC-ASK-004 §D1, §D2.1, §D2.2;
// REQ-ASK-021, 025, 044, 048). Lists every active market as a `MarketRow`
// (human units straight from the SDK, `supplyApy` per `references/markets.md`)
// under `sections.markets`; `--market-id` / `--coin-type` / `--symbol`
// narrow the list to one market with the §D2.2 resolution rules. Read-only.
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
  { progress, readSections, runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { MARKET_REF_FLAGS, assertOneMarketRef, loadMarketRows, marketRefFlagsGiven, resolveMarketRef }, // from "./lib/market-resolve.mjs"
  { ALPHALEND_API_HOST, handleFrom }, // from "./lib/sdk.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("./lib/market-resolve.mjs"),
  import("./lib/sdk.mjs"),
]);
// Side-effect import kept from the static layout (same module graph).
await import("./lib/health-factor.mjs");

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "markets.mjs",
  journey: "R2",
  kind: "read",
  description:
    "List the active AlphaLend markets: supply/borrow APR components, supplyApy, TVL, utilisation, price, LTV, liquidation threshold, borrow weight, liquidity and caps (human units). Optional --market-id / --coin-type / --symbol narrow to one market. Read-only; reaches api.alphalend.xyz.",
  flags: MARKET_REF_FLAGS,
};

/**
 * @typedef {import("../../alphafi-sui-setup/scripts/lib/output.mjs").RunOptions & { alphalend?: import("./lib/sdk.mjs").AlphalendHandle }} AlphalendRunOptions
 */

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export async function main({ flags, envelope, ctx }, alphalend) {
  const filtered = marketRefFlagsGiven(flags).length > 0;
  // Flag-shape errors are usage errors raised before any network call.
  if (filtered) assertOneMarketRef(flags);
  progress(ctx, `reading AlphaLend markets from ${ALPHALEND_API_HOST}`);
  /** @type {import("./lib/market-resolve.mjs").MarketRow[] | undefined} */
  let rows;
  await readSections(envelope, [
    {
      name: "markets",
      host: ALPHALEND_API_HOST,
      read: async () => {
        rows = await loadMarketRows(alphalend, envelope.warnings);
        return rows;
      },
    },
  ]);
  // Resolution errors (unknown id/type, ambiguous symbol) are exit 2, not upstream.
  if (filtered && rows && envelope.sections) {
    envelope.sections.markets = { status: "ok", items: [resolveMarketRef(rows, flags).market] };
  }
}

/**
 * Entry used by the main guard and by the unit tests (injectable context
 * plus an injectable SDK handle).
 * @param {AlphalendRunOptions} [options]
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
