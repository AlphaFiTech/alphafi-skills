// @ts-check
// Output envelope, exit-code contract, progress lines, unknown-vs-empty
// read helpers, the script entry point and the secret-redaction hook
// (SPEC-ASK-002 §D6, §D7, §D8, §D10; SPEC-ASK-003 §D2.3; REQ-ASK-025, 049,
// 051, 079).
//
// Every script emits exactly one `Envelope` on stdout — pretty JSON with
// `--json`, otherwise the human rendering of the same fields in the same
// order. Progress lines go to stderr. The redaction hook runs over the
// serialized envelope, every file write and every thrown error, on the
// success and failure paths alike.
import "./root.mjs";
import { toBase64, toHex } from "@mysten/sui/utils";

import { renderSummary } from "./summary.mjs";
import { formatAmount } from "./units.mjs";

// ---------------------------------------------------------------------------
// §D7 exit codes and ScriptError
// ---------------------------------------------------------------------------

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
   * @param {string} message human message (the redaction hook still runs
   *   over it before printing)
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
    /** @type {EnvelopeError} */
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

// ---------------------------------------------------------------------------
// SPEC-ASK-003 §D2.3 redaction hook
// ---------------------------------------------------------------------------

// The only source occurrence of the bech32 prefix outside the gitleaks rule
// (SPEC-ASK-003 V1): any Sui private key in any text is replaced.
const BECH32_KEY_RE = /suiprivkey1[a-z0-9]{50,}/g;
/** Registered secret encodings (base64 / hex of decoded secret bytes, bech32 string). */
const registeredSecrets = new Set();

/**
 * Register a secret so its encodings are redacted everywhere. Called by
 * `keys.mjs` at decode time; accepts the raw secret bytes (base64 and hex
 * are registered) or an already-encoded string.
 * @param {Uint8Array | string} secret
 */
export function registerSecret(secret) {
  if (typeof secret === "string") {
    if (secret.length >= 16) registeredSecrets.add(secret);
    return;
  }
  registeredSecrets.add(toBase64(secret));
  registeredSecrets.add(toHex(secret));
  registeredSecrets.add("0x" + toHex(secret));
}

/**
 * Replace every key-like token with `[REDACTED]`.
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  let out = text.replace(BECH32_KEY_RE, "[REDACTED]");
  // Longest encodings first, so `0x<hex>` is replaced whole rather than as `0x[REDACTED]`.
  const secrets = [...registeredSecrets].sort((a, b) => b.length - a.length);
  for (const s of secrets) out = out.split(s).join("[REDACTED]");
  return out;
}

/**
 * Redact an error's message (and cause) in place before it propagates.
 * @template T
 * @param {T} err
 * @returns {T}
 */
export function redactError(err) {
  if (err instanceof Error) {
    try {
      err.message = redact(err.message);
      if (typeof err.stack === "string") err.stack = redact(err.stack);
      if (err.cause instanceof Error) redactError(err.cause);
    } catch {
      /* frozen error objects: nothing to do */
    }
  }
  return err;
}

// ---------------------------------------------------------------------------
// §D6 envelope
// ---------------------------------------------------------------------------

/**
 * @typedef {{ code: string, message: string, cause?: string }} EnvelopeError
 * @typedef {{
 *   schemaVersion: 1, skill: string, script: string, journey: string,
 *   network: string, mode: "read" | "dry-run" | "emit-tx" | "execute",
 *   ok: boolean, exitCode: number, sender?: string,
 *   params?: Record<string, string>,
 *   sections?: Record<string, any>,
 *   summary?: any,
 *   execution?: any,
 *   emit?: { path: string, gasBudget: string },
 *   warnings: string[], errors: EnvelopeError[],
 * }} Envelope
 */

/** Field order of the envelope (SPEC-ASK-002 §D6) — JSON and human alike. */
const ENVELOPE_ORDER = [
  "schemaVersion",
  "skill",
  "script",
  "journey",
  "network",
  "mode",
  "ok",
  "exitCode",
  "sender",
  "params",
  "sections",
  "summary",
  "execution",
  "emit",
  "warnings",
  "errors",
];

