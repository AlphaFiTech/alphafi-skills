// @ts-check
// `positions.mjs` — R1 AlphaLend positions (SPEC-ASK-004 §D1, §D2.3, §D4;
// REQ-ASK-020, 025, 035, 048). Picks the PositionCap deterministically
// (oldest first, or `--position-cap-id`), reads that cap's portfolio fresh
// and emits `sections.positions = { status, positionCaps: { used, others },
// items: PositionRow[], totals }`; no cap ⇒ `status: "empty"`. Read-only.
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
  { POSITION_CAP_FLAG, positionRows, runPositionRead }, // from "./lib/position-plumbing.mjs"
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
  script: "positions.mjs",
  journey: "R1",
  kind: "read",
  description:
    "Show an address's AlphaLend position: supplied and borrowed amounts per market (human units and base), USD values, net worth and unclaimed rewards. Several PositionCaps are surfaced, never collapsed. Read-only; reaches api.alphalend.xyz and Sui GraphQL.",
  flags: [POSITION_CAP_FLAG],
};

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export async function main(rt, alphalend) {
  await runPositionRead(rt, alphalend, "positions", (portfolio, rows) =>
    positionRows(portfolio, rows),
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
