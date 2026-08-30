// @ts-check
// `deps-missing.test.mjs` — Chunk 7 (T46a) regression for the SPEC-ASK-001
// §D4 step-4 / SPEC-ASK-002 §D1 promise on EVERY script: a checkout without
// the root `node_modules` must exit 3 with `E_DEPS_MISSING` and the
// `npm install` hint, not with Node's own `ERR_MODULE_NOT_FOUND` (exit 1).
// ESM links the whole static import graph before any module body runs, so
// a script that statically imports an SDK-dependent module never reaches
// `root.mjs`'s check — the fix is the root-first + top-level `await
// import(...)` layout (Q-IMPL-ASK-104, propagated from the stsui scripts to
// the other three skills by T46a). Each script is one named case so a
// regression names the file.
//
// Method: copy `package.json` (name marker only) and every
// `skills/*/scripts/` tree into a temp dir with no `node_modules` — the same
// state as renaming `node_modules` away, without disturbing the live tree
// the other test files run against — and run `<script> --help` there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = await realpath(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const SKILLS = ["alphafi-sui-setup", "alphafi-alphalend", "alphafi-vaults", "alphafi-stsui"];

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runNode(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Every `skills/<skill>/scripts/*.mjs` (not `lib/`), as `<skill>/scripts/<file>`. */
async function listScripts() {
  /** @type {string[]} */
  const out = [];
  for (const skill of SKILLS) {
    const dir = join(repoRoot, "skills", skill, "scripts");
    for (const entry of (await readdir(dir)).sort()) {
      if (entry.endsWith(".mjs")) out.push(join(skill, "scripts", entry));
    }
  }
  return out;
}

const scripts = await listScripts();
assert.equal(
  scripts.length,
  17,
  `expected the 17 scripts of SPEC-ASK-001 §D1, got ${scripts.length}`,
);

// One shared copy for all cases (read-only use), removed at the end.
const copyDir = await mkdtemp(join(tmpdir(), "alphafi-deps-missing-"));
await writeFile(join(copyDir, "package.json"), JSON.stringify({ name: "alphafi-skills" }));
for (const skill of SKILLS) {
  const rel = join("skills", skill, "scripts");
  await mkdir(join(copyDir, rel), { recursive: true });
  await cp(join(repoRoot, rel), join(copyDir, rel), { recursive: true });
}

for (const rel of scripts) {
  test(`deps_missing: ${rel} --help without node_modules ⇒ exit 3 E_DEPS_MISSING with the npm install hint, never ERR_MODULE_NOT_FOUND (REQ-ASK-014, 016, 049; SPEC-ASK-001 V9, SPEC-ASK-002 V13)`, async () => {
    const { code, stdout, stderr } = await runNode(
      [join(copyDir, "skills", rel), "--help"],
      copyDir,
    );
    assert.equal(code, 3, `exit ${code}; stderr:\n${stderr}`);
    assert.match(
      stderr,
      /E_DEPS_MISSING: dependencies not installed; run "npm install" \(or "npm ci"\) in /,
    );
    assert.doesNotMatch(stderr, /ERR_MODULE_NOT_FOUND/);
    assert.equal(stdout, "");
  });
}

test("deps_missing: teardown removes the node_modules-free copy", async () => {
  await rm(copyDir, { recursive: true, force: true });
});
