// @ts-check
// SDK stub factories for the three `@alphafi/*` packages. Each returns a
// call-recording object whose methods resolve injected fixtures; methods
// that were not injected are still recorded and resolve `undefined` so a
// script under test never crashes on an unexpected read. Domain unit tests
// (Chunks 4–6) pass these through the script's injectable context.
import { resolveStub } from "./client-stub.mjs";

/**
 * @typedef {import("./client-stub.mjs").RecordedCall} RecordedCall
 * @typedef {import("./client-stub.mjs").StubResult} StubResult
 * @typedef {{ sdk: any, calls: RecordedCall[], kind: string }} SdkStub
 */

/**
 * Generic recorder: a Proxy that turns every property access into a
 * recording async method (unless the property was injected as a non-function
 * value that is not meant to be called — those are exposed as-is).
 * @param {string} kind label recorded on the stub (e.g. "alphalend")
 * @param {Record<string, StubResult>} results
 * @returns {SdkStub}
 */
export function makeSdkStub(kind, results = {}) {
  /** @type {RecordedCall[]} */
  const calls = [];
  const sdk = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        // `then` must stay undefined so the stub is not mistaken for a thenable.
        if (prop === "then") return undefined;
        return async (/** @type {unknown[]} */ ...args) => {
          calls.push({ method: prop, args });
          return resolveStub(results[prop], args);
        };
      },
      has(_target, prop) {
        return typeof prop === "string" && prop in results;
      },
    },
  );
  return { sdk, calls, kind };
}

/** @param {Record<string, StubResult>} [results] */
export const makeAlphalendStub = (results) => makeSdkStub("alphalend", results);
/** @param {Record<string, StubResult>} [results] */
export const makeAlphafiSdkStub = (results) => makeSdkStub("alphafi-sdk", results);
/** @param {Record<string, StubResult>} [results] */
export const makeStsuiStub = (results) => makeSdkStub("stsui", results);
