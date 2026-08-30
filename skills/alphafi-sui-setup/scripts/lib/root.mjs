// @ts-check
// Repository-root location and dependency check (SPEC-ASK-001 §D4,
// SPEC-ASK-002 §D1; REQ-ASK-011, REQ-ASK-014). Every script and every other
// lib module imports this file FIRST: it resolves `REPO_ROOT` from this
// module's own realpath (never from cwd, never from a harness variable) and
// refuses to continue when the root `node_modules` is missing, so the
// failure a user sees on a fresh plugin install is the actionable
// `npm install` message rather than a bare ERR_MODULE_NOT_FOUND.
//
// This module deliberately imports only `node:*` so that the dependency
// check itself never needs the dependencies it checks.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The `package.json` `name` that marks the repository root (SPEC-ASK-001 §D2). */
export const ROOT_MARKER_NAME = "alphafi-skills";

/** Exit code for the environment class of failures (SPEC-ASK-002 §D7). */
const EXIT_ENV = 3;

/**
 * Walk upward from `start` until a directory holds a `package.json` whose
 * `name` is the root marker. Returns `null` when the filesystem root is
 * reached without a match.
 * @param {string} start absolute directory to start from
 * @returns {string | null}
 */
export function locateRepoRoot(start) {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, "utf8"));
        if (pkg && pkg.name === ROOT_MARKER_NAME) return dir;
      } catch {
        // Unparsable package.json: not ours, keep walking.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Message for a missing root (SPEC-ASK-001 §D4 step 3).
 * @param {string} start
 */
export function repoRootMissingMessage(start) {
  return (
    `E_REPO_ROOT: could not find the ${ROOT_MARKER_NAME} repository root above ${start}; ` +
    "run the scripts from a clone or the installed plugin directory"
  );
}

/**
 * Message for missing dependencies (SPEC-ASK-001 §D4 step 4) — quoted by
 * the README troubleshooting entry, so the wording is fixed.
 * @param {string} root
 */
export function depsMissingMessage(root) {
  return `E_DEPS_MISSING: dependencies not installed; run "npm install" (or "npm ci") in ${root}`;
}

/**
 * True when the pinned `@mysten/sui` is installed under the root.
 * @param {string} [root]
 */
export function depsPresent(root = REPO_ROOT) {
  return existsSync(join(root, "node_modules", "@mysten", "sui"));
}

const START = dirname(fileURLToPath(import.meta.url));
const located = locateRepoRoot(START);

if (located === null) {
  process.stderr.write(repoRootMissingMessage(START) + "\n");
  process.exit(EXIT_ENV);
}

/** Absolute path of the alphafi-skills checkout (or plugin cache copy). */
export const REPO_ROOT = /** @type {string} */ (located);

if (!depsPresent(REPO_ROOT)) {
  process.stderr.write(depsMissingMessage(REPO_ROOT) + "\n");
  process.exit(EXIT_ENV);
}

/**
 * Guarded dynamic import of an SDK/package specifier. The `existsSync`
 * check above already ran, so this exists to give any later import failure
 * (e.g. a partially installed tree) the same actionable message instead of
 * a raw module-resolution stack.
 * @param {string} specifier e.g. "@mysten/sui/grpc"
 * @returns {Promise<any>}
 */
export async function importSdk(specifier) {
  try {
    return await import(specifier);
  } catch (err) {
    const code = /** @type {{ code?: string }} */ (err)?.code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
      process.stderr.write(depsMissingMessage(REPO_ROOT) + ` (importing ${specifier})\n`);
      process.exit(EXIT_ENV);
    }
    throw err;
  }
}

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync(resolve(p));
  } catch {
    return resolve(p);
  }
}

// Main guard: `node scripts/lib/root.mjs` prints what it resolved — a
// troubleshooting aid and the symlink probe used by root-locate.test.mjs.
// `argv[1]` may be the symlinked path while `import.meta.url` is the
// realpath, so compare realpaths.
if (process.argv[1] && import.meta.url === pathToFileURL(safeRealpath(process.argv[1])).href) {
  process.stdout.write(JSON.stringify({ repoRoot: REPO_ROOT, depsPresent: depsPresent() }));
}
