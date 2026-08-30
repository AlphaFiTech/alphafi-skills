// @ts-check
// One configured `@alphafi/stsui-sdk` module per process (SPEC-ASK-006 §D1,
// §D6; REQ-ASK-017, 024, 044, 048, 050). The SDK is a bag of free functions
// over module-level singletons: `setConf("production" | "testing")` selects
// the id set, `setGraphQLUrl` replaces the Sui GraphQL client every read
// goes through (there is no gRPC knob — the SDK has no write client). The
// handle imports the package lazily, applies both knobs once from
// `RuntimeEnv`, and exposes `getConf().LST_INFO` / `STSUI_COIN_TYPE`. It is
// the injectable seam the unit tests replace with the stsui stub
// (SPEC-ASK-007 §D1 stubbing contract). The read helpers below turn the
// SDK's silent `"0"` / `"Infinity"` / `undefined` answers into
// `unavailable` fields (Q-SPEC-ASK-Q) — never into a value of zero.
import "../../../alphafi-sui-setup/scripts/lib/root.mjs";
import { Decimal } from "decimal.js";

import { importSdk } from "../../../alphafi-sui-setup/scripts/lib/root.mjs";
import { sdkOptions } from "../../../alphafi-sui-setup/scripts/lib/env.mjs";
import { causeText } from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { toHuman } from "../../../alphafi-sui-setup/scripts/lib/units.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {{ LST_INFO: string, STSUI_COIN_TYPE: string }} StsuiConf
 * @typedef {{
 *   get: () => Promise<any>,          // the configured @alphafi/stsui-sdk module (free functions)
 *   conf: () => Promise<StsuiConf>,   // getConf() ids after setConf
 * }} StsuiHandle
 * @typedef {{ suiMintFeeBps: string, redeemFeeBps: string, spreadFeeBps: string, redeemFeeDistributionComponentBps: string }} StSuiFees
 * @typedef {{
 *   exchangeRate: string | null,      // SUI per stSUI
 *   apyPct: string | null, aprPct: string | null, windowDays: number,
 *   totalStakedSui: string | null,
 *   fees: StSuiFees | null,
 *   unavailable: string[],            // names of fields that returned "0"/"Infinity"/undefined or threw
 * }} StSuiInfo
 * @typedef {{
 *   stsui: { amountHuman: string, amountBase: string, valueInSui: string | null },
 *   sui: { amountHuman: string, amountBase: string },
 * }} StSuiBalances
 */

// Exact arithmetic for rate × amount products (18-decimal headroom).
const D = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 60 });

/** The mainnet stSUI coin type (`coins.STSUI.type`, 9 decimals) — the value `getConf("production").STSUI_COIN_TYPE` returns. */
export const STSUI_COIN_TYPE =
  "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";
export const STSUI_DECIMALS = 9;
export const STSUI_SYMBOL = "stSUI";
/** Hosts named in upstream errors (SPEC-ASK-006 §D6). */
export const ALPHAFI_API_HOST = "api.alphafi.xyz";
export const GRAPHQL_DEFAULTS = Object.freeze({
  mainnet: "https://graphql.mainnet.sui.io/graphql",
  testnet: "https://graphql.testnet.sui.io/graphql",
});

/**
 * The Sui GraphQL host the SDK reads through, for error messages:
 * host + full URL — `SUI_GRAPHQL_URL` when set, else the network default.
 * @param {RuntimeEnv} env
 */
export function graphqlHost(env) {
  const url = env.graphqlUrl ?? GRAPHQL_DEFAULTS[env.network];
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // Not a URL: name it verbatim.
  }
  return `Sui GraphQL ${host} (${url})`;
}

/**
 * The SDK's internal `common/graphql.js` — where `setGraphQLUrl` lives.
 * `@alphafi/stsui-sdk 2.0.3` does not re-export it from the package entry
 * and its `exports` map admits only ".", so a bare deep import is refused;
 * resolving the entry (`dist/esm/index.js`) and importing the sibling by
 * file URL reaches the same module instance the SDK's own reads use (ESM
 * module identity is the resolved URL). Observed live 2026-08-30
 * (SPEC-ASK-007 §D6 item 6): the exported call was a TypeError.
 */