/**
 * @param {{ skill: string, script: string, journey: string, network: string, mode: Envelope["mode"], sender?: string }} head
 * @returns {Envelope}
 */
export function createEnvelope(head) {
  /** @type {Envelope} */
  const envelope = {
    schemaVersion: 1,
    skill: head.skill,
    script: head.script,
    journey: head.journey,
    network: head.network,
    mode: head.mode,
    ok: true,
    exitCode: EXIT.OK,
    warnings: [],
    errors: [],
  };
  if (head.sender !== undefined) envelope.sender = head.sender;
  return envelope;
}

/**
 * Record an error on the envelope: `ok` false, `exitCode` from the error
 * (the first recorded error's exit code wins; later ones only add rows).
 * Non-ScriptError throwables are reported as `E_UPSTREAM` with the cause.
 * @param {Envelope} envelope
 * @param {unknown} err
 */
export function applyError(envelope, err) {
  const scriptError =
    err instanceof ScriptError
      ? err
      : new ScriptError("E_UPSTREAM", `E_UPSTREAM: unexpected failure — ${causeText(err)}`, {
          cause: err,
        });
  envelope.errors.push(scriptError.toEnvelopeError());
  if (envelope.ok) {
    envelope.ok = false;
    envelope.exitCode = scriptError.exitCode;
  }
  return scriptError;
}

/**
 * Settle `ok`/`exitCode` from the recorded errors (idempotent).
 * @param {Envelope} envelope
 */
export function finalizeEnvelope(envelope) {
  if (envelope.errors.length === 0) {
    envelope.ok = true;
    envelope.exitCode = EXIT.OK;
  } else if (envelope.ok) {
    envelope.ok = false;
    envelope.exitCode = exitCodeFor(envelope.errors[0].code);
  }
  return envelope;
}

/**
 * Re-key the envelope in the §D6 order (own keys first in table order,
 * then any extras in insertion order).
 * @param {Envelope} envelope
 * @returns {Record<string, unknown>}
 */
function ordered(envelope) {
  /** @type {Record<string, unknown>} */
  const out = {};
  const src = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (envelope));
  for (const k of ENVELOPE_ORDER) if (src[k] !== undefined) out[k] = src[k];
  for (const k of Object.keys(src)) if (!(k in out) && src[k] !== undefined) out[k] = src[k];
  return out;
}

/** JSON replacer: bigint → string, so SDK values never break serialization. */
const replacer = (/** @type {string} */ _k, /** @type {unknown} */ v) =>
  typeof v === "bigint" ? v.toString() : v;

/**
 * Pretty JSON of the envelope, redacted.
 * @param {Envelope} envelope
 */
export function serializeEnvelope(envelope) {
  return redact(JSON.stringify(ordered(envelope), replacer, 2)) + "\n";
}

/**
 * Human rendering: the same fields in the same order. Amount-bearing rows
 * (`amountBase` + `symbol`, optionally `decimals`) render as
 * `<human> <SYMBOL> (<base> base units)`; a write `summary` renders through
 * `summary.mjs` (items 1–8). `color` enables the ANSI red marker (TTY only).
 * @param {Envelope} envelope
 * @param {{ color?: boolean }} [options]
 */
export function renderHuman(envelope, options = {}) {
  /** @type {string[]} */
  const lines = [];
  for (const [k, v] of Object.entries(ordered(envelope))) {
    if (k === "summary" && isDryRunSummary(v)) {
      // SPEC-ASK-003 §D5: the write summary renders in the RQ4 item order.
      lines.push("summary:");
      for (const l of renderSummary(/** @type {any} */ (v), { color: options.color }))
        lines.push(`  ${l}`);
      continue;
    }
    renderValue(lines, k, v, 0);
  }
  return redact(lines.join("\n") + "\n");
}

