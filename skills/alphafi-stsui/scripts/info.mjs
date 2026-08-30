// @ts-check
// `info.mjs` — R5 stSUI exchange rate, APR/APY, total staked SUI and fees
// (SPEC-ASK-006 §D1, §D2.1, §D6, Q-SPEC-ASK-Q; REQ-ASK-024, 025, 044, 048).
// Five direct `@alphafi/stsui-sdk` reads (`stSuiExchangeRate`,
// `fetchStSuiAPY`, `fetchStSuiAPR`, `fetchTotalSuiStaked`, `getFees`), the
// id-taking ones with `ignoreCache: true`, under `sections.stsui = {
// status, info: StSuiInfo }`. A silent `"0"` / `"Infinity"` / `undefined`
// (or a throw) marks that field `null`, lists it in `unavailable`, makes the
// section `unknown` and exits 4 — with every field that did come back still
// populated. USD TVL is not read (no `api.alphafi.xyz` dependency).
//
// Import order matters: only the dependency-free `root.mjs` is imported
// statically, so a checkout without `node_modules` exits 3 `E_DEPS_MISSING`
// (SPEC-ASK-001 §D4) instead of dying on Node's own module-resolution
// error before any of our code runs (Q-IMPL-ASK-104).
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [{ ScriptError, applyError, progress, runScript, usageError }, sdk] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("./lib/sdk.mjs"),
]);
const { fetchStSuiInfo, graphqlHost, handleFrom, testnetWarning, unavailableText } = sdk;

/** The APR/APY window flag (SPEC-ASK-006 §D1). @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} */
export const DAYS_FLAG = {
  name: "days",
  key: "days",
  type: "integer",
  default: 7,
  value: "<n>",
  description:
    "trailing window for APR/APY: the last <n> epoch-to-epoch rate changes (≈ <n> days), averaged; default 7",
};

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-stsui",
  script: "info.mjs",
  journey: "R5",
  kind: "read",
  description:
    "Show the stSUI exchange rate (SUI per stSUI), the APR and APY over a trailing --days window, the total staked SUI and the four fee rates in bps, read directly from @alphafi/stsui-sdk with caches bypassed. A field the SDK cannot answer is reported as unavailable (never 0) and the script exits 4 with the rest still shown. Read-only; reaches Sui GraphQL.",
  flags: [DAYS_FLAG],
};

/**
 * @typedef {import("../../alphafi-sui-setup/scripts/lib/output.mjs").RunOptions & {
 *   stsui?: import("./lib/sdk.mjs").StsuiHandle,
 *   loadStsui?: () => Promise<any>,
 * }} StsuiRunOptions
 */

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").StsuiHandle} stsui
 */
export async function main({ flags, env, envelope, ctx }, stsui) {
  const days = Number(flags.days);
  // A zero window makes the SDK answer "0" for both APR and APY: refuse it before any read.
  if (!Number.isInteger(days) || days < 1)
    throw usageError("E_USAGE: --days must be an integer ≥ 1");
  const testnet = testnetWarning(env);
  if (testnet) envelope.warnings.push(testnet);
  const host = graphqlHost(env);
  progress(ctx, `reading stSUI info from ${host} (window ${days} days)`);
  const { info, causes, reasons } = await fetchStSuiInfo(stsui, days);
  envelope.sections ??= {};
  envelope.sections.stsui = { status: info.unavailable.length === 0 ? "ok" : "unknown", info };
  if (info.unavailable.length > 0) {
    // Q-SPEC-ASK-Q: the partial record is populated AND the run exits 4.
    applyError(
      envelope,
      new ScriptError(
        "E_UPSTREAM",
        `E_UPSTREAM: stsui-sdk ${unavailableText(info.unavailable, reasons)} — ${host}`,
        { cause: causes.join(" | ") },
      ),
    );
  }
}

/**
 * Entry used by the main guard and by the unit tests (injectable context
 * plus an injectable SDK handle or module loader).
 * @param {StsuiRunOptions} [options]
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
