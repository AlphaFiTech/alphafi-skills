// @ts-check
// `npm run check:frontmatter` — SPEC-ASK-001 §D3.1 / §D3.2 (V001-3
// frontmatter_keyset; SPEC-ASK-007 §D4 job 4): for each `skills/*/SKILL.md`
// the frontmatter key set is ⊆ {name, description, compatibility, license,
// metadata}; `metadata` is string-valued; `name` equals the directory name
// and matches the grammar; `description` is 1–1024 chars and carries a
// "Use when" clause; `compatibility` is ≤ 500 chars and names the three
// harnesses, `Node` and the §D3.2 hosts for that skill; `license` is MIT;
// `metadata.version` is one semver string across the four skills.
// Dependency-free (runs before `npm ci`). Exit 1 on any finding.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMPATIBILITY_WORDS,
  FRONTMATTER_KEYS,
  HOSTS_BY_SKILL,
  NAME_RE,
  REPO_ROOT,
  SKILL_NAMES,
  parseFrontmatter,
  readText,
  report,
} from "./lib.mjs";

/**
 * @param {string} [root] repository root (injectable so tests can point at a scratch copy)
 * @returns {string[]} findings (empty = pass)
 */
export function checkFrontmatter(root = REPO_ROOT) {
  /** @type {string[]} */
  const findings = [];
  const skillsDir = join(root, "skills");
  const dirs = existsSync(skillsDir) ? readdirSync(skillsDir).sort() : [];
  if (dirs.join(",") !== [...SKILL_NAMES].sort().join(","))
    findings.push(`skills/ is [${dirs.join(", ")}], expected exactly [${SKILL_NAMES.join(", ")}]`);

  /** @type {Set<string>} */
  const versions = new Set();
  for (const dir of dirs) {
    const file = join("skills", dir, "SKILL.md");
    if (!existsSync(join(root, file))) {
      findings.push(`${file}: missing`);
      continue;
    }
    const { data, findings: parse } = parseFrontmatter(readText(root, file));
    findings.push(...parse.map((f) => `${file}: ${f}`));

    const keys = Object.keys(data);
    for (const k of keys)
      if (!FRONTMATTER_KEYS.includes(k))
        findings.push(
          `${file}: frontmatter key "${k}" is outside the allowed set {${FRONTMATTER_KEYS.join(", ")}}`,
        );
    for (const k of FRONTMATTER_KEYS)
      if (!(k in data)) findings.push(`${file}: frontmatter key "${k}" is missing`);

    const name = String(data.name ?? "");
    if (name !== dir) findings.push(`${file}: name "${name}" ≠ directory "${dir}"`);
    if (!NAME_RE.test(name) || name.length > 64)
      findings.push(`${file}: name "${name}" violates ^[a-z0-9]+(-[a-z0-9]+)*$ / ≤ 64 chars`);

    const description = String(data.description ?? "");
    if (description.length < 1 || description.length > 1024)
      findings.push(`${file}: description length ${description.length} outside 1..1024`);
    if (!description.includes("Use when"))
      findings.push(`${file}: description lacks a "Use when" clause`);

    const compatibility = String(data.compatibility ?? "");
    if (compatibility.length < 1 || compatibility.length > 500)
      findings.push(`${file}: compatibility length ${compatibility.length} outside 1..500`);
    for (const w of COMPATIBILITY_WORDS)
      if (!compatibility.includes(w))
        findings.push(`${file}: compatibility does not mention "${w}"`);
    for (const h of HOSTS_BY_SKILL[dir] ?? [])
      if (!compatibility.includes(h))
        findings.push(`${file}: compatibility does not name host "${h}"`);

    if (data.license !== "MIT")
      findings.push(`${file}: license is ${JSON.stringify(data.license)}, expected MIT`);

    const metadata = data.metadata;
    if (typeof metadata !== "object" || metadata === null) {
      findings.push(`${file}: metadata is not a map`);
    } else {
      for (const [k, v] of Object.entries(metadata))
        if (typeof v !== "string") findings.push(`${file}: metadata.${k} is not a string`);
      const md = /** @type {Record<string, unknown>} */ (metadata);
      if (md.author !== "AlphaFi")
        findings.push(`${file}: metadata.author is ${JSON.stringify(md.author)}, expected AlphaFi`);
      const version = String(md.version ?? "");
      if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
        findings.push(
          `${file}: metadata.version ${JSON.stringify(version)} is not a semver string`,
        );
      versions.add(version);
    }
  }
  if (versions.size > 1)
    findings.push(
      `metadata.version differs across skills: ${[...versions].join(", ")} (SPEC-ASK-001 §D8 lockstep)`,
    );
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = report("check:frontmatter", checkFrontmatter());
}
