// @ts-check
// Chunk 8 (T54) — the CI workflow shape (SPEC-ASK-007 §D4 jobs 1–7, §D5) and
// the version-bump gate module behind job 6 (SPEC-ASK-001 §D8 / V001-13).
// Offline: the gate is exercised through a stubbed git runner on a scratch
// tree; the workflows are parsed as text (no YAML dependency).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { REPO_ROOT, SKILL_NAMES } from "../checks/lib.mjs";
import {
  VERSION_FILES,
  changelogHasEntry,
  readmeVersion,
  versionGate,
  versionOf,
} from "../checks/version-gate.mjs";

const ci = readFileSync(join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8");
const integration = readFileSync(
  join(REPO_ROOT, ".github", "workflows", "integration.yml"),
  "utf8",
);

/** Job ids declared under `jobs:` (two-space-indented keys). */
function jobIds(/** @type {string} */ yaml) {
  const body = yaml.slice(yaml.indexOf("\njobs:"));
  return [...body.matchAll(/^ {2}([a-z][a-z-]*):\s*$/gm)].map((m) => m[1]);
}

test("ci_workflow_shape (V007-3, SPEC-ASK-007 §D4): ci.yml runs on push + pull_request with exactly the seven jobs in order, pins every action by commit SHA, uses Node 22 from the engines floor, runs the unit job behind the proxy sinkhole, invokes validate:plugin, the version gate and a sha256-verified gitleaks; neither workflow declares a secret (REQ-ASK-071, 077)", () => {
  assert.match(ci, /^on:\n {2}push:\n {2}pull_request:\n/m);
  assert.deepEqual(jobIds(ci), [
    "install",
    "lint",
    "unit",
    "skills",
    "plugin",
    "versions",
    "secrets",
  ]);
  for (const use of [...ci.matchAll(/uses: ([^\s]+)/g), ...integration.matchAll(/uses: ([^\s]+)/g)])
    assert.match(use[1], /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${use[1]} must be pinned by SHA`);
  assert.match(ci, /NODE_VERSION: 22\n/);
  assert.match(ci, /node-version: \$\{\{ env\.NODE_VERSION \}\}/);
  assert.match(ci, /https_proxy: http:\/\/127\.0\.0\.1:9/);
  assert.match(ci, /NODE_USE_ENV_PROXY: "1"/);
  assert.match(ci, /npm run test:coverage/);
  assert.match(ci, /test\/checks\/test-name-audit\.mjs --lcov coverage\/lcov\.info/);
  for (const s of ["validate:skills", "check:frontmatter", "check:skill-size", "check:sdk-map"])
    assert.match(ci, new RegExp(`npm run ${s}`), s);
  assert.match(ci, /npm run validate:plugin/);
  assert.match(ci, /test\/checks\/version-gate\.mjs --base "origin\/\$\{\{ github\.base_ref \}\}"/);
  assert.match(ci, /gitleaks_\$\{GITLEAKS_VERSION\}_linux_x64\.tar\.gz/);
  assert.match(ci, /sha256sum -c -/);
  assert.match(ci, /gitleaks" git --config \.gitleaks\.toml --redact/);
  assert.doesNotMatch(ci, /--verbose/, "findings are reported as rule/file/line, never content");
  assert.match(integration, /^on:\n {2}workflow_dispatch:\n/m);
  assert.deepEqual(jobIds(integration), ["integration"]);
  assert.match(integration, /npm run test:integration/);
  for (const text of [ci, integration]) {
    assert.doesNotMatch(text, /secrets\./, "no secrets context");
    assert.doesNotMatch(text, /permissions:\n {2}contents: write/);
  }
});

test("version_of_and_changelog_entry (V001-13 helpers): versionOf reads plugin.json version and SKILL.md metadata.version (undefined when absent); changelogHasEntry matches `## 0.2.0`, `## v0.2.0`, `## [0.2.0]` and not `## 0.2.0-rc1` or `## 0.2.01` (REQ-ASK-076)", () => {
  assert.equal(versionOf(".claude-plugin/plugin.json", '{"version":"1.2.3"}'), "1.2.3");
  assert.equal(versionOf(".claude-plugin/plugin.json", "{}"), undefined);
  assert.equal(versionOf(".claude-plugin/plugin.json", "not json"), undefined);
  assert.equal(
    versionOf("skills/x/SKILL.md", "---\nname: x\nmetadata:\n  version: 0.4.0\n---\n# x\n"),
    "0.4.0",
  );
  assert.equal(versionOf("skills/x/SKILL.md", "---\nname: x\n---\n"), undefined);
  assert.ok(changelogHasEntry("# Changelog\n\n## 0.2.0 — 2026-09-01\n", "0.2.0"));
  assert.ok(changelogHasEntry("## v0.2.0\n", "0.2.0"));
  assert.ok(changelogHasEntry("## [0.2.0] - 2026-09-01\n", "0.2.0"));
  assert.ok(!changelogHasEntry("## 0.2.0-rc1\n", "0.2.0"));
  assert.ok(!changelogHasEntry("## 0.2.01\n", "0.2.0"));
  assert.ok(!changelogHasEntry("### 0.2.0\n", "0.2.0"));
  assert.deepEqual(VERSION_FILES, [
    ".claude-plugin/plugin.json",
    ...SKILL_NAMES.map((s) => `skills/${s}/SKILL.md`),
  ]);
});

/**
 * Scratch tree at `version` with a changelog; `git` is stubbed so the "base"
 * side is described by `baseVersion` / `baseChangelog` / `touched`.
 * @param {{ version: string, changelog: string, drift?: string }} head
 */
function scratchTree({ version, changelog, drift }) {
  const root = mkdtempSync(join(tmpdir(), "alphafi-version-gate-"));
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "alphafi-skills", version }),
  );
  for (const s of SKILL_NAMES) {
    mkdirSync(join(root, "skills", s), { recursive: true });
    const v = drift && s === SKILL_NAMES[1] ? drift : version;
    writeFileSync(
      join(root, "skills", s, "SKILL.md"),
      `---\nname: ${s}\ndescription: x\nmetadata:\n  version: ${v}\n---\n# ${s}\n`,
    );
  }
  writeFileSync(join(root, "CHANGELOG.md"), changelog);
  return root;
}

