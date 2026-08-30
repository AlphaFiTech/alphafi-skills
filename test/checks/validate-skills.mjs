// @ts-check
// `npm run validate:skills` — SPEC-ASK-001 V001-3 (last clause) / SPEC-ASK-007
// §D4 job 4: `npx skills-ref validate skills/<name>` on each of the four
// skill directories (the agentskills.io reference validator). Needs the npm
// registry once (npx cache) — it is a repo check, not part of the offline
// unit suite. Exit 1 when any directory is rejected.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, SKILL_NAMES, report } from "./lib.mjs";

/**
 * @param {string} [root]
 * @param {(args: string[]) => { status: number | null, stdout: string, stderr: string }} [run]
 *   injectable runner (tests substitute a stub so the offline suite never spawns npx)
 * @returns {string[]} findings
 */
export function validateSkills(root = REPO_ROOT, run = defaultRun) {
  /** @type {string[]} */
  const findings = [];
  for (const skill of SKILL_NAMES) {
    const dir = join(root, "skills", skill);
    if (!existsSync(join(dir, "SKILL.md"))) {
      findings.push(`skills/${skill}: no SKILL.md`);
      continue;
    }
    const r = run(["skills-ref", "validate", dir]);
    const out = `${r.stdout}${r.stderr}`.trim();
    if (r.status !== 0 || !/valid skill/i.test(out))
      findings.push(
        `skills/${skill}: skills-ref validate failed — ${out.split("\n").slice(-3).join(" | ")}`,
      );
  }
  return findings;
}

/** @param {string[]} args */
function defaultRun(args) {
  const r = spawnSync("npx", ["-y", ...args], { encoding: "utf8", env: process.env });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = report("validate:skills", validateSkills());
}
