// @ts-check
// Output envelope, exit-code contract and secret redaction (SPEC-ASK-002
// §D6, §D7, §D10; SPEC-ASK-003 §D2.3; REQ-ASK-025, 049, 051, 079).
//
// This file is created in two steps: the exit-code table and `ScriptError`
// land first (every other lib module throws through them); the envelope,
// human rendering, progress helper, unknown-vs-empty helpers and the
// redaction hook complete it.
import "./root.mjs";

/** Exit codes by class (SPEC-ASK-002 §D7, Q-SPEC-ASK-F). */
export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 2,
  ENV: 3,
  UPSTREAM: 4,
  GUARD: 5,
  SIM_FAILED: 6,
  CONFIRM_REQUIRED: 7,
  EXEC_FAILED: 8,
});

/**
 * Map an error `code` to its exit code per the §D7 table. Unknown codes
 * fall back to the guardrail class only when they carry the `E_GUARD_`
 * prefix; anything else is treated as usage (the safest non-zero class
 * for a code the table does not know).
 * @param {string} code
 * @returns {number}
 */
export function exitCodeFor(code) {
  switch (code) {
    case "E_USAGE":
    case "E_KEY_SCHEME":
    case "E_AMBIGUOUS_SYMBOL":
      return EXIT.USAGE;
    case "E_REPO_ROOT":
    case "E_DEPS_MISSING":
    case "E_RPC_NOT_GRPC":
    case "E_RPC_UNREACHABLE":
      return EXIT.ENV;
    case "E_UPSTREAM":
      return EXIT.UPSTREAM;
    case "E_SIM_FAILED":
      return EXIT.SIM_FAILED;
    case "E_CONFIRM_REQUIRED":
      return EXIT.CONFIRM_REQUIRED;
    case "E_EXEC_FAILED":
      return EXIT.EXEC_FAILED;
    default:
      return code.startsWith("E_GUARD_") ? EXIT.GUARD : EXIT.USAGE;
  }
}

/**
 * Error carrying the envelope `errors[]` entry fields and the exit code.
 * Thrown by every lib module; rendered by the envelope writer.
 */
export class ScriptError extends Error {
  /**
   * @param {string} code e.g. "E_USAGE", "E_GUARD_GAS_CAP"
   * @param {string} message human message (already free of secrets — the
   *   redaction hook still runs over it before printing)
   * @param {{ exitCode?: number, cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ScriptError";
    this.code = code;
    this.exitCode = options.exitCode ?? exitCodeFor(code);
  }

  /** Envelope `errors[]` entry (SPEC-ASK-002 §D6). */
  toEnvelopeError() {
    /** @type {{ code: string, message: string, cause?: string }} */
    const entry = { code: this.code, message: this.message };
    if (this.cause !== undefined) entry.cause = causeText(this.cause);
    return entry;
  }
}

/**
 * Stringify an error cause for the envelope.
 * @param {unknown} cause
 */
export function causeText(cause) {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  try {
    return JSON.stringify(cause);
  } catch {
    return String(cause);
  }
}

/**
 * Convenience constructor for the usage class.
 * @param {string} message
 */
export function usageError(message) {
  return new ScriptError("E_USAGE", message);
}