/**
 * @param {{ touched: string[], baseVersion?: string, baseChangelog?: string, missingAtBase?: boolean }} base
 * @returns {(args: string[]) => string}
 */
function gitStub({
  touched,
  baseVersion = "0.1.0",
  baseChangelog = "# Changelog\n\n## 0.1.0\n",
  missingAtBase = false,
}) {
  return (args) => {
    if (args[0] === "diff") return touched.join("\n") + "\n";
    if (args[0] === "show") {
      const rel = args[1].slice(args[1].indexOf(":") + 1);
      if (missingAtBase) throw new Error("fatal: path does not exist");
      if (rel === "CHANGELOG.md") return baseChangelog;
      if (rel.endsWith(".json")) return JSON.stringify({ version: baseVersion });
      return `---\nname: x\nmetadata:\n  version: ${baseVersion}\n---\n`;
    }
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

test("version_bump_gate (V001-13 gate half, SPEC-ASK-001 §D8): a skills/ change with all five fields bumped and a new CHANGELOG entry passes; unchanged fields, a partial bump, a missing or pre-existing CHANGELOG entry, or lockstep drift fail; a change outside skills/ or a push (no --base) only asserts the lockstep (REQ-ASK-076)", () => {
  const log = () => {};
  const bumped = scratchTree({
    version: "0.2.0",
    changelog: "# Changelog\n\n## 0.2.0\n\n## 0.1.0\n",
  });
  const same = scratchTree({ version: "0.1.0", changelog: "# Changelog\n\n## 0.1.0\n" });
  const drifted = scratchTree({
    version: "0.2.0",
    changelog: "## 0.2.0\n\n## 0.1.0\n",
    drift: "0.1.0",
  });
  const noEntry = scratchTree({ version: "0.2.0", changelog: "# Changelog\n\n## 0.1.0\n" });
  try {
    const skillsTouched = [
      "skills/alphafi-stsui/SKILL.md",
      "CHANGELOG.md",
      ".claude-plugin/plugin.json",
    ];
    // pass: bump + new entry
    let r = versionGate({
      root: bumped,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched }),
      log,
    });
    assert.deepEqual(r.findings, []);
    assert.equal(r.applicable, true);
    // fail: skills/ touched, nothing bumped
    r = versionGate({
      root: same,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched }),
      log,
    });
    // five unchanged fields + the changelog entry that already exists at base
    assert.equal(r.findings.length, 6, r.findings.join("\n"));
    assert.match(r.findings[0], /plugin\.json: version 0\.1\.0 unchanged vs origin\/main/);
    // fail: partial bump (one SKILL.md left behind) ⇒ lockstep + unchanged findings
    r = versionGate({
      root: drifted,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched }),
      log,
    });
    assert.ok(
      r.findings.some((f) => /lockstep broken/.test(f)),
      r.findings.join("\n"),
    );
    assert.ok(
      r.findings.some((f) => /alphafi-stsui\/SKILL\.md: version 0\.1\.0 unchanged/.test(f)),
    );
    // fail: bumped but no changelog entry for the new version
    r = versionGate({
      root: noEntry,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched }),
      log,
    });
    assert.deepEqual(r.findings, ['CHANGELOG.md: no "## 0.2.0" entry for the new version']);
    // fail: the entry already existed at base
    r = versionGate({
      root: bumped,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched, baseChangelog: "## 0.2.0\n## 0.1.0\n" }),
      log,
    });
    assert.deepEqual(r.findings, [
      'CHANGELOG.md: the "## 0.2.0" entry already exists at origin/main — add a new entry',
    ]);
    // not applicable: nothing under skills/
    r = versionGate({
      root: same,
      base: "origin/main",
      git: gitStub({ touched: ["README.md"] }),
      log,
    });
    assert.deepEqual(r.findings, []);
    assert.equal(r.applicable, false);
    // push: no base ⇒ lockstep only
    r = versionGate({ root: same, git: () => assert.fail("git must not run"), log });
    assert.deepEqual(r.findings, []);
    assert.equal(r.applicable, false);
    r = versionGate({ root: drifted, git: () => assert.fail("git must not run"), log });
    assert.equal(r.findings.length, 1);
    assert.match(r.findings[0], /lockstep broken/);
    // new files at base (first-ever skills/ commit) count as changed
    r = versionGate({
      root: same,
      base: "origin/main",
      git: gitStub({ touched: skillsTouched, missingAtBase: true }),
      log,
    });
    assert.deepEqual(r.findings, []);
  } finally {
    for (const d of [bumped, same, drifted, noEntry]) rmSync(d, { recursive: true, force: true });
  }
  // the real tree: lockstep holds
  assert.deepEqual(versionGate({ log }).findings, []);
});

