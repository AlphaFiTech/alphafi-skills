// @ts-check
// `unstake.mjs` — W9 stSUI unstake (redeem), the INSTANT path (SPEC-ASK-006
// §D5; SPEC-ASK-003 §D4, §D7, §D9; REQ-ASK-034, 057, 065, 067). Pre-flight:
// fresh exchange rate and fees (unknown ⇒ exit 4), the sender's stSUI
// balance via `getBalances` (`--all` = the full balance; `amount ≤ balance`,
// else exit 5 "insufficient stSUI: have <x>, need <y>"). Builder
// `redeem(LST_INFO, STSUI_COIN_TYPE, amountBase, address)` — the SDK's
// client-side `Insufficient balance` throw (builder or `tx.build()`) maps
// to the same exit 5 with no network write. Expected debits `{ stSUI:
// amount }`; expected outcome `amount × exchangeRate × (1 −
// redeem_fee_bps / 10 000)` SUI at 10 bps, compared net of gas. SUI is
// returned in the same transaction to the address balance — no ticket, no
// epoch wait, no ETA; the dry-run is the only guard against an exhausted
// liquid reserve (G-S2).
//
// Only the dependency-free `root.mjs` is imported statically (see
// info.mjs; Q-IMPL-ASK-104).
import "../../alphafi-sui-setup/scripts/lib/root.mjs";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [{ runScript }, { sideEffect }, { formatAmount, toHuman }, sdk, runner] = await Promise.all([
  import("../../alphafi-sui-setup/scripts/lib/output.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/summary.mjs"),
  import("../../alphafi-sui-setup/scripts/lib/units.mjs"),
  import("./lib/sdk.mjs"),
  import("./lib/write-runner.mjs"),
]);
const { STSUI_DECIMALS, STSUI_SYMBOL, fetchBalances, grpcTotalBalance, handleFrom } = sdk;
const {
  SUI_COIN,
  coinsFor,
  expectedSuiBase,
  guardTxBuild,
  insufficientStSuiError,
  isInsufficientBalanceError,
  preflightRates,
  runStsuiWrite,
  sdkBuild,
  shortId,
  stsuiBalanceGuardrail,
  stsuiCoin,
} = runner;

/** The instant-path statement carried in `params.path` (SPEC-ASK-006 §D5). */
export const INSTANT_PATH =
  "instant — SUI is returned in the same transaction; no ticket, no epoch wait, no ETA. The dry-run simulation is the only guard against an exhausted liquid reserve (not observable from the SDK): a Move abort here means the reserve cannot cover this redeem right now.";

/** @type {import("../../alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
export const SPEC = {
  skill: "alphafi-stsui",
  script: "unstake.mjs",
  journey: "W9",
  kind: "write",
  description:
    'Unstake stSUI for SUI — the instant path (redeem through @alphafi/stsui-sdk): SUI is returned in the same transaction to the address balance; no ticket, no epoch wait, no ETA. --amount in stSUI (human units) or --all for the full stSUI balance. Pre-flight: fresh exchange rate and redeem fee (unknown ⇒ exit 4) and amount ≤ stSUI balance (else exit 5 "insufficient stSUI"). Expected SUI = amount × exchangeRate × (1 − redeem fee), checked net of gas at --max-deviation-bps (default 10). Default mode is --dry-run.',
  defaults: { maxDeviationBps: 10 },
};

/**
 * @param {import("./lib/write-runner.mjs").JourneyInputs} inputs
 * @returns {import("../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
export function unstakeJourney({ rt, stsui, conf }) {
  const coin = stsuiCoin(conf);
  /** @type {import("./lib/write-runner.mjs").Rates | undefined} */
  let rates;
  let balanceBase = "0";
  const mapInsufficient = (/** @type {unknown} */ err, /** @type {string} */ needBase) =>
    isInsufficientBalanceError(err)
      ? insufficientStSuiError(err, { haveBase: balanceBase, needBase })
      : undefined;
  return {
    skill: SPEC.skill,
    script: SPEC.script,
    journey: "W9",
    coin,
    targets: { lst: `stSUI (${shortId(conf.LST_INFO)})` },
    params: { path: INSTANT_PATH },
    coins: coinsFor(conf),
    maxDeviationBps: 10,
    proceedsCoin: { ...SUI_COIN },
    async preflight(w) {
      rates = await preflightRates(stsui, rt.env);
      balanceBase = (
        await fetchBalances(stsui, w.sender, {
          grpcBalance: (coinType) => grpcTotalBalance(w.client, w.sender, coinType),
          warnings: w.envelope.warnings,
          only: ["STSUI"],
        })
      ).stsuiBase;
      const params = w.envelope.params ?? (w.envelope.params = {});
      params.exchangeRate = rates.exchangeRate;
      params.redeemFeeBps = rates.fees.redeemFeeBps;
      params.stsuiBalance = formatAmount(balanceBase, STSUI_SYMBOL, STSUI_DECIMALS);
      if (w.flags.all) {
        // `--all` = the full stSUI balance (a zero balance fails the guard below).
        w.amount = { human: toHuman(balanceBase, STSUI_DECIMALS), base: balanceBase };
        params.amount = w.amount.human;
        params.amountBase = w.amount.base;
      }
      const amountBase = w.amount?.base ?? "0";
      return { guardrails: [stsuiBalanceGuardrail({ amountBase, balanceBase })] };
    },
    build: async (w) => {
      const amountBase = /** @type {{ base: string }} */ (w.amount).base;
      const map = (/** @type {unknown} */ err) => mapInsufficient(err, amountBase);
      const tx = await sdkBuild(
        "unstake (redeem)",
        async () => {
          const mod = await stsui.get();
          return mod.redeem(conf.LST_INFO, conf.STSUI_COIN_TYPE, amountBase, w.sender);
        },
        { env: rt.env, map },
      );
      return guardTxBuild(tx, map);
    },
    expectedDebits: (w) => ({ [coin.coinType]: /** @type {{ base: string }} */ (w.amount).base }),
    expected: (w) => {
      if (!rates) return undefined;
      return {
        coinType: SUI_COIN.coinType,
        symbol: SUI_COIN.symbol,
        decimals: SUI_COIN.decimals,
        expectedBase: expectedSuiBase(/** @type {{ base: string }} */ (w.amount).base, rates),
        direction: "credit",
        feeBps: rates.fees.redeemFeeBps,
        basis: `SUI credited (net of gas) vs amount × exchangeRate × (1 − redeem_fee_bps / 10 000) at rate ${rates.exchangeRate}`,
      };
    },
    sideEffects: () => [sideEffect("ADDRESS_BALANCE_PROCEEDS")],
  };
}

/**
 * @param {import("../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} rt
 * @param {import("./lib/sdk.mjs").StsuiHandle} stsui
 */
export function main(rt, stsui) {
  return runStsuiWrite(rt, stsui, { all: true }, unstakeJourney);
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
