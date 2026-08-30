// @ts-check
// CLI contract: flag parsing, mutual-exclusion checks and `--help` rendering
// (SPEC-ASK-002 §D3, §D7; SPEC-ASK-003 §D2.2; REQ-ASK-036, 049, 051).
// Parsing is pure — no environment read, no client construction — so
// `--help` can never reach the network.
import "./root.mjs";

import { EXIT, usageError } from "./output.mjs";

/**
 * @typedef {"boolean" | "string" | "decimal" | "integer"} FlagType
 * @typedef {{
 *   name: string,            // e.g. "max-gas"
 *   key: string,             // camelCase key in the parsed flags, e.g. "maxGas"
 *   type: FlagType,
 *   default?: unknown,
 *   value?: string,          // placeholder in --help, e.g. "<sui>"
 *   description: string,
 * }} FlagDef
 * @typedef {{
 *   skill: string,
 *   script: string,          // e.g. "stake.mjs"
 *   journey?: string,        // e.g. "W8"
 *   kind: "read" | "write",
 *   description: string,
 *   usage?: string,          // extra usage text (positional args etc.)
 *   flags?: FlagDef[],       // journey-specific flags
 *   defaults?: { maxDeviationBps?: number },
 * }} CliSpec
 * @typedef {{
 *   help: boolean, json: boolean, quiet: boolean, address?: string,
 *   mode: "read" | "dry-run" | "emit-tx" | "execute",
 *   out?: string, yes: boolean, minHf: string, maxGas: string, gasMargin: number,
 *   maxDeviationBps?: number, amount?: string, all: boolean,
 *   [extra: string]: unknown,
 * }} ParsedFlags
 * @typedef {{ help: true, text: string, flags?: undefined } | { help: false, flags: ParsedFlags, text?: undefined }} ParseResult
 */

/** Common flags, every script (SPEC-ASK-002 §D3). @type {FlagDef[]} */
export const COMMON_FLAGS = [
  {
    name: "help",
    key: "help",
    type: "boolean",
    description: "print this help and exit 0 (no network call)",
  },
  {
    name: "json",
    key: "json",
    type: "boolean",
    description: "print the JSON envelope instead of the human summary",
  },
  {
    name: "address",
    key: "address",
    type: "string",
    value: "<0x…>",
    description: "sender / queried address (overrides SUI_ADDRESS)",
  },
  {
    name: "quiet",
    key: "quiet",
    type: "boolean",
    description: "suppress stderr progress lines (never the envelope)",
  },
];

/** Write-script flags (SPEC-ASK-002 §D3). @type {FlagDef[]} */
export const WRITE_FLAGS = [
  {
    name: "dry-run",
    key: "dryRun",
    type: "boolean",
    description: "mode (default): simulate + guardrails only",
  },
  {
    name: "emit-tx",
    key: "emitTx",
    type: "boolean",
    description: "mode: write transaction bytes for an external signer",
  },
  {
    name: "execute",
    key: "execute",
    type: "boolean",
    description: "mode: sign and execute in-process from SUI_PRIVATE_KEY",
  },
  {
    name: "out",
    key: "out",
    type: "string",
    value: "<path>",
    description: "--emit-tx output file (default ./alphafi-tx-<journey>-<UTC ts>.json)",
  },
  {
    name: "yes",
    key: "yes",
    type: "boolean",
    description: "recorded confirmation for --execute (never added by an agent)",
  },
  {
    name: "min-hf",
    key: "minHf",
    type: "decimal",
    default: "1.2",
    value: "<n>",
    description: "minimum projected health factor (AlphaLend W2/W3)",
  },
  {
    name: "max-gas",
    key: "maxGas",
    type: "decimal",
    default: "0.1",
    value: "<sui>",
    description: "gas-budget cap in SUI; a larger budget aborts, never clamps",
  },
  {
    name: "gas-margin",
    key: "gasMargin",
    type: "integer",
    default: 20,
    value: "<pct>",
    description: "--emit-tx budget margin in percent (0 disables)",
  },
  {
    name: "max-deviation-bps",
    key: "maxDeviationBps",
    type: "integer",
    value: "<n>",
    description: "expected-vs-simulated tolerance in bps (journey default)",
  },
  {
    name: "amount",
    key: "amount",
    type: "decimal",
    value: "<human>",
    description: "amount in human units (base conversion shown in the action line)",
  },
  { name: "all", key: "all", type: "boolean", description: "journey-specific maximum" },
];

