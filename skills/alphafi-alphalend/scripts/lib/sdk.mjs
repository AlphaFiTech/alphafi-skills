// @ts-check
// One `AlphalendClient` per process (SPEC-ASK-004 §D1, §D6; REQ-ASK-044,
// 045, 048). Constructed lazily from `RuntimeEnv` on first use as
// `new AlphalendClient(network, graphqlUrl?, { grpcUrl, grpcToken? })` —
// the pinned 4.1.0 honours `graphqlUrl` and ignores `grpcUrl` (accepted,
// inert until 4.2.0; SPEC-ASK-004 §D6). The SDK takes no Sui client: it
// builds its own GraphQL + gRPC-web clients, and every read awaits
// `api.alphalend.xyz` (hard-coded, not overridable — G-A4). The handle is
// the injectable seam the unit tests replace with the SDK stub
// (SPEC-ASK-007 §D1 stubbing contract).
import { importSdk } from "../../../alphafi-sui-setup/scripts/lib/root.mjs";
import { sdkOptions } from "../../../alphafi-sui-setup/scripts/lib/env.mjs";
import {
  ScriptError,
  captureConsoleError,
  causeText,
} from "../../../alphafi-sui-setup/scripts/lib/output.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {{
 *   get: () => Promise<any>,                                  // the (lazily constructed) AlphalendClient
 *   positionCapIds: (address: string) => Promise<string[]>,  // getUserPositionCapIds, oldest first
 *   MAX_U64: bigint,                                          // the withdraw-all sentinel (root export)
 * }} AlphalendHandle
 */

/** Hosts the reads and builds depend on (named in every upstream error). */
export const ALPHALEND_API_HOST = "api.alphalend.xyz";
export const LAZER_HOST = "api.alphalend.xyz/lazer/update";
export const SUI_GRAPHQL_HOST = "Sui GraphQL (graphql.mainnet.sui.io)";

/**
 * Create the per-process handle. The package is imported and the client
 * constructed on the first `get()`/`positionCapIds()` call, once.
 * `options.load` replaces the package import (unit tests only).
 * @param {RuntimeEnv} env
 * @param {{ load?: () => Promise<any> }} [options]
 * @returns {AlphalendHandle}
 */
export function createAlphalendHandle(env, options = {}) {
  /** @type {Promise<{ client: any, sdk: any }> | undefined} */
  let loaded;
  /** The package module once imported (its root exports, e.g. `MAX_U64`). @type {any} */
  let sdkModule;
  const load = () => {
    loaded ??= (async () => {
      const sdk = await (options.load ? options.load() : importSdk("@alphafi/alphalend-sdk"));
      sdkModule = sdk;
      const opts = sdkOptions(env);
      const client = new sdk.AlphalendClient(opts.network, opts.graphqlUrl, {
        grpcUrl: opts.grpcUrl,
        ...(opts.grpcToken !== undefined ? { grpcToken: opts.grpcToken } : {}),
      });
      return { client, sdk };
    })();
    return loaded;
  };
  return {
    async get() {
      return (await load()).client;
    },
    async positionCapIds(address) {
      const { client, sdk } = await load();
      const { result: caps, captured } = await captureConsoleError(() =>
        sdk.getUserPositionCapIds(client.blockchain, address),
      );
      if (caps !== undefined && caps !== null) {
        return caps.filter((/** @type {unknown} */ c) => typeof c === "string");
      }
      // 4.1.0 returns `undefined` for BOTH "no caps" and "error" (its doc
      // comment promises `[]` for no caps) — Q-IMPL-ASK-063. Disambiguate
      // with the underlying owned-object list: `[]` is a genuine empty,
      // anything else means the helper failed part-way (exit 4, never empty).
      /** @type {unknown} */
      let raw;
      try {
        raw = await client.blockchain.getPositionCapsForUser(address);
      } catch (err) {
        throw new ScriptError(
          "E_UPSTREAM",
          `E_UPSTREAM: ${SUI_GRAPHQL_HOST} gave no usable answer for the PositionCap list of ${address} — ${[causeText(err), ...captured].join(" | ")}`,
          { cause: err },
        );
      }
      if (Array.isArray(raw) && raw.length === 0) return [];
      throw new ScriptError(
        "E_UPSTREAM",
        `E_UPSTREAM: ${SUI_GRAPHQL_HOST} gave no usable answer for the PositionCap list of ${address} (getUserPositionCapIds returned undefined with ${Array.isArray(raw) ? raw.length : "unknown"} cap object(s) found)${captured.length ? " — " + captured.join(" | ") : ""}`,
      );
    },
    // The withdraw-all sentinel is the SDK's own root export (`core/types.js`),
    // read after the first `get()` (Q-IMPL-ASK-174) — never re-declared here.
    get MAX_U64() {
      const v = sdkModule?.MAX_U64;
      if (typeof v !== "bigint") {
        throw new ScriptError(
          "E_UPSTREAM",
          "E_UPSTREAM: @alphafi/alphalend-sdk did not export MAX_U64 (or the SDK is not loaded yet); cannot build a withdraw-all",
        );
      }
      return v;
    },
  };
}

/**
 * The domain scripts' `run(options)` accept the setup harness options plus
 * an injectable handle; production runs construct it from the resolved env.
 * @param {{ alphalend?: AlphalendHandle } | undefined} options
 * @param {RuntimeEnv} env
 * @returns {AlphalendHandle}
 */
export function handleFrom(options, env) {
  return options?.alphalend ?? createAlphalendHandle(env);
}
