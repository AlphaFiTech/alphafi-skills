// @ts-check
// `deposit.mjs` — W6 AlphaFi vault deposit (SPEC-ASK-005 §D4; SPEC-ASK-003
// §D8.4, §D9; REQ-ASK-031, 057, 064, 065). Dispatch by the resolved pool's
// `strategyType`: `Lp`/`AutobalanceLp` need exactly one side flag (exit 2
// before any estimate/build/simulate) and spend a derived second leg sized
// by `estimateLpAmounts`; the single-leg types reject the side flags.
// Builder `sdk.deposit({ poolId, address, amount: bigint, isAmountA? })` —
// `coinType` is never passed (unread, G-V9). Pre-flight: every leg against
// the wallet balance (SUI with the --max-gas headroom), the §D8.4 TVL/APY
// warnings. Expected debits: the named leg exact, the derived leg at
// --max-deviation-bps (default 100). `Lending` (Navi) builds reach Pyth
// Hermes and cost ≈ 0.064 SUI gas (NAVI_ORACLE_GAS).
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
  { balanceGuardrail, warnThresholds }, // from "../../alphafi-sui-setup/scripts/lib/guardrails.mjs"
  { runScript, usageError }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { formatAmount, toHuman }, // from "../../alphafi-sui-setup/scripts/lib/units.mjs"
  { POOL_REF_FLAGS, poolTarget }, // from "./lib/pool-resolve.mjs"
  { handleFrom, isLpType }, // from "./lib/sdk.mjs"
  { SIDE_FLAGS, coinsFor, runVaultsWrite, sdkBuild, sideFromFlags, totalBalance }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/guardrails.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/pool-resolve.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-vaults",
  script: "deposit.mjs",
  journey: "W6",
  kind: "write",
  description:
    "Deposit into an AlphaFi vault pool. Pool ref: exactly one of --pool-id / --pool-name; --amount in human units of the deposited coin. Lp / AutobalanceLp pools need exactly one of --is-amount-a / --is-amount-b and also spend the other leg (sized by estimateLpAmounts); single-asset pools reject the side flags. Pre-flight: every leg against the wallet balance (SUI minus the --max-gas headroom) and the low-TVL / implausible-APY warnings; Lending (Navi) deposits perform an oracle update (Pyth Hermes, gas ≈ 0.064 SUI). Default mode is --dry-run.",
  flags: [...POOL_REF_FLAGS, ...SIDE_FLAGS],
  defaults: { maxDeviationBps: 100 },
};

/**
 * @typedef {import("./lib/sdk.mjs").CoinInfo} CoinInfo
 * @typedef {{ coinType: string, symbol: string, human: string, base: string }} LpLeg
 * @typedef {{ isAmountA: boolean, amountA: LpLeg, amountB: LpLeg }} LpLegs
 */

/**
 * `LpLegs` from an `estimateLpAmounts` answer (`[amountA, amountB]` base
 * strings; `amount` is the side named by `isAmountA` — T34).
 * @param {[string, string] | string[]} estimate
 * @param {boolean} isAmountA
 * @param {CoinInfo} a
 * @param {CoinInfo} b
 * @returns {LpLegs}
 */
