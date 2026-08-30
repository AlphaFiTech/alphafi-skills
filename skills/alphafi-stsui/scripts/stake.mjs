// @ts-check
// `stake.mjs` — W8 stSUI stake (mint) (SPEC-ASK-006 §D4; SPEC-ASK-003 §D4,
// §D9; REQ-ASK-033, 057, 065). Pre-flight: fresh exchange rate and fees
// (unknown ⇒ exit 4), the sender's SUI balance over gRPC against
// `amount + --max-gas` headroom. Builder `mint(LST_INFO, STSUI_COIN_TYPE,
// amountBase, address)` — a base-unit MIST string; the SDK splits the SUI
// from the gas coin and credits the stSUI to the address balance. Expected
// debits `{ SUI: amount }` (+ gas budget); expected outcome `amount /
// exchangeRate × (1 − sui_mint_fee_bps / 10 000)` stSUI at 10 bps. Side
// effect `SUI_FROM_GAS_COIN`.
//
// Only the dependency-free `root.mjs` is imported statically (see
// info.mjs; Q-IMPL-ASK-104).
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [{ runScript }, { balanceGuardrail }, { sideEffect }, sdk, runner] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/guardrails.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);
const { handleFrom } = sdk;
const {
  SUI_COIN,
  coinsFor,
  expectedStSuiBase,
  preflightRates,
  runStsuiWrite,
  sdkBuild,
  shortId,
  stsuiCoin,
  totalBalance,
} = runner;

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-stsui",
  script: "stake.mjs",
  journey: "W8",
  kind: "write",
  description:
    "Stake SUI for stSUI (instant mint through @alphafi/stsui-sdk). --amount in SUI (human units). Pre-flight: fresh exchange rate and mint fee (unknown ⇒ exit 4) and the wallet SUI balance minus the --max-gas headroom — the SUI is split from the gas coin, so the sender needs amount + gas. Expected stSUI = amount / exchangeRate × (1 − mint fee), checked against the simulation at --max-deviation-bps (default 10). Default mode is --dry-run.",
  defaults: { maxDeviationBps: 10 },
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function stakeJourney({ rt, stsui, conf }) {
  const stsuiOut = stsuiCoin(conf);
  /** @type {import("./lib/write-runner.mjs").Rates | undefined} */
  let rates;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W8",
    coin: { ...SUI_COIN },
    targets: { lst: `stSUI (${shortId(conf.LST_INFO)})` },
    coins: coinsFor(conf),
    maxDeviationBps: 10,
    async preflight(w) {
      rates = await preflightRates(stsui, rt.env);
      const params = w.envelope.params ?? (w.envelope.params = {});
      params.exchangeRate = rates.exchangeRate;
      params.suiMintFeeBps = rates.fees.suiMintFeeBps;
      const amountBase = /** @type {{ base: string }} */ (w.amount).base;
      return {
        guardrails: [
          balanceGuardrail({
            amountBase,
            balanceBase: await totalBalance(w, SUI_COIN.coinType),
            coin: SUI_COIN,
            maxGasSui: w.flags.maxGas,
          }),
        ],
      };
    },
    build: (w) =>
      sdkBuild(
        "stake (mint)",
        async () => {
          const mod = await stsui.get();
          return mod.mint(
            conf.LST_INFO,
            conf.STSUI_COIN_TYPE,
            /** @type {{ base: string }} */ (w.amount).base,
            w.sender,
          );
        },
        { env: rt.env },
      ),
    expectedDebits: (w) => ({
      [SUI_COIN.coinType]: /** @type {{ base: string }} */ (w.amount).base,
    }),
    expected: (w) => {
      if (!rates) return undefined;
      return {
        coinType: stsuiOut.coinType,
        symbol: stsuiOut.symbol,
        decimals: stsuiOut.decimals,
        expectedBase: expectedStSuiBase(/** @type {{ base: string }} */ (w.amount).base, rates),
        direction: "credit",
        feeBps: rates.fees.suiMintFeeBps,
        basis: `stSUI credited vs amount / exchangeRate × (1 − sui_mint_fee_bps / 10 000) at rate ${rates.exchangeRate}`,
      };
    },
    sideEffects: () => [sideEffect("SUI_FROM_GAS_COIN")],
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").StsuiHandle} stsui
 */
export function main(rt, stsui) {
  return runStsuiWrite(rt, stsui, {}, stakeJourney);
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