async function importStsuiGraphqlModule() {
  const entry = import.meta.resolve("@alphafi/stsui-sdk");
  return import(new URL("./common/graphql.js", entry).href);
}

/**
 * Apply `SUI_GRAPHQL_URL` to the SDK: the exported `setGraphQLUrl` when the
 * package offers it, else the internal module's; neither ⇒ a clear error
 * (the override cannot be honoured silently — REQ-ASK-044).
 * @param {any} mod the imported package
 * @param {string} url
 * @param {() => Promise<any>} loadGraphql
 */
async function applyGraphqlOverride(mod, url, loadGraphql) {
  if (typeof mod.setGraphQLUrl === "function") {
    await mod.setGraphQLUrl(url);
    return;
  }
  let internal;
  try {
    internal = await loadGraphql();
  } catch (err) {
    throw new Error(
      `@alphafi/stsui-sdk does not expose setGraphQLUrl (not exported by the package entry, internal common/graphql.js unreachable: ${causeText(err)}) — SUI_GRAPHQL_URL cannot be applied to the stsui reads; unset it to use the network default`,
      { cause: err },
    );
  }
  if (typeof internal?.setGraphQLUrl !== "function") {
    throw new Error(
      "@alphafi/stsui-sdk does not expose setGraphQLUrl (neither the package entry nor common/graphql.js) — SUI_GRAPHQL_URL cannot be applied to the stsui reads; unset it to use the network default",
    );
  }
  await internal.setGraphQLUrl(url);
}

/**
 * Create the per-process handle. The package is imported and configured on
 * the first call, once. `options.load` replaces the package import and
 * `options.loadGraphql` the internal `common/graphql.js` import (unit tests
 * only).
 * @param {RuntimeEnv} env
 * @param {{ load?: () => Promise<any>, loadGraphql?: () => Promise<any> }} [options]
 * @returns {StsuiHandle}
 */
export function createStsuiHandle(env, options = {}) {
  /** @type {Promise<{ mod: any, conf: StsuiConf }> | undefined} */
  let loaded;
  const load = () => {
    loaded ??= (async () => {
      const mod = await (options.load ? options.load() : importSdk("@alphafi/stsui-sdk"));
      const opts = sdkOptions(env);
      // "testing" selects the testnet id set; every other network is "production".
      await mod.setConf(opts.stsuiConf === "testing" ? "testing" : "production");
      if (opts.graphqlUrl !== undefined) {
        await applyGraphqlOverride(
          mod,
          opts.graphqlUrl,
          options.loadGraphql ?? importStsuiGraphqlModule,
        );
      }
      const conf = await mod.getConf();
      return {
        mod,
        conf: { LST_INFO: String(conf.LST_INFO), STSUI_COIN_TYPE: String(conf.STSUI_COIN_TYPE) },
      };
    })();
    return loaded;
  };
  return {
    async get() {
      return (await load()).mod;
    },
    async conf() {
      return (await load()).conf;
    },
  };
}

/**
 * The domain scripts' `run(options)` accept the setup harness options plus
 * an injectable handle (or a module loader); production runs construct the
 * handle from the resolved env.
 * @param {{ stsui?: StsuiHandle, loadStsui?: () => Promise<any> } | undefined} options
 * @param {RuntimeEnv} env
 * @returns {StsuiHandle}
 */
export function handleFrom(options, env) {
  if (options?.stsui) return options.stsui;
  return createStsuiHandle(env, options?.loadStsui ? { load: options.loadStsui } : {});
}

/**
 * The testnet caveat (research G-S1): `setConf("testing")` switches the
 * ids, but `getBalances` keys its coin table on the mainnet stSUI type.
 * @param {RuntimeEnv} env
 * @returns {string | undefined}
 */
