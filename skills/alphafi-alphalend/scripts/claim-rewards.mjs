// @ts-check
// `claim-rewards.mjs` — W5 AlphaLend claim rewards (SPEC-ASK-004 §D5.5;
// SPEC-ASK-003 §D5, §D7; REQ-ASK-030, 057, 067). Builder
// `client.claimRewards({ positionCapId, address, claimAndDepositAlpha,
// claimAndDepositAll })` — both flags default false (plain claim to the
// address balance); the deprecated `claimAlpha`/`claimAll` are never
// passed. Pre-flight prints `rewardsToClaim[]` and `rewardsToClaimUsd`. The
// build is read-heavy (~2 s: the position and every reward market over
// Sui GraphQL). On mainnet SUI rewards ≥ 3 MIST are minted to stSUI (and
// re-supplied with --claim-and-deposit-all). The SDK does not set the
// sender (G-A7): the harness does. Expected debits: none (gas only).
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
  { SUI_DECIMALS, SUI_TYPE }, // from "../../alphafi-sui-setup/scripts/lib/gas.mjs"
  { progress, runScript }, // from "../../alphafi-sui-setup/scripts/lib/output.mjs"
  { sideEffect }, // from "../../alphafi-sui-setup/scripts/lib/summary.mjs"
  { dec, normalizeCoinType }, // from "./lib/market-resolve.mjs"
  { POSITION_CAP_FLAG, positionPlumbing }, // from "./lib/position-plumbing.mjs"
  { handleFrom }, // from "./lib/sdk.mjs"
  { addCoin, runAlphalendWrite, sdkBuild }, // from "./lib/write-runner.mjs"
] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/gas.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("./lib/market-resolve.mjs"),
  import("./lib/position-plumbing.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);
// Side-effect import kept from the static layout (same module graph).
await import("./lib/health-factor.mjs");

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef[]} */
export const CLAIM_FLAGS = [
  {
    name: "claim-and-deposit-alpha",
    key: "claimAndDepositAlpha",
    type: "boolean",
    description: "re-supply the ALPHA rewards into the position instead of receiving them",
  },
  {
    name: "claim-and-deposit-all",
    key: "claimAndDepositAll",
    type: "boolean",
    description:
      "re-supply every reward except ALPHA into the position (SUI rewards as stSUI) instead of receiving them",
  },
];

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-alphalend",
  script: "claim-rewards.mjs",
  journey: "W5",
  kind: "write",
  description:
    "Claim the unclaimed rewards of an AlphaLend position to the address balance (default), or re-supply them with --claim-and-deposit-alpha / --claim-and-deposit-all. Pre-flight prints rewardsToClaim and their USD value. On mainnet SUI rewards ≥ 3 MIST are minted to stSUI. Default mode is --dry-run.",
  flags: [POSITION_CAP_FLAG, ...CLAIM_FLAGS],
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function claimRewardsJourney({ rt, alphalend, rows }) {
  /** @type {import("./lib/position-plumbing.mjs").PositionPlumbing | undefined} */
  let plumbing;
  /** Coin metadata for every market coin (rewards are paid in market coins). */
  /** @type {Record<string, { symbol: string, decimals: number }>} */
  const coins = {};
  addCoin(coins, { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS });
  for (const r of rows) addCoin(coins, r);
  const metaOf = (/** @type {string} */ coinType) => {
    const key = normalizeCoinType(coinType);
    const row = rows.find((r) => normalizeCoinType(r.coinType) === key);
    return row
      ? { symbol: row.symbol, coinType: row.coinType, decimals: row.decimals }
      : { symbol: coinType.split("::").pop() ?? coinType, coinType, decimals: 0 };
  };
  /** @type {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} */
  const journey = {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W5",
    targets: {},
    coins,
    async preflight(w) {
      plumbing = await positionPlumbing(alphalend, w.sender, rt.flags, rows, w.envelope.warnings);
      /** @type {{ coinType: string, rewardAmount: unknown }[]} */
      const rewards = plumbing.portfolio.rewardsToClaim ?? [];
      const listed = rewards.map((r) => `${dec(r.rewardAmount)} ${metaOf(r.coinType).symbol}`);
      w.envelope.params = {
        ...(w.envelope.params ?? {}),
        positionCapId: plumbing.capId,
        claimAndDepositAlpha: String(w.flags.claimAndDepositAlpha === true),
        claimAndDepositAll: String(w.flags.claimAndDepositAll === true),
        rewardsToClaimUsd: dec(plumbing.portfolio.rewardsToClaimUsd),
        rewardsToClaim: listed.length ? listed.join(", ") : "(none)",
      };
      // §D7: the post-execution total balance is printed for the first reward coin.
      journey.proceedsCoin = rewards.length
        ? metaOf(rewards[0].coinType)
        : { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS };
      journey.targets = { positionCap: plumbing.capId };
      progress(
        w.ctx,
        `rewardsToClaim: ${w.envelope.params.rewardsToClaim} (${w.envelope.params.rewardsToClaimUsd} USD); the claim build reads every reward market over Sui GraphQL (≈ 2 s)`,
      );
      return { data: { capId: plumbing.capId, rewards } };
    },
    build: (w) =>
      sdkBuild("claimRewards", async () => {
        const client = await alphalend.get();
        return client.claimRewards({
          positionCapId: /** @type {any} */ (plumbing).capId,
          address: w.sender,
          claimAndDepositAlpha: w.flags.claimAndDepositAlpha === true,
          claimAndDepositAll: w.flags.claimAndDepositAll === true,
        });
      }),
    expectedDebits: () => ({}),
    sideEffects: (w) => [
      sideEffect("STSUI_MINT_FROM_REWARDS", {
        claimAndDepositAll: w.flags.claimAndDepositAll === true,
      }),
      sideEffect("ADDRESS_BALANCE_PROCEEDS"),
    ],
  };
  return journey;
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").AlphalendHandle} alphalend
 */
export function main(rt, alphalend) {
  return runAlphalendWrite(rt, alphalend, { marketRef: false }, claimRewardsJourney);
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
