// @ts-check
// SPEC-ASK-001 V9 root_locate / SPEC-ASK-002 V13 root_and_deps
// (REQ-ASK-011, REQ-ASK-014). The probe `root-locate.probe.mjs` imports
// `root.mjs` exactly the way a domain script does and prints the resolved
// root; it is run (a) from `/` as cwd, (b) through a symlinked
// `.claude/skills/<name>/` path, and (c) from a copy of the repo with no
// `node_modules`, where the import must exit 3 with `E_DEPS_MISSING` and the
// `npm install` instruction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, cp, rm, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = await realpath(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const LIB_REL = join("skills", "alphafi-sui-setup", "scripts", "lib");
const PROBE = join(repoRoot, "test", "unit", "root-locate.probe.mjs");

/**
 * @param {string} script
 * @param {{ cwd?: string }} [opts]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runNode(script, { cwd = "/" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { cwd, env: { ...process.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("root_locate: probe run from / resolves REPO_ROOT by the package.json name marker (REQ-ASK-011)", async () => {
  const { code, stdout } = await runNode(PROBE, { cwd: "/" });
  assert.equal(code, 0);
  const out = JSON.parse(stdout);
  assert.equal(out.repoRoot, repoRoot);
  assert.equal(out.depsPresent, true);
});

test("root_locate: probe run through a symlinked .claude/skills/<name>/ path resolves the same root (REQ-ASK-011)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alphafi-root-"));
  try {
    const skillsDir = join(dir, ".claude", "skills");
    await mkdir(skillsDir, { recursive: true });
    await symlink(
      join(repoRoot, "skills", "alphafi-sui-setup"),
      join(skillsDir, "alphafi-sui-setup"),
    );
    // Running lib/root.mjs directly (its main guard prints the root) through
    // the symlink: Node resolves the realpath before evaluating the module.
    const viaSymlink = join(skillsDir, "alphafi-sui-setup", "scripts", "lib", "root.mjs");
    const { code, stdout } = await runNode(viaSymlink, { cwd: dir });
    assert.equal(code, 0);
    assert.equal(JSON.parse(stdout).repoRoot, repoRoot);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("root_and_deps: a repo copy without node_modules exits 3 E_DEPS_MISSING naming npm install (REQ-ASK-014)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alphafi-deps-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "alphafi-skills" }));
    await mkdir(join(dir, LIB_REL), { recursive: true });
    await cp(join(repoRoot, LIB_REL, "root.mjs"), join(dir, LIB_REL, "root.mjs"));
    const { code, stderr, stdout } = await runNode(join(dir, LIB_REL, "root.mjs"), { cwd: dir });
    assert.equal(code, 3);
    assert.match(stderr, /E_DEPS_MISSING/);
    assert.match(stderr, /npm install/);
    assert.equal(stdout, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("root_and_deps: no name-marked package.json above the script exits 3 E_REPO_ROOT (REQ-ASK-011)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "alphafi-noroot-"));
  try {
    // A foreign package.json without the marker must NOT be taken as root.
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "someone-elses-project" }));
    await mkdir(join(dir, LIB_REL), { recursive: true });
    await cp(join(repoRoot, LIB_REL, "root.mjs"), join(dir, LIB_REL, "root.mjs"));
    const { code, stderr } = await runNode(join(dir, LIB_REL, "root.mjs"), { cwd: dir });
    assert.equal(code, 3);
    assert.match(stderr, /E_REPO_ROOT/);
    assert.match(stderr, /alphafi-skills repository root/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