export function testnetWarning(env) {
  if (env.network !== "testnet") return undefined;
  return 'W_TESTNET_BEST_EFFORT: setConf("testing") is applied, but @alphafi/stsui-sdk 2.0.3 keys getBalances on the mainnet stSUI coin type (G-S1); testnet reads and builds are unverified best-effort';
}

// ---------------------------------------------------------------------------
// Reads (SPEC-ASK-006 §D2)
// ---------------------------------------------------------------------------

/**
 * A string-returning SDK read: `"0"`, `"Infinity"`, `"NaN"`, `undefined`,
 * `null` or a non-finite value ⇒ unavailable (`null`), else the string.
 * @param {unknown} value
 * @returns {string | null}
 */
export function readString(value) {
  if (value === undefined || value === null) return null;
  const s = String(value);
  if (s === "0" || s === "Infinity" || s === "-Infinity" || s === "NaN" || s === "") return null;
  return s;
}

/**
 * `FeeConfig` → the four bps strings the skill reports; `undefined` (the
 * SDK's failure value) ⇒ `null`. Individual bps of `"0"` are real values
 * here (the mainnet SUI mint fee is 0), never sentinels.
 * @param {any} fees
 * @returns {StSuiFees | null}
 */
export function readFees(fees) {
  if (!fees || typeof fees !== "object") return null;
  const bps = (/** @type {unknown} */ v) => (v === undefined || v === null ? null : String(v));
  const out = {
    suiMintFeeBps: bps(fees.sui_mint_fee_bps),
    redeemFeeBps: bps(fees.redeem_fee_bps),
    spreadFeeBps: bps(fees.spread_fee_bps),
    redeemFeeDistributionComponentBps: bps(fees.redeem_fee_distribution_component_bps),
  };
  if (Object.values(out).some((v) => v === null)) return null;
  return /** @type {StSuiFees} */ (out);
}

/**
 * @typedef {{ name: string, value: unknown, error?: string }} ReadOutcome
 */

/**
 * Run one SDK read, capturing a throw as the outcome's `error` (the
 * caller decides the field is unavailable) and the SDK's console noise into
 * `noise`. The SDK reports through `console.error` in most places and
 * `console.log("error", err)` in `common/utils.js` (observed live 2026-08-30
 * with an unreachable GraphQL host: the line landed on stdout ahead of the
 * `--json` envelope), so all three console channels are captured while a
 * read runs — stdout must carry the envelope alone (SPEC-ASK-002 §D6).
 * @param {string} name
 * @param {() => Promise<unknown> | unknown} read
 * @param {string[]} noise
 * @returns {Promise<ReadOutcome>}
 */
async function attempt(name, read, noise) {
  const original = { error: console.error, log: console.log, warn: console.warn };
  const capture = (/** @type {unknown[]} */ ...args) => {
    noise.push(`${name}: ${args.map((a) => (typeof a === "string" ? a : causeText(a))).join(" ")}`);
  };
  console.error = capture;
  console.log = capture;
  console.warn = capture;
  try {
    return { name, value: await read() };
  } catch (err) {
    return { name, value: undefined, error: causeText(err) };
  } finally {
    console.error = original.error;
    console.log = original.log;
    console.warn = original.warn;
  }
}

/**
 * R5 — the five reads of SPEC-ASK-006 §D2.1, every id-taking one with
 * `ignoreCache: true`. Returns the (possibly partial) `StSuiInfo` plus the
 * cause text for the unavailable fields.
 * @param {StsuiHandle} stsui
 * @param {number} days
 * @returns {Promise<{ info: StSuiInfo, causes: string[], reasons: Record<string, string> }>}
 */