/** Environment table rendered in --help (SPEC-ASK-002 §D2). */
const ENV_ROWS = [
  ["SUI_NETWORK", "mainnet (default) or testnet (best-effort)"],
  [
    "SUI_RPC_URL",
    "gRPC endpoint; default https://fullnode.mainnet.sui.io:443 on mainnet, required on testnet (JSON-RPC URLs no longer work on public fullnodes)",
  ],
  ["SUI_GRAPHQL_URL", "optional Sui GraphQL override passed to the SDKs"],
  ["ALPHAFI_API_URL", "optional AlphaFi API override (AlphaFiSDK.apiBaseUrl only)"],
  ["SUI_ADDRESS", "sender when --address is absent"],
  [
    "SUI_PRIVATE_KEY",
    "bech32-encoded Sui private key; read only by --execute, after the dry-run passed; never printed",
  ],
];

/** Exit-code table rendered in --help (SPEC-ASK-002 §D7). */
const EXIT_ROWS = [
  [EXIT.OK, "success (reads; simulation passed for writes; execution succeeded)"],
  [EXIT.USAGE, "usage error (E_USAGE, E_KEY_SCHEME, E_AMBIGUOUS_SYMBOL)"],
  [EXIT.ENV, "environment (E_REPO_ROOT, E_DEPS_MISSING, E_RPC_NOT_GRPC, E_RPC_UNREACHABLE)"],
  [EXIT.UPSTREAM, "upstream unknown (E_UPSTREAM — SDK/API returned nothing usable)"],
  [EXIT.GUARD, "guardrail refusal (E_GUARD_<NAME>)"],
  [EXIT.SIM_FAILED, "simulation failed (E_SIM_FAILED, Move error verbatim)"],
  [EXIT.CONFIRM_REQUIRED, "confirmation required (E_CONFIRM_REQUIRED — no TTY and no --yes)"],
  [EXIT.EXEC_FAILED, "on-chain execution failed (E_EXEC_FAILED)"],
];

const KEY_BEARING = /key|secret|mnemonic|keystore/i;
const DECIMAL_RE = /^\d+(?:\.\d+)?$/;
const INTEGER_RE = /^\d+$/;

/**
 * Flag definitions applicable to a spec.
 * @param {CliSpec} spec
 * @returns {FlagDef[]}
 */
export function flagDefs(spec) {
  return [...COMMON_FLAGS, ...(spec.kind === "write" ? WRITE_FLAGS : []), ...(spec.flags ?? [])];
}

/**
 * Parse argv (without node/script) against a spec. `--help` anywhere wins
 * and short-circuits every other check. Throws `E_USAGE` (exit 2) on any
 * violation; never reads the environment or constructs a client.
 * @param {string[]} argv
 * @param {CliSpec} spec
 * @returns {ParseResult}
 */
