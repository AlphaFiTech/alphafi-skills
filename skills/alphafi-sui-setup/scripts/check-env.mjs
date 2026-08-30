// @ts-check
// `check-env.mjs` — the setup skill's environment probe (SPEC-ASK-002 §D4;
// REQ-ASK-042, 043). Resolves the SPEC-ASK-002 §D2 environment, runs the
// gRPC `core.getReferenceGasPrice()` probe EAGERLY (every other script runs
// it lazily on first use) and prints: network, rpcUrl, referenceGasPrice,
// the presence — never the value — of SUI_ADDRESS / SUI_PRIVATE_KEY, the
// Node version, and the SPEC-ASK-001 §D3.2 host list the environment must
// reach. A JSON-RPC / HTTP answer exits 3 `E_RPC_NOT_GRPC` with the gRPC
// hint; an unreachable host exits 3 `E_RPC_UNREACHABLE`. `--help` prints
// usage without constructing a client; `--json` prints the envelope.
//
// Read-only: this script never builds, signs or executes anything and
// never reads the private key.
import "./lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Root-first import layout (Q-IMPL-ASK-104): only the dependency-free
// `root.mjs` is imported statically above, so a checkout without
// `node_modules` exits 3 `E_DEPS_MISSING` before any package import;
// every SDK-dependent module is loaded here, after that check (each
// slot is annotated with the module it comes from).
const [
  { progress, runScript }, // from "./lib/output.mjs"
] = await Promise.all([import("./lib/output.mjs")]);

/**
 * Per-skill hosts (SPEC-ASK-001 §D3.2 — the normative list repeated by the
 * README §Prerequisites and `alphafi-sui-setup/SKILL.md`). The setup skill
 * itself reaches only the gRPC fullnode; the others are listed so one probe
 * run tells an operator everything the four skills need.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const HOSTS = Object.freeze({
  "alphafi-sui-setup": ["Sui mainnet gRPC fullnode (fullnode.mainnet.sui.io:443)"],
  "alphafi-alphalend": [
    "gRPC fullnode",
    "Sui GraphQL (graphql.mainnet.sui.io)",
    "api.alphalend.xyz (reads + Lazer price updates for withdraw/borrow)",
    "api.alphafi.xyz",
    "ws.stsui.com (best-effort stSUI staking APR on markets.mjs; unreachable ⇒ stakingApr 0)",
  ],
  "alphafi-vaults": [
    "gRPC fullnode",
    "Sui GraphQL",
    "api.alphalend.xyz",
    "api.alphafi.xyz",
    "hermes.pyth.network (only for Lending/Navi deposits)",
  ],
  "alphafi-stsui": ["gRPC fullnode", "Sui GraphQL", "api.alphafi.xyz (USD TVL only)"],
});

/** @type {import("./lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-sui-setup",
  script: "check-env.mjs",
  kind: "read",
  description:
    "Validate the environment: resolve SUI_NETWORK / SUI_RPC_URL, probe the gRPC endpoint with getReferenceGasPrice, and list the hosts the skills need. Read-only; no key is read.",
};

/**
 * @param {Record<string, string | undefined> | undefined} vars
 * @param {string} name
 */
function isSet(vars, name) {
  const v = vars?.[name];
  return typeof v === "string" && v.trim() !== "";
}

/**
 * Script body: eager probe, then the two sections.
 * @param {import("./lib/output.mjs").ScriptRuntime} rt
 */
export async function main({ env, client, envelope, ctx }) {
  progress(ctx, `probing ${env.rpcUrl} (gRPC getReferenceGasPrice)`);
  // Throws a mapped ScriptError (exit 3) on a JSON-RPC answer or an
  // unreachable host — the envelope writer records it.
  const referenceGasPrice = await client.referenceGasPrice();

  /** @type {Record<string, unknown>} */
  const environment = {
    status: "ok",
    network: env.network,
    rpcUrl: env.rpcUrl,
    referenceGasPrice,
    nodeVersion: process.version,
    // Presence only (SPEC-ASK-002 §D4): values are never printed here.
    suiAddressSet: isSet(ctx.envVars, "SUI_ADDRESS"),
    suiPrivateKeySet: env.hasKey,
  };
  if (env.graphqlUrl !== undefined) environment.graphqlUrl = env.graphqlUrl;
  if (env.alphafiApiUrl !== undefined) environment.alphafiApiUrl = env.alphafiApiUrl;

  /** @type {Record<string, unknown>} */
  const hosts = { status: "ok" };
  for (const [skill, list] of Object.entries(HOSTS)) hosts[skill] = list.join(", ");

  envelope.sections = { environment, hosts };
}

/**
 * Entry used by the main guard and by the unit tests (injectable context).
 * @param {import("./lib/output.mjs").RunOptions} [options]
 * @returns {Promise<number>} exit code
 */
export function run(options) {
  return runScript(SPEC, main, options);
}

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync(resolve(p));
  } catch {
    return resolve(p);
  }
}

// Main guard: run only when invoked directly (argv[1] may be a symlinked
// path while import.meta.url is the realpath, so compare realpaths).
if (process.argv[1] && import.meta.url === pathToFileURL(safeRealpath(process.argv[1])).href) {
  process.exitCode = await run();
}