export async function fetchStSuiInfo(stsui, days) {
  const [mod, conf] = await Promise.all([stsui.get(), stsui.conf()]);
  /** @type {string[]} */
  const noise = [];
  const outcomes = [
    await attempt("exchangeRate", () => mod.stSuiExchangeRate(conf.LST_INFO, true), noise),
    await attempt("apyPct", () => mod.fetchStSuiAPY(days), noise),
    await attempt("aprPct", () => mod.fetchStSuiAPR(days), noise),
    await attempt("totalStakedSui", () => mod.fetchTotalSuiStaked(conf.LST_INFO, true), noise),
    await attempt("fees", () => mod.getFees(conf.LST_INFO, true), noise),
  ];
  const [rate, apy, apr, staked, fees] = outcomes;
  /** @type {StSuiInfo} */
  const info = {
    exchangeRate: readString(rate.value),
    apyPct: readString(apy.value),
    aprPct: readString(apr.value),
    windowDays: days,
    totalStakedSui: readString(staked.value),
    fees: readFees(fees.value),
    unavailable: [],
  };
  /** @type {string[]} */
  const causes = [];
  /** @type {Record<string, string>} */
  const reasons = {};
  for (const o of outcomes) {
    const field = /** @type {keyof StSuiInfo} */ (o.name);
    if (info[field] !== null) continue;
    info.unavailable.push(o.name);
    reasons[o.name] = reasonOf(o);
    causes.push(
      o.error !== undefined
        ? `${o.name}: threw ${o.error}`
        : `${o.name}: returned ${JSON.stringify(o.value === undefined ? "undefined" : o.value)}`,
    );
  }
  causes.push(...noise);
  return { info, causes, reasons };
}

/**
 * Why a field is unavailable, worded by cause: `threw`, `returned "Infinity"`,
 * `returned "0"`, `returned undefined` … (Q-IMPL-ASK-176).
 * @param {{ value: unknown, error?: string }} o
 */
function reasonOf(o) {
  if (o.error !== undefined) return "threw";
  if (o.value === undefined || o.value === null) return "returned undefined";
  return `returned ${JSON.stringify(String(o.value))}`;
}

/**
 * `stsui-sdk <reason> for <field>[; <reason> for <field>]` — one clause per
 * distinct reason, fields grouped under it.
 * @param {string[]} unavailable
 * @param {Record<string, string>} reasons
 */
export function unavailableText(unavailable, reasons) {
  /** @type {Map<string, string[]>} */
  const byReason = new Map();
  for (const f of unavailable) {
    const r = reasons[f] ?? 'returned "0"';
    byReason.set(r, [...(byReason.get(r) ?? []), f]);
  }
  return [...byReason].map(([r, fields]) => `${r} for ${fields.join(", ")}`).join("; ");
}

/**
 * The fresh rate and fees a write pre-flight needs (§D4/§D5), or the names
 * of what came back unavailable.
 * @param {StsuiHandle} stsui
 * @returns {Promise<{ exchangeRate: string | null, fees: StSuiFees | null, unavailable: string[], causes: string[], reasons: Record<string, string> }>}
 */
export async function fetchRateAndFees(stsui) {
  const [mod, conf] = await Promise.all([stsui.get(), stsui.conf()]);
  /** @type {string[]} */
  const noise = [];
  const rate = await attempt(
    "exchangeRate",
    () => mod.stSuiExchangeRate(conf.LST_INFO, true),
    noise,
  );
  const fees = await attempt("fees", () => mod.getFees(conf.LST_INFO, true), noise);
  const out = { exchangeRate: readString(rate.value), fees: readFees(fees.value) };
  /** @type {string[]} */
  const unavailable = [];
  /** @type {string[]} */
  const causes = [];
  /** @type {Record<string, string>} */
  const reasons = {};
  for (const [o, v] of /** @type {const} */ ([
    [rate, out.exchangeRate],
    [fees, out.fees],
  ])) {
    if (v !== null) continue;
    unavailable.push(o.name);
    reasons[o.name] = reasonOf(o);
    causes.push(
      o.error !== undefined
        ? `${o.name}: threw ${o.error}`
        : `${o.name}: returned ${JSON.stringify(o.value === undefined ? "undefined" : o.value)}`,
    );
  }
  causes.push(...noise);
  return { ...out, unavailable, causes, reasons };
}

