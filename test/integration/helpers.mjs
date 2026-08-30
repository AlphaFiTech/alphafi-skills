// @ts-check
// Non-test helper for `test/integration/` (SPEC-ASK-007 §D2, Chunk 8 T56).
// Spawns the real scripts as child processes against mainnet public
// endpoints, times them, retries once on a network error and selects a
// funded public sender the way the research probes did. Nothing here signs,
// executes or reads a key — importing this module ABORTS when a private-key
// variable is present in the environment (REQ-ASK-077).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Setup guard (SPEC-ASK-007 §D2 / V007-3 second half): the suite must run with
// no key in the environment. Abort before anything else happens.
if (process.env.SUI_PRIVATE_KEY !== undefined) {
  throw new Error(
    "test/integration: SUI_PRIVATE_KEY is set in the environment — the integration suite never signs; unset it and re-run",
  );
}

/** @typedef {typeof import("./config.json")} IntegrationConfig */
/** @type {IntegrationConfig} */
export const CONFIG = JSON.parse(
  readFileSync(join(REPO_ROOT, "test", "integration", "config.json"), "utf8"),
);

export const GRAPHQL_URL = "https://graphql.mainnet.sui.io/graphql";
export const GRPC_URL = "https://fullnode.mainnet.sui.io:443";
export const SUI_TYPE = "0x2::sui::SUI";

/**
 * @typedef {{ script: string, args: string[], exitCode: number, envelope: any, stdout: string, stderr: string, seconds: number, retried: boolean }} RunResult
 */

/**
 * Spawn `node skills/<rel> …args --json` once.
 * @param {string} rel script path under skills/
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [env] extra environment
 * @param {number} [timeoutMs]
 * @returns {Promise<Omit<RunResult, "retried">>}
 */
function spawnOnce(rel, args, env = {}, timeoutMs = 180_000) {
  const script = join(REPO_ROOT, "skills", rel);
  const started = Date.now();
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [script, ...args, "--json"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        // Node's fetch honours https_proxy only with this flag (sandbox note
        // in the plan Conventions); a no-op when no proxy variables are set.
        NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? "1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${rel} exceeded ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let envelope = null;
      try {
        envelope = JSON.parse(stdout);
      } catch {
        // a non-JSON stdout is reported by the caller's assertions
      }
      resolvePromise({
        script: rel,
        args,
        exitCode: code ?? -1,
        envelope,
        stdout,
        stderr,
        seconds: (Date.now() - started) / 1000,
      });
    });
  });
}

/**
 * A result that looks like a transient network failure (SPEC-ASK-007 §D2:
 * "each case retries once on a network error").
 * @param {Omit<RunResult, "retried">} r
 */
export function isNetworkError(r) {
  const err = r.envelope?.errors?.[0];
  const text = `${err?.message ?? ""} ${err?.cause ?? ""} ${r.stderr}`;
  return (
    err?.code === "E_RPC_UNREACHABLE" ||
    (r.exitCode === 4 &&
      /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timeout/i.test(text))
  );
}

/** @type {RunResult[]} every run, for the evidence log */
export const RUNS = [];

/**
 * Run a script with the §D2 retry rule and record it.
 * @param {string} rel
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<RunResult>}
 */
export async function runScript(rel, args, env) {
  let r = await spawnOnce(rel, args, env);
  let retried = false;
  if (isNetworkError(r)) {
    retried = true;
    r = await spawnOnce(rel, args, env);
  }
  const result = { ...r, retried };
  RUNS.push(result);
  return result;
}

/**
 * Wall-clock verdict per SPEC-ASK-007 §D2: over `warnSeconds` is a warning,
 * over `failSeconds` fails.
 * @param {RunResult} r
 * @returns {"ok" | "warn" | "fail"}
 */
export function wallClock(r) {
  if (r.seconds > CONFIG.wallClock.failSeconds) return "fail";
  if (r.seconds > CONFIG.wallClock.warnSeconds) return "warn";
  return "ok";
}