export function toLpLegs(estimate, isAmountA, a, b) {
  const leg = (/** @type {CoinInfo} */ coin, /** @type {unknown} */ base) => ({
    coinType: coin.coinType,
    symbol: coin.symbol,
    base: String(base ?? "0"),
    human: toHuman(String(base ?? "0"), coin.decimals),
  });
  return { isAmountA, amountA: leg(a, estimate?.[0]), amountB: leg(b, estimate?.[1]) };
}

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function depositJourney({ rt, vaults, ref }) {
  const side = sideFromFlags(rt.flags);
  const lp = isLpType(ref.strategyType);
  // Dispatch (SPEC-ASK-005 §D4): before any estimate, build or simulation.
  if (lp && side === undefined) {
    throw usageError(
      `E_USAGE: ${ref.poolName} is an ${ref.strategyType} pool — pass exactly one of --is-amount-a (${ref.legs[0].symbol}) / --is-amount-b (${ref.legs[1].symbol}) to say which coin --amount is in`,
    );
  }
  if (!lp && side !== undefined) {
    throw usageError(
      `E_USAGE: ${ref.poolName} is a single-asset ${ref.strategyType} pool (${ref.legs[0].symbol}); --is-amount-a / --is-amount-b apply to two-leg pools (Lp / AutobalanceLp / FungibleLp) only`,
    );
  }
  const [a, b] = ref.legs;
  const coin = lp && side === false ? b : a;
  const derivedCoin = lp ? (side === false ? a : b) : undefined;
  /** @type {LpLegs | undefined} */
  let legs;
  const lending = ref.strategyType === "Lending";
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W6",
    coin,
    targets: poolTarget(ref),
    coins: coinsFor(ref.legs),
    maxDeviationBps: 100,
    async preflight(w) {
      const amountBase = w.amount?.base ?? "0";
      /** @type {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").GuardrailResult[]} */
      const guardrails = [];
      if (lp && derivedCoin) {
        const sdk = await vaults.get();
        const estimate = await sdk.estimateLpAmounts({
          poolId: ref.poolId,
          amount: amountBase,
          isAmountA: side === true,
        });
        legs = toLpLegs(estimate, side === true, a, b);
        const params = w.envelope.params ?? (w.envelope.params = {});
        params.legA = formatAmount(legs.amountA.base, a.symbol, a.decimals);
        params.legB = formatAmount(legs.amountB.base, b.symbol, b.decimals);
        for (const [label, leg, info] of /** @type {const} */ ([
          ["leg A", legs.amountA, a],
          ["leg B", legs.amountB, b],
        ])) {
          guardrails.push(
            balanceGuardrail({
              amountBase: leg.base,
              balanceBase: await totalBalance(w, info.coinType),
              coin: info,
              maxGasSui: w.flags.maxGas,
              leg: `${label} (${info.symbol})`,
            }),
          );
        }
      } else {
        guardrails.push(
          balanceGuardrail({
            amountBase,
            balanceBase: await totalBalance(w, coin.coinType),
            coin,
            maxGasSui: w.flags.maxGas,
          }),
        );
      }
      // §D8.4 (Q-SPEC-ASK-C): TVL floor and APY plausibility as warn guardrails.
      guardrails.push(
        ...warnThresholds({ tvlUsd: ref.pool.tvl.alphafiUsd, apyPct: ref.pool.apr.apy }),
      );
      return { guardrails, data: { legs } };
    },
    build: (w) =>
      sdkBuild(
        "deposit",
        async () => {
          const sdk = await vaults.get();
          return sdk.deposit({
            poolId: ref.poolId,
            address: w.sender,
            amount: BigInt(/** @type {{ base: string }} */ (w.amount).base),
            ...(lp ? { isAmountA: side === true } : {}),
          });
        },
        { hermes: lending },
      ),
    expectedDebits: (w) => {
      const amountBase = /** @type {{ base: string }} */ (w.amount).base;
      if (!lp || !legs || !derivedCoin) return { [coin.coinType]: amountBase };
      const derived = side === true ? legs.amountB : legs.amountA;
      return {
        [coin.coinType]: amountBase,
        [derivedCoin.coinType]: { base: derived.base, derived: true },
      };
    },
    expected: (w) => {
      const amountBase = /** @type {{ base: string }} */ (w.amount).base;
      if (lp && legs && derivedCoin) {
        const derived = side === true ? legs.amountB : legs.amountA;
        return {
          coinType: derivedCoin.coinType,
          symbol: derivedCoin.symbol,
          decimals: derivedCoin.decimals,
          expectedBase: derived.base,
          direction: "debit",
          feeBps: "0",
          basis: `derived LP leg (${derivedCoin.symbol}) debited vs estimateLpAmounts`,
        };
      }
      return {
        coinType: coin.coinType,
        symbol: coin.symbol,
        decimals: coin.decimals,
        expectedBase: amountBase,
        direction: "debit",
        feeBps: "0",
        basis: `${coin.symbol} debited vs amount`,
      };
    },
    sideEffects: () => {
      /** @type {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").SideEffect[]} */
      const out = [];
      if (lp && legs && derivedCoin) {
        const derived = side === true ? legs.amountB : legs.amountA;
        out.push(sideEffect("LP_SECOND_LEG", { amount: `${derived.human} ${derivedCoin.symbol}` }));
      }
      if (lending) out.push(sideEffect("NAVI_ORACLE_GAS"));
      return out;
    },
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").VaultsHandle} vaults
 */
export function main(rt, vaults) {
  return runVaultsWrite(rt, vaults, {}, depositJourney);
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
