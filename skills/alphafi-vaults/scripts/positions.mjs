// @ts-check
// `positions.mjs` — R1 AlphaFi vault positions (SPEC-ASK-005 §D1, §D2.3;
// REQ-ASK-020, 025, 035, 048). `getUserPortfolio(address, V1_TYPES)`
// filtered to the pools with a non-zero USD value (AlphaVault:
// `stakedAlphaUsdValue`) as `VaultPositionRow`s — tokens with symbols and
// human amounts keyed by the pool's strategy type (G-V1), AlphaVault
// withdrawal tickets with ETA and `claimable` — under
// `sections.vaultPositions`, plus `getWalletBalances(address)` under
// `sections.walletBalances`. Zero non-zero pools ⇒ `status: "empty"`; an
// SDK throw ⇒ `unknown` naming the host (exit 4). Read-only.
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
  { progress, readSections, runScript, usageError }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { toHuman }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { coinInfoFor, loadPoolRows, toPoolRef }, // from "./lib/pool-resolve.mjs"
  { isNonZero, positionTokens, usdValueOf, withdrawalTickets }, // from "./lib/receipts.mjs"
  {
    ALPHAFI_API_HOST,
    ALPHALEND_API_HOST,
    SUI_GRAPHQL_HOST,
    V1_TYPES,
    handleFrom,
    normalizeCoinType,
  }, // from "./lib/sdk.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/pool-resolve.mjs"),
  import("./lib/receipts.mjs"),
  import("./lib/sdk.mjs"),
]);

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-vaults",
  script: "positions.mjs",
  journey: "R1",
  kind: "read",
  description:
    "Show one address's AlphaFi vault positions (pools of the six v1 strategy types with a non-zero USD value: tokens with symbols and human amounts, AlphaVault withdrawal tickets with ETA and claimable), the portfolio totals (net worth, aggregated APY, ALPHA rewards to claim) and the wallet's coin balances. Read-only; reaches api.alphafi.xyz, api.alphalend.xyz and Sui GraphQL.",
};

/**
 * @typedef {import("./lib/receipts.mjs").PositionToken} PositionToken
 * @typedef {import("./lib/receipts.mjs").WithdrawalTicket} WithdrawalTicket
 * @typedef {{ poolId: string, poolName: string, strategyType: string, usdValue: string,
 *   tokens: PositionToken[], withdrawals?: WithdrawalTicket[] }} VaultPositionRow
 */

/** The sender: `--address` / `SUI_ADDRESS` (exit 2 before any read when missing). @param {import("../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} env */
export function requireAddress(env) {
  if (!env.address) throw usageError("E_USAGE: --address or SUI_ADDRESS is required");
  return env.address;
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").VaultsHandle} vaults
 */
export async function main({ env, envelope, ctx }, vaults) {
  const address = requireAddress(env);
  const now = ctx.now();
  progress(ctx, `reading vault positions of ${address} from ${ALPHAFI_API_HOST}`);
  await readSections(envelope, [
    {
      name: "vaultPositions",
      host: `${ALPHAFI_API_HOST} / ${ALPHALEND_API_HOST}`,
      read: async () => {
        const { rows, coins } = await loadPoolRows(vaults, [...V1_TYPES]);
        const sdk = await vaults.get();
        /** @type {any} */
        const portfolio = await sdk.getUserPortfolio(address, [...V1_TYPES]);
        if (!portfolio || !(portfolio.poolBalances instanceof Map)) return undefined;
        /** @type {VaultPositionRow[]} */
        const items = [];
        for (const [poolId, balance] of portfolio.poolBalances) {
          if (!isNonZero(balance)) continue;
          const row = rows.find((r) => r.poolId.toLowerCase() === String(poolId).toLowerCase());
          if (!row) continue; // not a v1 pool
          const ref = toPoolRef(row, coins);
          /** @type {VaultPositionRow} */
          const item = {
            poolId: ref.poolId,
            poolName: ref.poolName,
            strategyType: ref.strategyType,
            usdValue: usdValueOf(balance),
            tokens: positionTokens(balance, ref),
          };
          if (ref.strategyType === "AlphaVault") item.withdrawals = withdrawalTickets(balance, now);
          items.push(item);
        }
        return {
          items,
          netWorth: String(portfolio.netWorth ?? "0"),
          aggregatedApy: String(portfolio.aggregatedApy ?? "0"),
          alphaRewardsToClaim: String(portfolio.alphaRewardsToClaim ?? "0"),
        };
      },
    },
    {
      name: "walletBalances",
      host: SUI_GRAPHQL_HOST,
      read: async () => {
        const sdk = await vaults.get();
        /** @type {Map<string, string> | undefined} */
        const balances = await sdk.getWalletBalances(address);
        if (!(balances instanceof Map)) return undefined;
        const coins = (await vaults.coinInfos()) ?? new Map();
        return [...balances.entries()].map(([coinType, base]) => {
          const known = coins.get(normalizeCoinType(coinType));
          return {
            coinType,
            symbol: known ? known.symbol : coinInfoFor(coinType, coins).symbol,
            amountHuman: known ? toHuman(String(base), known.decimals) : String(base),
            amountBase: String(base),
          };
        });
      },
    },
  ]);
  // Zero non-zero pools is a genuine empty (exit 0), not an error.
  const sec = envelope.sections?.vaultPositions;
  if (sec && sec.status === "ok" && Array.isArray(sec.items) && sec.items.length === 0)
    sec.status = "empty";
}

/**
 * @param {import("./pools.mjs").VaultsRunOptions} [options]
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
