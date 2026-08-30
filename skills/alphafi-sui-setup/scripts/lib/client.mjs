// @ts-check
// gRPC client construction and the lazy endpoint probe (SPEC-ASK-002 §D4;
// REQ-ASK-038, 042, 043). One `SuiGrpcClient({ network, baseUrl })` per
// process, constructed on first use; the probe is
// `core.getReferenceGasPrice()`, run once and cached. Transport failures map
// to exit 3: an HTTP/JSON answer is `E_RPC_NOT_GRPC`, a network failure is
// `E_RPC_UNREACHABLE`. The factory is injectable so unit tests never touch
// the network. Only the gRPC client module is ever imported here.
import { importSdk } from "./root.mjs";

import { ScriptError } from "./output.mjs";

/**
 * @typedef {import("./env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {{
 *   get: () => any,                              // the (lazily constructed) client; a promise until the first probe settled — `await` it before the probe
 *   referenceGasPrice: () => Promise<string>,    // the probe, cached after first success
 *   env: RuntimeEnv,
 * }} ClientHandle
 */

/** gRPC status names that mean "the endpoint is not speaking gRPC to us". */
const NOT_GRPC_CODES = new Set([
  "UNIMPLEMENTED",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "UNAUTHENTICATED",
  "INVALID_ARGUMENT",
  "FAILED_PRECONDITION",
  "INTERNAL",
  "UNKNOWN",
]);
/** gRPC status names / Node error codes that mean "could not reach it". */
const UNREACHABLE_CODES = new Set([
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
]);
const UNREACHABLE_MESSAGE =
  /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|getaddrinfo|timeout|timed out|socket hang up|network/i;

/**
 * Build the `default` factory lazily so `@mysten/sui/grpc` is only imported
 * when a real client is needed (never for `--help`, never in unit tests).
 * @param {{ network: string, baseUrl: string }} opts
 */
async function defaultFactory(opts) {
  const { SuiGrpcClient } = await importSdk("@mysten/sui/grpc");
  return new SuiGrpcClient(opts);
}

/**
 * Classify a probe failure (SPEC-ASK-002 §D4 failure mapping).
 * @param {unknown} err
 * @param {string} url the configured SUI_RPC_URL (named in the message)
 * @returns {ScriptError}
 */
export function mapProbeError(err, url) {
  const e =
    /** @type {{ code?: unknown, status?: unknown, statusCode?: unknown, name?: string, message?: string, cause?: any }} */ (
      err ?? {}
    );
  const message = typeof e.message === "string" ? e.message : String(err);
  const codes = [e.code, e.cause?.code].filter((c) => typeof c === "string").map(String);
  const httpStatus = [e.status, e.statusCode, e.cause?.status].find((s) => typeof s === "number");

  const unreachable =
    codes.some((c) => UNREACHABLE_CODES.has(c)) ||
    e.name === "AbortError" ||
    e.name === "TimeoutError" ||
    (codes.length === 0 && httpStatus === undefined && UNREACHABLE_MESSAGE.test(message));
  if (unreachable) {
    return new ScriptError(
      "E_RPC_UNREACHABLE",
      `E_RPC_UNREACHABLE: ${url} could not be reached (${message})`,
      {
        cause: err,
      },
    );
  }
  const notGrpc =
    (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 500) ||
    codes.some((c) => NOT_GRPC_CODES.has(c)) ||
    /json|content.type|html|unexpected token/i.test(message);
  if (notGrpc) return notGrpcError(url, message, err);
  // Unclassified: report as unreachable with the cause so the operator sees it.
  return new ScriptError(
    "E_RPC_UNREACHABLE",
    `E_RPC_UNREACHABLE: ${url} probe failed (${message})`,
    { cause: err },
  );
}

/**
 * @param {string} url
 * @param {string} detail
 * @param {unknown} [cause]
 */
function notGrpcError(url, detail, cause) {
  return new ScriptError(
    "E_RPC_NOT_GRPC",
    `E_RPC_NOT_GRPC: ${url} answered as JSON-RPC or HTTP; SUI_RPC_URL must be a gRPC endpoint (public fullnode JSON-RPC is deprecated) — ${detail}`,
    { cause },
  );
}

/**
 * Create the per-process client handle. The client is constructed on the
 * first `get()`/probe, once; the probe result is cached.
 * @param {RuntimeEnv} env
 * @param {{ factory?: (opts: { network: string, baseUrl: string }) => any }} [options]
 * @returns {ClientHandle}
 */
export function createClient(env, options = {}) {
  const factory = options.factory ?? defaultFactory;
  /** @type {any} */
  let client;
  /** @type {Promise<string> | undefined} */
  let probe;
  const get = () => {
    if (client === undefined) {
      client = factory({ network: env.network, baseUrl: env.rpcUrl });
      // The default factory is async (lazy `@mysten/sui/grpc` import): once
      // it settles, `get()` returns the instance itself, so callers that run
      // after the probe (stages 3–6 of runWrite) get a client, not a promise.
      // Callers that may run before the probe must `await get()`.
      if (client && typeof client.then === "function") {
        client.then(
          (/** @type {any} */ c) => {
            client = c;
          },
          () => {
            client = undefined;
          },
        );
      }
    }
    return client;
  };
  const referenceGasPrice = () => {
    if (probe === undefined) {
      probe = (async () => {
        let result;
        try {
          const c = await get();
          result = await c.core.getReferenceGasPrice();
        } catch (err) {
          throw mapProbeError(err, env.rpcUrl);
        }
        const price = String(result?.referenceGasPrice ?? "");
        if (!/^\d+$/.test(price) || price === "") {
          throw notGrpcError(env.rpcUrl, "getReferenceGasPrice returned no reference gas price");
        }
        return price;
      })();
      // A failed probe is not cached: the next call retries and re-maps.
      probe.catch(() => {
        probe = undefined;
      });
    }
    return probe;
  };
  return { get, referenceGasPrice, env };
}
