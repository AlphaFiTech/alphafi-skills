// @ts-check
// Shared scaffolding for the stSUI write scripts (SPEC-ASK-006 §D4, §D5;
// SPEC-ASK-002 §D5 stage 1; SPEC-ASK-003 §D4, §D9; REQ-ASK-033, 034, 057,
// 065): pure usage checks first (sender for the key-less modes, the amount
// flags), then `runWrite` with the journey the script builds — every hook
// of the safety layer comes from the harness defaults (Q-IMPL-ASK-031).
// Also the fresh rate/fee pre-flight (unknown ⇒ exit 4 naming the field and
// the GraphQL host), the gRPC balance read the W8 guard uses, the stSUI
// balance guard with the W9 "insufficient stSUI" wording, the mapping of the
// SDK's client-side `Insufficient balance` throw to that same guard (exit 5,
// never exit 4 — it can surface from the builder or from `tx.build()`),
// the exact expected-outcome arithmetic and the dual-form coin map.
import "../../../alphafi-sui-setup/scripts/lib/root.mjs";
import { normalizeStructTag } from "@mysten/sui/utils";
import { Decimal } from "decimal.js";

import { runWrite } from "../../../alphafi-sui-setup/scripts/lib/modes.mjs";
import { guardrail } from "../../../alphafi-sui-setup/scripts/lib/guardrails.mjs";
import {
  ScriptError,
  causeText,
  usageError,
} from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { SUI_DECIMALS, SUI_TYPE } from "../../../alphafi-sui-setup/scripts/lib/gas.mjs";
import { formatAmount } from "../../../alphafi-sui-setup/scripts/lib/units.mjs";
import {
  STSUI_DECIMALS,
  STSUI_SYMBOL,
  fetchRateAndFees,
  unavailableText,
  graphqlHost,
  testnetWarning,
} from "./sdk.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} ScriptRuntime
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} JourneySpec
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").TransactionLike} TransactionLike
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").GuardrailResult} GuardrailResult
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {import("./sdk.mjs").StsuiHandle} StsuiHandle
 * @typedef {import("./sdk.mjs").StsuiConf} StsuiConf
 * @typedef {import("./sdk.mjs").StSuiFees} StSuiFees
 * @typedef {{ exchangeRate: string, fees: StSuiFees }} Rates
 * @typedef {{ rt: ScriptRuntime, stsui: StsuiHandle, conf: StsuiConf }} JourneyInputs
 */

// Exact arithmetic for the §D9 expectations (18-decimal headroom).
const D = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 60 });

/** The SUI coin as the harness's `CoinInfo`. */
export const SUI_COIN = Object.freeze({
  symbol: "SUI",
  coinType: SUI_TYPE,
  decimals: SUI_DECIMALS,
});

/** The stSUI coin for the active conf. @param {StsuiConf} conf */
export function stsuiCoin(conf) {
  return { symbol: STSUI_SYMBOL, coinType: conf.STSUI_COIN_TYPE, decimals: STSUI_DECIMALS };
}

/** `0x1adb…fd5f5` for the action-line target. @param {string} id */
export function shortId(id) {
  return id.length > 12 ? `${id.slice(0, 6)}…${id.slice(-5)}` : id;
}

/** The sender for the key-less modes: `--address` / `SUI_ADDRESS`. @param {RuntimeEnv} env */
export function requireAddress(env) {
  if (!env.address)
    throw usageError(
      "E_USAGE: --address or SUI_ADDRESS is required as the sender for --dry-run / --emit-tx (no key is required or read)",
    );
  return env.address;
}

/**
 * Exactly one of `--amount` and `--all` (or `--amount` alone).
 * @param {ScriptRuntime["flags"]} flags
 * @param {{ all?: boolean }} options `all: true` admits `--all`
 */
export function assertAmountFlags(flags, options = {}) {
  const hasAmount = typeof flags.amount === "string";
  const all = flags.all === true;
  if (options.all) {
    if (hasAmount && all)
      throw usageError("E_USAGE: pass either --amount <human> or --all, not both");
    if (!hasAmount && !all) throw usageError("E_USAGE: pass --amount <human> or --all");
    return;
  }
  if (all) throw usageError("E_USAGE: --all is not accepted here; pass --amount <human> in SUI");
  if (!hasAmount) throw usageError("E_USAGE: pass --amount <human> in SUI");
}

/** @param {string} coinType */
function norm(coinType) {
  try {
    return normalizeStructTag(coinType);
  } catch {
    return coinType;
  }
}