/**
 * Progress lines (stderr `… <text>`) of a run.
 * @param {RunResult} r
 */
export function progressLines(r) {
  return r.stderr
    .split("\n")
    .filter((l) => l.startsWith("… "))
    .map((l) => l.slice(2).trim());
}

/**
 * POST a GraphQL query to the public mainnet endpoint.
 * @param {string} query
 * @param {Record<string, unknown>} [variables]
 */
export async function graphql(query, variables = {}) {
  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = /** @type {{ data?: any, errors?: unknown }} */ (await res.json());
  if (json.errors) throw new Error(`GraphQL: ${JSON.stringify(json.errors).slice(0, 300)}`);
  return json.data;
}

/**
 * Total balance of `owner` in `coinType` over gRPC (public read).
 * @param {string} owner
 * @param {string} coinType
 * @returns {Promise<bigint>}
 */
export async function grpcBalance(owner, coinType) {
  const { SuiGrpcClient } = await import("@mysten/sui/grpc");
  const client = new SuiGrpcClient({ network: "mainnet", baseUrl: GRPC_URL });
  const b = await client.core.getBalance({ owner, coinType });
  return BigInt(b.balance.balance);
}

/**
 * The funded public sender of the dry-runs (SPEC-ASK-007 §D2): senders of the
 * latest mainnet transactions via GraphQL, the first with > 2 SUI (config
 * `senderMinSuiBase`) and — because W9 is the negative path (Q-SPEC-ASK-R) —
 * no stSUI. Public data only; the address is never fixed in the repo.
 * @param {number} [attempts] GraphQL pages to try (newest transactions each time)
 * @returns {Promise<{ address: string, suiBase: bigint, sampled: number }>}
 */
export async function selectFundedSender(attempts = 3) {
  let sampled = 0;
  for (let i = 0; i < attempts; i++) {
    const data = await graphql(
      `
        query ($n: Int!) {
          transactions(last: $n) {
            nodes {
              sender {
                address
              }
            }
          }
        }
      `,
      { n: CONFIG.senderSampleSize },
    );
    /** @type {string[]} */
    const senders = [
      ...new Set(
        data.transactions.nodes
          .map((/** @type {any} */ n) => n.sender?.address)
          .filter((/** @type {unknown} */ a) => typeof a === "string"),
      ),
    ];
    for (const address of senders) {
      sampled++;
      const sui = await grpcBalance(address, SUI_TYPE);
      if (sui <= BigInt(CONFIG.senderMinSuiBase)) continue;
      const stsui = await grpcBalance(address, CONFIG.stsuiCoinType);
      if (stsui !== 0n) continue;
      return { address, suiBase: sui, sampled };
    }
  }
  throw new Error(`no funded public sender found in ${sampled} recent senders`);
}

/**
 * The SPEC-ASK-003 §D5 DryRunSummary key contract.
 * @param {any} summary
 * @returns {string[]} violations
 */
export function summaryContractViolations(summary) {
  const out = [];
  if (!summary || typeof summary !== "object") return ["summary missing"];
  for (const k of ["journey", "network", "sender", "targets", "coin", "amountHuman", "amountBase"])
    if (!(k in (summary.action ?? {}))) out.push(`action.${k} missing`);
  for (const k of ["symbol", "coinType", "decimals"])
    if (!(k in (summary.action?.coin ?? {}))) out.push(`action.coin.${k} missing`);
  if (typeof summary.simulation?.success !== "boolean") out.push("simulation.success missing");
  for (const k of ["balanceChanges", "foreignChanges", "sideEffects", "guardrails"])
    if (!Array.isArray(summary[k])) out.push(`${k} is not an array`);
  if (!summary.gas || typeof summary.gas !== "object") out.push("gas missing");
  for (const k of ["execute", "emitTx"])
    if (typeof summary.nextStep?.[k] !== "string") out.push(`nextStep.${k} missing`);
  return out;
}