/** @param {unknown} v */
function isDryRunSummary(v) {
  return (
    isPlainObject(v) &&
    isPlainObject(/** @type {any} */ (v).action) &&
    isPlainObject(/** @type {any} */ (v).nextStep)
  );
}

/**
 * @param {string[]} lines
 * @param {string} key
 * @param {unknown} value
 * @param {number} depth
 */
function renderValue(lines, key, value, depth) {
  const pad = "  ".repeat(depth);
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(`${pad}${key}: (none)`);
      return;
    }
    lines.push(`${pad}${key}:`);
    value.forEach((item, i) => {
      if (isPlainObject(item)) {
        const amount = amountLine(item);
        lines.push(`${pad}  - ${amount ?? `[${i}]`}`);
        for (const [ik, iv] of Object.entries(item)) {
          if (
            amount &&
            (ik === "amountBase" || ik === "amountHuman" || ik === "symbol" || ik === "decimals")
          )
            continue;
          renderValue(lines, ik, iv, depth + 2);
        }
      } else lines.push(`${pad}  - ${scalar(item)}`);
    });
    return;
  }
  if (isPlainObject(value)) {
    const obj = /** @type {Record<string, unknown>} */ (value);
    const amount = amountLine(obj);
    const status = typeof obj.status === "string" ? obj.status : undefined;
    const head = amount ?? status ?? "";
    lines.push(head ? `${pad}${key}: ${head}` : `${pad}${key}:`);
    for (const [ik, iv] of Object.entries(obj)) {
      if (ik === "status" && status !== undefined) continue;
      if (
        amount &&
        (ik === "amountBase" || ik === "amountHuman" || ik === "symbol" || ik === "decimals")
      )
        continue;
      if (status === "empty" && ik === "items" && Array.isArray(iv) && iv.length === 0) continue;
      renderValue(lines, ik, iv, depth + 1);
    }
    return;
  }
  lines.push(`${pad}${key}: ${scalar(value)}`);
}

/** @param {unknown} v */
function isPlainObject(v) {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Map) &&
    !(v instanceof Set)
  );
}

