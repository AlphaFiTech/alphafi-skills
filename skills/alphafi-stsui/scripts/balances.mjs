// @ts-check
// `balances.mjs` — R1 stSUI and SUI balances of one address (SPEC-ASK-006
// §D1, §D2.2; REQ-ASK-020, 025, 048). `getBalances(address, ["STSUI",
// "SUI"])` from `@alphafi/stsui-sdk` (base strings; a zero balance has no
// row ⇒ `0` once gRPC `getBalance` confirms it, Q-IMPL-ASK-105; a throw ⇒
// unknown, exit 4) plus the stSUI
// value in SUI at the fresh exchange rate, under `sections.stsuiBalances =
// { status, items: StSuiBalances }`. Composes with the alphalend and vaults
// positions scripts into the R1 portfolio view (setup SKILL.md recipe).
//
// Only the dependency-free `root.mjs` is imported statically (see
// info.mjs; Q-IMPL-ASK-104).
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [
  { ScriptError, applyError, causeText, progress, runScript, unknownSection, usageError },
  sdk,
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("./lib/sdk.mjs"),
]);
const {
  fetchBalances,
  fetchRateAndFees,
  graphqlHost,
  grpcTotalBalance,
  handleFrom,
  testnetWarning,
  toStSuiBalances,
} = sdk;

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-stsui",
  script: "balances.mjs",
  journey: "R1",
  kind: "read",
  description:
    "Show an address's stSUI and SUI balances (address balance + coin objects, via @alphafi/stsui-sdk getBalances) and the stSUI value in SUI at the current exchange rate. A zero balance is 0 (empty), a failed read is unknown (exit 4). --address or SUI_ADDRESS is required. Read-only; reaches Sui GraphQL.",
};

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").StsuiHandle} stsui
 */
export async function main({ env, envelope, ctx, client }, stsui) {
  if (!env.address) throw usageError("E_USAGE: --address or SUI_ADDRESS is required");
  const testnet = testnetWarning(env);
  if (testnet) envelope.warnings.push(testnet);
  const host = graphqlHost(env);
  envelope.sections ??= {};
  progress(ctx, `reading stSUI balances of ${env.address} from ${host}`);
  /** @type {{ stsuiBase: string, suiBase: string }} */
  let bases;
  try {
    const address = env.address;
    bases = await fetchBalances(stsui, address, {
      grpcBalance: (coinType) => grpcTotalBalance(client, address, coinType),
      warnings: envelope.warnings,
    });
  } catch (err) {
    const cause = causeText(err);
    envelope.sections.stsuiBalances = unknownSection(host, cause);
    applyError(
      envelope,
      new ScriptError("E_UPSTREAM", `E_UPSTREAM: ${host} gave no usable answer for stsuiBalances`, {
        cause,
      }),
    );
    return;
  }
  const { exchangeRate, causes } = await fetchRateAndFees(stsui);
  const items = toStSuiBalances(bases, exchangeRate);
  const empty = bases.stsuiBase === "0" && bases.suiBase === "0";
  envelope.sections.stsuiBalances = {
    status: exchangeRate === null ? "unknown" : empty ? "empty" : "ok",
    items,
  };
  if (exchangeRate === null) {
    // The amounts are known; the SUI valuation is not — report both (Q-SPEC-ASK-Q spirit).
    applyError(
      envelope,
      new ScriptError(
        "E_UPSTREAM",
        `E_UPSTREAM: stsui-sdk returned "0" for exchangeRate — ${host}; stSUI amounts are shown, valueInSui is unavailable`,
        { cause: causes.join(" | ") },
      ),
    );
  }
}

/**
 * @param {import("./info.mjs").StsuiRunOptions} [options]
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
