// @ts-check
// `node test/checks/version-gate.mjs [--base <git ref>]` — SPEC-ASK-001 §D8 /
// SPEC-ASK-007 §D4 job 6 (V001-13 version_bump_gate, REQ-ASK-076), owned by
// Chunk 8 (T54). Always asserts the lockstep: `.claude-plugin/plugin.json`
// `version` equals the four `skills/*/SKILL.md` `metadata.version` values.
// With `--base <ref>` (a pull request): if the `<ref>...HEAD` diff touches
// `skills/**`, all five version fields must differ from their `<ref>` values
// (and agree on one new version) and `CHANGELOG.md` must carry a `## <new
// version>` heading that `<ref>` lacks. Without `--base` (a push) only the
// lockstep is checked and the gate reports itself not applicable.
// Dependency-free (`node:*` + git).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, SKILL_NAMES, parseFrontmatter, report } from "./lib.mjs";

/** The five lockstep version fields (SPEC-ASK-001 §D8), as repo-relative paths. */
export const VERSION_FILES = Object.freeze([
  ".claude-plugin/plugin.json",
  ...SKILL_NAMES.map((s) => `skills/${s}/SKILL.md`),
]);

/**
 * The version a file carries: `version` for the plugin manifest,
 * `metadata.version` for a SKILL.md. `undefined` when absent/unparsable.
 * @param {string} rel
 * @param {string} text
 * @returns {string | undefined}
 */
export function versionOf(rel, text) {
  try {
    if (rel.endsWith(".json")) {
      const v = JSON.parse(text).version;
      return typeof v === "string" ? v : undefined;
    }
    const v = /** @type {any} */ (parseFrontmatter(text).data.metadata)?.version;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version the README's opening sentence states (``Version `x.y.z` ``),
 * or `undefined` when the sentence is absent (Q-IMPL-ASK-180: the sentence
 * is part of the lockstep, asserted on every run).
 * @param {string} readme
 * @returns {string | undefined}
 */
export function readmeVersion(readme) {
  return /\bVersion `(\d+\.\d+\.\d+)`/.exec(readme)?.[1];
}

/**
 * True when the changelog has a heading for `version` (`## 0.2.0 …`, `## v0.2.0`,
 * `## [0.2.0]`).
 * @param {string} changelog
 * @param {string} version
 */
export function changelogHasEntry(changelog, version) {
  const v = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^## \\[?v?${v}\\]?(?![\\w.-])`, "m").test(changelog);
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root]
 * @param {string} [opts.base] git ref of the PR base (three-dot diff against HEAD)
 * @param {(args: string[]) => string} [opts.git] git runner (stubbed in tests)
 * @param {(msg: string) => void} [opts.log]
 * @returns {{ findings: string[], applicable: boolean, touched: string[], head: Record<string, string | undefined> }}
 */
export function versionGate({
  root = REPO_ROOT,
  base,
  git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
  log = (m) => process.stderr.write(m + "\n"),
} = {}) {
  /** @type {string[]} */
  const findings = [];
  /** @type {Record<string, string | undefined>} */
  const head = {};
  for (const rel of VERSION_FILES) {
    const file = join(root, rel);
    head[rel] = existsSync(file) ? versionOf(rel, readFileSync(file, "utf8")) : undefined;
    if (head[rel] === undefined) findings.push(`${rel}: version field missing`);
  }
  const versions = new Set(Object.values(head).filter((v) => v !== undefined));
  if (versions.size > 1)
    findings.push(
      `lockstep broken: ${VERSION_FILES.map((r) => `${r}=${head[r] ?? "?"}`).join(", ")}`,
    );
  // The README's opening sentence states the version too; it must agree.
  const readmeFile = join(root, "README.md");
  if (existsSync(readmeFile)) {
    const stated = readmeVersion(readFileSync(readmeFile, "utf8"));
    const lockstep = [...versions][0];
    if (stated === undefined) findings.push("README.md: no ``Version `x.y.z` `` sentence");
    else if (lockstep !== undefined && stated !== lockstep)
      findings.push(`README.md: states version ${stated}, lockstep is ${lockstep}`);
  }

  if (!base) {
    log("version-gate: no --base (push) — lockstep asserted, bump gate not applicable");
    return { findings, applicable: false, touched: [], head };
  }

  const touched = git(["diff", "--name-only", `${base}...HEAD`])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const skillsTouched = touched.filter((p) => p.startsWith("skills/"));
  if (skillsTouched.length === 0) {
    log(
      `version-gate: ${touched.length} file(s) changed vs ${base}, none under skills/ — not applicable`,
    );
    return { findings, applicable: false, touched, head };
  }
  log(
    `version-gate: ${skillsTouched.length} file(s) under skills/ changed vs ${base} — bump required`,
  );

  /** @param {string} rel */
  const atBase = (rel) => {
    try {
      return git(["show", `${base}:${rel}`]);
    } catch {
      return undefined; // new file at HEAD
    }
  };
  const newVersion = [...versions][0];
  for (const rel of VERSION_FILES) {
    const baseText = atBase(rel);
    const baseVersion = baseText === undefined ? undefined : versionOf(rel, baseText);
    if (baseVersion !== undefined && baseVersion === head[rel])
      findings.push(`${rel}: version ${head[rel]} unchanged vs ${base} although skills/ changed`);
  }
  const changelog = join(root, "CHANGELOG.md");
  if (!existsSync(changelog)) findings.push("CHANGELOG.md: missing");
  else if (newVersion !== undefined) {
    if (!changelogHasEntry(readFileSync(changelog, "utf8"), newVersion))
      findings.push(`CHANGELOG.md: no "## ${newVersion}" entry for the new version`);
    else {
      const baseChangelog = atBase("CHANGELOG.md");
      if (baseChangelog !== undefined && changelogHasEntry(baseChangelog, newVersion))
        findings.push(
          `CHANGELOG.md: the "## ${newVersion}" entry already exists at ${base} — add a new entry`,
        );
    }
  }
  return { findings, applicable: true, touched, head };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--base");
  const base = i >= 0 ? process.argv[i + 1] : undefined;
  if (i >= 0 && !base) {
    process.stderr.write("version-gate: --base needs a git ref\n");
    process.exit(1);
  }
  process.exitCode = report("version-gate", versionGate({ base }).findings);
}
