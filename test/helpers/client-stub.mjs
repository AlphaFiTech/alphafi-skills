// @ts-check
// gRPC client stub (SPEC-ASK-007 §D1 stubbing contract). Records every call
// the shared runtime makes on the `@mysten/sui/grpc` client surface it uses
// (SPEC-ASK-002 §D3/§D5) and returns injectable results, so unit tests never
// touch the network.

/**
 * @typedef {{ method: string, args: unknown[] }} RecordedCall
 * @typedef {unknown | Error | ((...args: any[]) => unknown)} StubResult
 * @typedef {{
 *   simulateTransaction?: StubResult,
 *   getReferenceGasPrice?: StubResult,
 *   getBalance?: StubResult,
 *   executeTransaction?: StubResult,
 *   signAndExecuteTransaction?: StubResult,
 * }} ClientStubResults
 */

/**
 * Resolve an injected result: functions are called with the args, Error
 * instances reject, anything else resolves as-is.
 * @param {StubResult} result
 * @param {unknown[]} args
 * @returns {Promise<any>}
 */
export async function resolveStub(result, args) {
  if (result instanceof Error) throw result;
  if (typeof result === "function") return await result(...args);
  return result;
}

/**
 * Build a recording method bound to a call log.
 * @param {RecordedCall[]} calls
 * @param {string} method dotted name recorded in the log
 * @param {StubResult} result
 */
export function recorded(calls, method, result) {
  return async (/** @type {unknown[]} */ ...args) => {
    calls.push({ method, args });
    return resolveStub(result, args);
  };
}

/**
 * @param {ClientStubResults} [results]
 * @returns {{ client: any, calls: RecordedCall[] }}
 */
export function makeClientStub(results = {}) {
  /** @type {RecordedCall[]} */
  const calls = [];
  const client = {
    core: {
      simulateTransaction: recorded(calls, "core.simulateTransaction", results.simulateTransaction),
      getReferenceGasPrice: recorded(
        calls,
        "core.getReferenceGasPrice",
        results.getReferenceGasPrice,
      ),
      getBalance: recorded(calls, "core.getBalance", results.getBalance),
      executeTransaction: recorded(calls, "core.executeTransaction", results.executeTransaction),
    },
    signAndExecuteTransaction: recorded(
      calls,
      "signAndExecuteTransaction",
      results.signAndExecuteTransaction,
    ),
  };
  return { client, calls };
}