export function parseArgs(argv, spec) {
  if (argv.some((t) => t === "--help" || t === "-h")) return { help: true, text: renderHelp(spec) };

  const defs = flagDefs(spec);
  const byName = new Map(defs.map((d) => [d.name, d]));
  /** @type {Record<string, unknown>} */
  const values = {};
  for (const d of defs) values[d.key] = d.type === "boolean" ? false : d.default;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--"))
      throw usageError(`E_USAGE: unexpected argument ${JSON.stringify(token)}`);
    const eq = token.indexOf("=");
    const name = (eq === -1 ? token.slice(2) : token.slice(2, eq)).toLowerCase();
    // SPEC-ASK-003 §D2.2: no script ever accepts key material on the command line.
    if (KEY_BEARING.test(name)) {
      throw usageError(
        `E_USAGE: flag --${name} is not accepted: scripts never accept key material as arguments; set SUI_PRIVATE_KEY in the environment for --execute only`,
      );
    }
    const def = byName.get(name);
    if (!def) throw usageError(`E_USAGE: unknown flag --${name}`);
    if (def.type === "boolean") {
      if (eq !== -1) throw usageError(`E_USAGE: --${name} takes no value`);
      values[def.key] = true;
      continue;
    }
    let raw;
    if (eq !== -1) raw = token.slice(eq + 1);
    else {
      raw = argv[i + 1];
      if (raw === undefined || raw.startsWith("--"))
        throw usageError(`E_USAGE: --${name} requires a value`);
      i++;
    }
    values[def.key] = coerce(def, raw);
  }

  const modes = /** @type {const} */ (["dryRun", "emitTx", "execute"]).filter(
    (k) => values[k] === true,
  );
  if (modes.length > 1) {
    throw usageError(
      "E_USAGE: pass exactly one of --dry-run, --emit-tx, --execute (or none for --dry-run)",
    );
  }
  /** @type {ParsedFlags["mode"]} */
  let mode = "read";
  if (spec.kind === "write") {
    mode = modes[0] === "emitTx" ? "emit-tx" : modes[0] === "execute" ? "execute" : "dry-run";
    if (values.yes === true && mode !== "execute")
      throw usageError("E_USAGE: --yes requires --execute");
    if (values.out !== undefined && mode !== "emit-tx")
      throw usageError("E_USAGE: --out requires --emit-tx");
    if (values.maxDeviationBps === undefined && spec.defaults?.maxDeviationBps !== undefined) {
      values.maxDeviationBps = spec.defaults.maxDeviationBps;
    }
  }
  delete values.dryRun;
  delete values.emitTx;
  delete values.execute;

  const flags = /** @type {ParsedFlags} */ ({
    yes: false,
    minHf: "1.2",
    maxGas: "0.1",
    gasMargin: 20,
    all: false,
    ...values,
    help: false,
    mode,
  });
  return { help: false, flags };
}

/**
 * @param {FlagDef} def
 * @param {string} raw
 * @returns {string | number}
 */
function coerce(def, raw) {
  switch (def.type) {
    case "decimal":
      if (!DECIMAL_RE.test(raw))
        throw usageError(
          `E_USAGE: --${def.name} must be a non-negative decimal (got ${JSON.stringify(raw)})`,
        );
      return raw;
    case "integer":
      if (!INTEGER_RE.test(raw))
        throw usageError(
          `E_USAGE: --${def.name} must be a non-negative integer (got ${JSON.stringify(raw)})`,
        );
      return Number(raw);
    default:
      return raw;
  }
}

/**
 * Render the --help text: usage, flags with defaults, environment
 * variables and exit codes (SPEC-ASK-002 §D3).
 * @param {CliSpec} spec
 */
export function renderHelp(spec) {
  const defs = flagDefs(spec);
  const lines = [];
  const journey = spec.journey ? ` (${spec.journey})` : "";
  lines.push(
    `Usage: node skills/${spec.skill}/scripts/${spec.script} [flags]${spec.usage ? " " + spec.usage : ""}`,
  );
  lines.push("");
  lines.push(`${spec.description}${journey}`);
  lines.push("");
  lines.push("Flags:");
  const width = Math.max(...defs.map((d) => `--${d.name} ${d.value ?? ""}`.trim().length));
  for (const d of defs) {
    const head = `--${d.name} ${d.value ?? ""}`.trim().padEnd(width);
    let dflt = "";
    if (d.default !== undefined) dflt = ` [default: ${d.default}]`;
    else if (d.key === "maxDeviationBps" && spec.defaults?.maxDeviationBps !== undefined) {
      dflt = ` [default: ${spec.defaults.maxDeviationBps}]`;
    }
    lines.push(`  ${head}  ${d.description}${dflt}`);
  }
  lines.push("");
  lines.push("Environment variables:");
  const envWidth = Math.max(...ENV_ROWS.map((r) => r[0].length));
  for (const [name, text] of ENV_ROWS) lines.push(`  ${name.padEnd(envWidth)}  ${text}`);
  lines.push("");
  lines.push("Exit codes:");
  for (const [code, text] of EXIT_ROWS) lines.push(`  ${String(code).padStart(2)}  ${text}`);
  return lines.join("\n") + "\n";
}