/**
 * Coin metadata for the harness's balance-change rendering, keyed by both
 * the given and the normalised (long-form) type: gRPC balance changes
 * carry `0x000…2::sui::SUI` while the SDK uses the short form
 * (Q-IMPL-ASK-012, Q-IMPL-ASK-066).
 * @param {StsuiConf} conf
 */
export function coinsFor(conf) {
  /** @type {Record<string, { symbol: string, decimals: number }>} */
  const coins = {};
  for (const coin of [SUI_COIN, stsuiCoin(conf)]) {
    const meta = { symbol: coin.symbol, decimals: coin.decimals };
    coins[coin.coinType] = meta;
    coins[norm(coin.coinType)] = meta;
  }
  return coins;
}

/**
 * The sender's total balance of a coin via gRPC `core.getBalance`
 * (address balance + coin objects), as a base-unit string.
 * @param {WriteRuntime} rt
 * @param {string} coinType
 */
export async function totalBalance(rt, coinType) {
  // Pre-flight runs before the endpoint probe: the lazy handle may still be a promise.
  const client = await rt.client.get();
  const result = await client.core.getBalance({ owner: rt.sender, coinType });
  return String(result?.balance?.balance ?? result?.balance ?? "0");
}

/**
 * Fresh exchange rate and fees (`ignoreCache: true`); an unavailable
 * answer is exit 4 `E_UPSTREAM` naming the field(s) and the GraphQL host —
 * the write never proceeds on an unknown rate or fee (§D4/§D5).
 * @param {StsuiHandle} stsui
 * @param {RuntimeEnv} env
 * @returns {Promise<Rates>}
 */