/** @param {unknown} v */
function scalar(v) {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/**
 * `<human> <SYMBOL> (<base> base units)` for amount-bearing objects.
 * @param {Record<string, unknown>} obj
 * @returns {string | undefined}
 */
function amountLine(obj) {
  const coin = /** @type {{ symbol?: unknown } | undefined} */ (
    isPlainObject(obj.coin) ? obj.coin : undefined
  );
  const symbol =
    typeof obj.symbol === "string"
      ? obj.symbol
      : coin && typeof coin.symbol === "string"
        ? coin.symbol
        : undefined;
  if (symbol === undefined) return undefined;
  const base = obj.amountBase;
  if (typeof base !== "string" && typeof base !== "bigint") return undefined;
  if (typeof obj.decimals === "number") return formatAmount(base, symbol, obj.decimals);
  if (typeof obj.amountHuman === "string")
    return `${obj.amountHuman} ${symbol} (${String(base)} base units)`;
  return undefined;
}

// ---------------------------------------------------------------------------
// §D10 progress and the script context
// ---------------------------------------------------------------------------

/**
 * @typedef {{ write: (chunk: string) => unknown }} Sink
 * @typedef {{
 *   stdout: Sink, stderr: Sink, quiet: boolean,
 *   stdin?: NodeJS.ReadableStream & { isTTY?: boolean },
 *   stdoutIsTTY?: boolean,
 *   cwd: string, now: () => Date,
 *   argv?: string[],               // the parsed argv (re-invocation commands in summaries)
 *   envVars?: Record<string, string | undefined>, // the environment (keys.mjs reads SUI_PRIVATE_KEY from here only)
 * }} ScriptContext
 */

/**
 * Print a stderr progress line (`… <text>`) unless `--quiet`. Never stdout.
 * @param {ScriptContext} ctx
 * @param {string} text
 */
export function progress(ctx, text) {
  if (ctx.quiet) return;
  ctx.stderr.write(redact(`… ${text}\n`));
}

/**
 * Write the envelope to stdout (JSON or human) and return its exit code.
 * @param {Envelope} envelope
 * @param {ScriptContext} ctx
 * @param {{ json: boolean }} flags
 */
export function writeEnvelope(envelope, ctx, flags) {
  finalizeEnvelope(envelope);
  ctx.stdout.write(
    flags.json ? serializeEnvelope(envelope) : renderHuman(envelope, { color: ctx.stdoutIsTTY }),
  );
  return envelope.exitCode;
}

// ---------------------------------------------------------------------------
// §D7/§D8 unknown vs empty
// ---------------------------------------------------------------------------

/**
 * @param {string} host dependency the read went to (api.alphalend.xyz, api.alphafi.xyz, graphql.mainnet.sui.io, …)
 * @param {string} cause
 */
export function unknownSection(host, cause) {
  return { status: "unknown", cause: `${host}: ${cause}` };
}

export function emptySection() {
  return { status: "empty", items: /** @type {unknown[]} */ ([]) };
}

/**
 * Run `fn` with the SDKs' `console.error` noise captured (SPEC-ASK-002 §D7).
 * @template T
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<{ result: T, captured: string[] }>}
 */
export async function captureConsoleError(fn) {
  /** @type {string[]} */
  const captured = [];
  const original = console.error;
  console.error = (/** @type {unknown[]} */ ...args) => {
    captured.push(args.map((a) => (typeof a === "string" ? a : causeText(a))).join(" "));
  };
  try {
    const result = await fn();
    return { result, captured };
  } finally {
    console.error = original;
  }
}

/**
 * Classify a read result (REQ-ASK-025): `undefined`/`null`, the stsui
 * `"0"`/`"Infinity"` sentinels ⇒ unknown; empty array/Map/Set/object ⇒
 * empty; anything else ⇒ ok.
 * @param {unknown} value
 * @returns {"unknown" | "empty" | "ok"}
 */
export function classifyRead(value) {
  if (value === undefined || value === null) return "unknown";
  if (value === "0" || value === "Infinity" || value === "NaN") return "unknown";
  if (typeof value === "number" && !Number.isFinite(value)) return "unknown";
  if (Array.isArray(value)) return value.length === 0 ? "empty" : "ok";
  if (value instanceof Map || value instanceof Set) return value.size === 0 ? "empty" : "ok";
  if (isPlainObject(value))
    return Object.keys(/** @type {object} */ (value)).length === 0 ? "empty" : "ok";
  return "ok";
}

/**
 * @typedef {{ name: string, host: string, read: () => Promise<unknown> | unknown }} SectionRead
 */

/**
 * Populate `envelope.sections` from named reads, in order. Every section is
 * attempted even after an unknown one; the first unknown records one
 * `E_UPSTREAM` error (exit 4) naming the host with the underlying cause
 * (thrown message plus any captured `console.error` noise).
 * @param {Envelope} envelope
 * @param {SectionRead[]} reads
 */
export async function readSections(envelope, reads) {
  envelope.sections ??= {};
  for (const { name, host, read } of reads) {
    /** @type {string[]} */
    const noise = [];
    /** @type {unknown} */
    let value;
    /** @type {string | undefined} */
    let failure;
    // Capture the SDK's console.error noise on both the resolve and the
    // throw path so a thrown read still quotes it as `cause`.
    const original = console.error;
    console.error = (/** @type {unknown[]} */ ...args) => {
      noise.push(args.map((a) => (typeof a === "string" ? a : causeText(a))).join(" "));
    };
    try {
      value = await read();
    } catch (err) {
      failure = causeText(err);
    } finally {
      console.error = original;
    }
    const kind = failure === undefined ? classifyRead(value) : "unknown";
    if (kind === "unknown") {
      const detail =
        failure ?? `returned ${JSON.stringify(value === undefined ? "undefined" : value)}`;
      const cause = [detail, ...noise].join(" | ");
      envelope.sections[name] = unknownSection(host, cause);
      applyError(
        envelope,
        new ScriptError("E_UPSTREAM", `E_UPSTREAM: ${host} gave no usable answer for ${name}`, {
          cause,
        }),
      );
    } else if (kind === "empty") {
      envelope.sections[name] = emptySection();
    } else if (Array.isArray(value)) {
      envelope.sections[name] = { status: "ok", items: value };
    } else if (value instanceof Map) {
      envelope.sections[name] = { status: "ok", items: [...value.entries()] };
    } else if (isPlainObject(value)) {
      envelope.sections[name] = { status: "ok", .../** @type {object} */ (value) };
    } else {
      envelope.sections[name] = { status: "ok", value };
    }
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// Script entry point
// ---------------------------------------------------------------------------

/**
 * @typedef {import("./cli.mjs").CliSpec} CliSpec
 * @typedef {import("./cli.mjs").ParsedFlags} ParsedFlags
 * @typedef {import("./env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {import("./client.mjs").ClientHandle} ClientHandle
 * @typedef {{
 *   argv?: string[],
 *   envVars?: Record<string, string | undefined>,
 *   stdout?: Sink, stderr?: Sink,
 *   stdin?: NodeJS.ReadableStream & { isTTY?: boolean },
 *   stdoutIsTTY?: boolean,
 *   clientFactory?: (opts: { network: string, baseUrl: string }) => any,
 *   cwd?: string, now?: () => Date,
 * }} RunOptions
 * @typedef {{ flags: ParsedFlags, env: RuntimeEnv, client: ClientHandle, envelope: Envelope, ctx: ScriptContext }} ScriptRuntime
 */

/**
 * The one entry point every script `main` runs through: parse flags
 * (`--help` prints and returns 0 before anything else), resolve the
 * environment, prepare the lazy client, run `main`, and write exactly one
 * envelope. Returns the exit code; the caller sets `process.exitCode`.
 * @param {CliSpec} spec
 * @param {(rt: ScriptRuntime) => Promise<void>} main
 * @param {RunOptions} [options]
 * @returns {Promise<number>}
 */
export async function runScript(spec, main, options = {}) {
  const { parseArgs } = await import("./cli.mjs");
  const { resolveEnv } = await import("./env.mjs");
  const { createClient } = await import("./client.mjs");
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  /** @type {ScriptContext} */
  const ctx = {
    stdout,
    stderr,
    quiet: false,
    stdin: options.stdin ?? process.stdin,
    stdoutIsTTY: options.stdoutIsTTY ?? Boolean(process.stdout.isTTY),
    cwd: options.cwd ?? process.cwd(),
    now: options.now ?? (() => new Date()),
    argv: options.argv ?? process.argv.slice(2),
    envVars: options.envVars ?? process.env,
  };
  const envelope = createEnvelope({
    skill: spec.skill,
    script: spec.script,
    journey: spec.journey ?? "",
    network: "",
    mode: spec.kind === "write" ? "dry-run" : "read",
  });
  const argv = options.argv ?? process.argv.slice(2);
  // Honour --json even when parsing itself fails, so usage errors are machine-readable too.
  let json = argv.includes("--json");
  try {
    const parsed = parseArgs(argv, spec);
    if (parsed.help) {
      stdout.write(parsed.text);
      return EXIT.OK;
    }
    const flags = parsed.flags;
    json = flags.json;
    ctx.quiet = flags.quiet;
    envelope.mode = flags.mode;
    const env = resolveEnv(options.envVars ?? process.env, { address: flags.address });
    envelope.network = env.network;
    if (env.address !== undefined) envelope.sender = env.address;
    const client = createClient(
      env,
      options.clientFactory ? { factory: options.clientFactory } : {},
    );
    await main({ flags, env, client, envelope, ctx });
  } catch (err) {
    applyError(envelope, redactError(err));
  }
  return writeEnvelope(envelope, ctx, { json });
}