/**
 * R1 — `getBalances(address, ["STSUI", "SUI"])` rows to base strings; a
 * missing row is `"0"` (the SDK omits zero balances — empty, not unknown)
 * **once the gRPC total confirms it** (Q-IMPL-ASK-105): at 2.0.3 the
 * SDK's balance query selects a field the current Sui GraphQL schema no
 * longer has (`Balance.coinObjectCount`), the validation error is swallowed
 * and every owner gets `[]`, so a missing row is ambiguous between "zero"
 * and "query failed". For each missing row `options.grpcBalance(coinType)`
 * (gRPC `core.getBalance`: address balance + coin objects, the §D7 total)
 * decides: a non-zero total is used and reported with
 * `W_SDK_BALANCE_ROW_MISSING`; zero confirms the empty row. A present SDK
 * row is used as-is. A throw from either source propagates (unknown).
 * `options.only` limits the cross-check to the named coins (W9 needs stSUI
 * only); a skipped coin is reported as `"0"`.
 * @param {StsuiHandle} stsui
 * @param {string} address
 * @param {{ grpcBalance?: (coinType: string) => Promise<string>, warnings?: string[], only?: ("STSUI" | "SUI")[] }} [options]
 * @returns {Promise<{ stsuiBase: string, suiBase: string }>}
 */
export async function fetchBalances(stsui, address, options = {}) {
  const [mod, conf] = await Promise.all([stsui.get(), stsui.conf()]);
  /** @type {{ tokenName?: string, balance?: unknown }[] | undefined} */
  const rows = await mod.getBalances(address, ["STSUI", "SUI"]);
  if (!Array.isArray(rows)) {
    throw new Error(
      `getBalances returned ${JSON.stringify(rows === undefined ? "undefined" : rows)}`,
    );
  }
  const pick = async (
    /** @type {"STSUI" | "SUI"} */ name,
    /** @type {string} */ coinType,
    /** @type {string} */ symbol,
  ) => {
    const row = rows.find((r) => r?.tokenName === name);
    if (row !== undefined) return String(row.balance ?? "0");
    if (!options.grpcBalance || (options.only && !options.only.includes(name))) return "0";
    const total = await options.grpcBalance(coinType);
    if (BigInt(total) > 0n) {
      options.warnings?.push(
        `W_SDK_BALANCE_ROW_MISSING: stsui-sdk getBalances returned no ${symbol} row but gRPC getBalance reports ${total} base units; the gRPC total is used (the SDK's balance query does not match the current Sui GraphQL schema)`,
      );
    }
    return total;
  };
  return {
    stsuiBase: await pick("STSUI", conf.STSUI_COIN_TYPE, STSUI_SYMBOL),
    suiBase: await pick("SUI", "0x2::sui::SUI", "SUI"),
  };
}

/**
 * `core.getBalance` total (address balance + coin objects) as a base string,
 * for the cross-check above. The lazy client handle may still be a promise.
 * @param {{ get: () => any }} client
 * @param {string} owner
 * @param {string} coinType
 */
export async function grpcTotalBalance(client, owner, coinType) {
  const c = await client.get();
  const result = await c.core.getBalance({ owner, coinType });
  return String(result?.balance?.balance ?? result?.balance ?? "0");
}

/**
 * `StSuiBalances` from the base strings and the rate (`null` rate ⇒
 * `valueInSui: null`, never 0).
 * @param {{ stsuiBase: string, suiBase: string }} bases
 * @param {string | null} exchangeRate
 * @returns {StSuiBalances}
 */
export function toStSuiBalances(bases, exchangeRate) {
  return {
    stsui: {
      amountHuman: toHuman(bases.stsuiBase, STSUI_DECIMALS),
      amountBase: bases.stsuiBase,
      valueInSui:
        exchangeRate === null
          ? null
          : new D(bases.stsuiBase)
              .div(new D(10).pow(STSUI_DECIMALS))
              .mul(new D(exchangeRate))
              .toFixed(),
    },
    sui: { amountHuman: toHuman(bases.suiBase, 9), amountBase: bases.suiBase },
  };
}