test("readme_version_lockstep (review C2, Q-IMPL-ASK-180): the README's opening ``Version `x.y.z` `` sentence is part of the lockstep — readmeVersion reads it (undefined when absent); a scratch tree whose README states 0.1.0 against a 0.2.0 lockstep fails the gate on every run (no --base), a missing sentence fails, agreement passes (REQ-ASK-076)", () => {
  assert.equal(readmeVersion("Portable skills. Version `1.0.0` (see CHANGELOG)."), "1.0.0");
  assert.equal(readmeVersion("Portable skills, development."), undefined);
  const log = () => {};
  const root = scratchTree({ version: "0.2.0", changelog: "# Changelog\n\n## 0.2.0\n" });
  try {
    writeFileSync(join(root, "README.md"), "# x\n\nVersion `0.1.0` (see CHANGELOG).\n");
    let r = versionGate({ root, log });
    assert.deepEqual(r.findings, ["README.md: states version 0.1.0, lockstep is 0.2.0"]);
    writeFileSync(join(root, "README.md"), "# x\n\nno version sentence\n");
    r = versionGate({ root, log });
    assert.deepEqual(r.findings, ["README.md: no ``Version `x.y.z` `` sentence"]);
    writeFileSync(join(root, "README.md"), "# x\n\nVersion `0.2.0` (see CHANGELOG).\n");
    r = versionGate({ root, log });
    assert.deepEqual(r.findings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
