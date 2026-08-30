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
import { ScriptError } from "../../../alphafi-sui-setup/scripts/lib/output.mjs";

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
 * @param {RuntimeEnv} env
 * @returns {AlphalendHandle}
 */
export function createAlphalendHandle(env) {
  /** @type {Promise<{ client: any, sdk: any }> | undefined} */
  let loaded;
  const load = () => {
    loaded ??= (async () => {
      const sdk = await importSdk("@alphafi/alphalend-sdk");
      const opts = sdkOptions(env);
      const client = new sdk.AlphalendClient(opts.network, opts.graphqlUrl, {
        grpcUrl: opts.grpcUrl,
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
      const caps = await sdk.getUserPositionCapIds(client.blockchain, address);
      if (caps === undefined) {
        throw new ScriptError(
          "E_UPSTREAM",
          `E_UPSTREAM: ${SUI_GRAPHQL_HOST} gave no usable answer for the PositionCap list of ${address}`,
        );
      }
      return caps.filter((/** @type {unknown} */ c) => typeof c === "string");
    },
    MAX_U64: 18446744073709551615n,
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
