// @ts-check
// `pools.mjs` — R4 AlphaFi vault pools (SPEC-ASK-005 §D1, §D2.1, §D2.2;
// REQ-ASK-023, 025, 044, 048). Lists every pool of the six v1 strategy
// types as a `PoolRow` (APR components + APY, TVL in human units and USD,
// coin types, the §D8.4 warnings) under `sections.pools`; `--type` narrows
// the types, `--pool-id` / `--pool-name` narrow to one pool with the §D2.2
// resolution rules. Read-only; reaches api.alphafi.xyz and api.alphalend.xyz.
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
  {
    POOL_REF_FLAGS,
    TYPE_FLAG,
    assertOnePoolRef,
    loadPoolRows,
    mergeRepeatedFlag,
    poolRefFlagsGiven,
    resolvePoolRef,
    typesFromFlags,
  }, // from "./lib/pool-resolve.mjs"
  { ALPHAFI_API_HOST, handleFrom }, // from "./lib/sdk.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("./lib/pool-resolve.mjs"),
  import("./lib/sdk.mjs"),
]);

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-vaults",
  script: "pools.mjs",
  journey: "R4",
  kind: "read",
  description:
    "List the AlphaFi vault pools of the six v1 strategy types (Lending, Lp, AutobalanceLp, AlphaVault, FungibleLending, FungibleLp): pool id and name, strategy type, coin types, APR components and APY, TVL (human + USD) and the low-TVL / implausible-APY warnings. --type narrows the types; --pool-id / --pool-name narrow to one pool. Read-only; reaches api.alphafi.xyz and api.alphalend.xyz.",
  flags: [TYPE_FLAG, ...POOL_REF_FLAGS],
};

/**
 * @typedef {import("../../alphafi-sui-setup/scripts/lib/output.mjs").RunOptions & { vaults?: import("./lib/sdk.mjs").VaultsHandle }} VaultsRunOptions
 */

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").VaultsHandle} vaults
 */
export async function main({ flags, envelope, ctx }, vaults) {
  // Flag-shape errors are usage errors raised before any network call.
  const types = typesFromFlags(flags);
  const filtered = poolRefFlagsGiven(flags).length > 0;
  if (filtered) assertOnePoolRef(flags);
  progress(ctx, `reading vault pools from ${ALPHAFI_API_HOST} (types: ${types.join(", ")})`);
  /** @type {import("./lib/pool-resolve.mjs").PoolRow[] | undefined} */
  let rows;
  await readSections(envelope, [
    {
      name: "pools",
      host: ALPHAFI_API_HOST,
      read: async () => {
        rows = (await loadPoolRows(vaults, types)).rows;
        return rows;
      },
    },
  ]);
  // Resolution errors (unknown name/id, non-v1 type) are exit 2, not upstream.
  if (filtered && rows && envelope.sections) {
    const ref = await resolvePoolRef(vaults, rows, flags, envelope.warnings);
    envelope.sections.pools = { status: "ok", items: [ref.pool] };
  }
}

/**
 * Entry used by the main guard and by the unit tests (injectable context
 * plus an injectable SDK handle). Repeated `--type` flags are merged first.
 * @param {VaultsRunOptions} [options]
 * @returns {Promise<number>} exit code
 */
export function run(options) {
  const argv = mergeRepeatedFlag(options?.argv ?? process.argv.slice(2), "type");
  return runScript(SPEC, (rt) => main(rt, handleFrom(options, rt.env)), { ...options, argv });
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