export async function preflightRates(stsui, env) {
  const r = await fetchRateAndFees(stsui);
  if (r.exchangeRate === null || r.fees === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: stsui-sdk ${unavailableText(r.unavailable, r.reasons)} — ${graphqlHost(env)}; refusing to build on an unknown rate or fee`,
      { cause: r.causes.join(" | ") },
    );
  }
  return { exchangeRate: r.exchangeRate, fees: r.fees };
}

/**
 * `amount / exchangeRate × (1 − suiMintFeeBps / 10 000)` in stSUI base
 * units (W8, §D4) — may carry a fractional part (exact arithmetic).
 * @param {string} amountBase MIST
 * @param {Rates} rates
 */
export function expectedStSuiBase(amountBase, rates) {
  return new D(amountBase)
    .div(new D(rates.exchangeRate))
    .mul(new D(1).minus(new D(rates.fees.suiMintFeeBps).div(10000)))
    .toFixed();
}

/**
 * `amount × exchangeRate × (1 − redeemFeeBps / 10 000)` in MIST (W9, §D5).
 * @param {string} amountBase stSUI base
 * @param {Rates} rates
 */
export function expectedSuiBase(amountBase, rates) {
  return new D(amountBase)
    .mul(new D(rates.exchangeRate))
    .mul(new D(1).minus(new D(rates.fees.redeemFeeBps).div(10000)))
    .toFixed();
}

/** The W9 wording for a short stSUI balance. @param {bigint | string} have @param {bigint | string} need */
export function insufficientStSuiText(have, need) {
  return `insufficient stSUI: have ${formatAmount(have, STSUI_SYMBOL, STSUI_DECIMALS)}, need ${formatAmount(need, STSUI_SYMBOL, STSUI_DECIMALS)}`;
}

/**
 * W9 pre-flight `balance` guardrail (`E_GUARD_BALANCE`): `amount ≤ stSUI
 * balance`, and a positive amount (so `--all` on an empty balance refuses).
 * @param {{ amountBase: string, balanceBase: string }} input
 * @returns {GuardrailResult}
 */
export function stsuiBalanceGuardrail(input) {
  const amount = BigInt(input.amountBase);
  const balance = BigInt(input.balanceBase);
  const passed = amount > 0n && amount <= balance;
  return guardrail(
    "balance",
    "preflight",
    "abort",
    passed,
    passed
      ? `amount ${formatAmount(amount, STSUI_SYMBOL, STSUI_DECIMALS)} within stSUI balance ${formatAmount(balance, STSUI_SYMBOL, STSUI_DECIMALS)}`
      : insufficientStSuiText(balance, amount),
    {
      observed: formatAmount(amount, STSUI_SYMBOL, STSUI_DECIMALS),
      limit: formatAmount(balance, STSUI_SYMBOL, STSUI_DECIMALS),
    },
  );
}

/** The stsui-sdk / `coinWithBalance` client-side pre-flight message. @param {unknown} err */
export function isInsufficientBalanceError(err) {
  return /insufficient balance/i.test(causeText(err));
}

/**
 * Map the SDK's `Insufficient balance of …::STSUI` throw to exit 5
 * `E_GUARD_BALANCE` with the W9 wording (no network write happened).
 * @param {unknown} err
 * @param {{ haveBase: string, needBase: string }} amounts
 */
export function insufficientStSuiError(err, amounts) {
  // After a passing pre-flight guard `have ≥ need`: say what actually
  // happened instead of printing a contradiction (review m5; Q-IMPL-ASK-176).
  const text =
    BigInt(amounts.haveBase) >= BigInt(amounts.needBase)
      ? `the SDK reports insufficient stSUI although the pre-flight read showed ${formatAmount(amounts.haveBase, STSUI_SYMBOL, STSUI_DECIMALS)} ≥ ${formatAmount(amounts.needBase, STSUI_SYMBOL, STSUI_DECIMALS)} requested — the balance changed since, or only part of it is spendable as Coin objects; re-read and retry`
      : insufficientStSuiText(amounts.haveBase, amounts.needBase);
  return new ScriptError("E_GUARD_BALANCE", `E_GUARD_BALANCE: ${text} (SDK: ${causeText(err)})`, {
    cause: err,
  });
}

/**
 * Wrap an SDK builder call: a throw is an upstream failure (exit 4 naming
 * Sui GraphQL, never exit 5) unless `options.map` turns it into a
 * `ScriptError`; an `undefined` result is upstream too.
 * @param {string} what e.g. "stake (mint)"
 * @param {() => Promise<any>} build
 * @param {{ env: RuntimeEnv, map?: (err: unknown) => ScriptError | undefined }} options
 * @returns {Promise<any>}
 */
export async function sdkBuild(what, build, options) {
  const host = graphqlHost(options.env);
  /** @type {any} */
  let tx;
  try {
    tx = await build();
  } catch (err) {
    if (err instanceof ScriptError) throw err;
    const mapped = options.map?.(err);
    if (mapped) throw mapped;
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK failed to build the ${what} transaction — ${host} gave no usable answer: ${causeText(err)}`,
      { cause: err },
    );
  }
  if (tx === undefined || tx === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK returned no ${what} transaction (${host} gave no usable answer)`,
    );
  }
  return tx;
}

/**
 * The SDK's `Transaction` with its `build()` guarded: `coinWithBalance`
 * resolves the sender's coins at build time (SPEC-ASK-002 stage 3), so the
 * client-side `Insufficient balance` pre-flight can surface there rather
 * than from the builder call. `map` decides what becomes a `ScriptError`;
 * everything else propagates unchanged.
 * @param {TransactionLike} tx
 * @param {(err: unknown) => ScriptError | undefined} map
 * @returns {TransactionLike}
 */
export function guardTxBuild(tx, map) {
  return {
    setSenderIfNotSet: (sender) => tx.setSenderIfNotSet(sender),
    setGasBudget: (budget) => tx.setGasBudget(budget),
    getData: () => tx.getData(),
    async build(options) {
      try {
        return await tx.build(options);
      } catch (err) {
        if (err instanceof ScriptError) throw err;
        throw map(err) ?? err;
      }
    },
  };
}

/**
 * Run a stSUI write: pure usage checks → the configured handle (`getConf`
 * ids) → journey → `runWrite`. The journey factory runs before `runWrite`,
 * so nothing is read, built or simulated until the flags are valid.
 * @param {ScriptRuntime} rt
 * @param {StsuiHandle} stsui
 * @param {{ all?: boolean }} options `all: true` admits `--all`
 * @param {(inputs: JourneyInputs) => Promise<JourneySpec> | JourneySpec} makeJourney
 */
export async function runStsuiWrite(rt, stsui, options, makeJourney) {
  const { flags, env, envelope, ctx, client } = rt;
  if (flags.mode !== "execute") requireAddress(env);
  assertAmountFlags(flags, { all: options.all });
  const testnet = testnetWarning(env);
  if (testnet) envelope.warnings.push(testnet);
  const conf = await stsui.conf();
  const journey = await makeJourney({ rt, stsui, conf });
  await runWrite(journey, flags, env, { client, envelope, ctx, argv: ctx.argv });
}
