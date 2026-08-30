// @ts-check
// `npm run check:skill-size` — SPEC-ASK-001 §D3.3–§D3.5 (V001-4
// skill_size_and_links, V001-5 mandated_restatements, V001-6
// references_fileset; SPEC-ASK-007 §D4 job 4):
//   (a) every `SKILL.md` is < 500 lines; every relative `scripts/` /
//       `references/` reference resolves and is ≤ 1 directory segment deep
//       (the `../alphafi-sui-setup/SKILL.md` pointer is the one allowed
//       cross-skill form); `${CLAUDE_` appears nowhere under `skills/`; every
//       SKILL.md carries the resolve-against-skill-directory sentence;
//   (b) each of the four SKILL.md contains the three mandated restatements
//       verbatim; the setup skill's never-autonomously list has exactly the
//       four §D3.3 items (incl. `--gas-margin`); the sentence-intersection
//       between each domain SKILL.md and the setup skill's "Execution modes"
//       + "Safety rules" sections is exactly the three restatements;
//   (c) the §D3.4 `references/` file set exists per skill and each domain
//       skill's references state the REQ-ASK-019 unit keywords.
// Dependency-free (runs before `npm ci`). Exit 1 on any finding.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DOMAIN_SKILLS,
  REFERENCE_FILES,
  REPO_ROOT,
  RESOLVE_SENTENCE,
  RESTATEMENTS,
  SETUP_SKILL,
  SKILL_NAMES,
  UNIT_KEYWORDS,
  bodyOf,
  escapeRe,
  readText,
  report,
  sectionOf,
  sentencesOf,
} from "./lib.mjs";

/** Max SKILL.md line count (exclusive bound: `wc -l` < 500). */
export const MAX_SKILL_LINES = 500;

/** The four never-autonomously items, as regexes over the list text (SPEC-ASK-001 §D3.3 item 3). */
const NEVER_ITEMS = Object.freeze([
  /adding `--yes`/,
  /moving a key into arguments, files or transcripts/,
  /raising `--min-hf`, `--max-gas`, `--gas-margin` or `--max-deviation-bps` to force a pass/,
  /chaining dry-run → execute without the human step/,
]);

/**
 * Walk a directory tree and return every file path (relative to `base`).
 * @param {string} base
 * @param {string} [sub]
 * @returns {string[]}
 */
function walk(base, sub = "") {
  /** @type {string[]} */
  const out = [];
  const dir = join(base, sub);
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir).sort()) {
    const rel = sub ? join(sub, entry) : entry;
    if (statSync(join(base, rel)).isDirectory()) out.push(...walk(base, rel));
    else out.push(rel);
  }
  return out;
}

/**
 * Relative path references in a SKILL.md: backticked `scripts/…` /
 * `references/…` tokens, the `../<skill>/SKILL.md` pointer, and markdown
 * link targets that are not URLs/anchors.
 * @param {string} body
 * @returns {string[]}
 */
export function pathReferences(body) {
  /** @type {Set<string>} */
  const refs = new Set();
  for (const m of body.matchAll(/`([^`\n]+)`/g)) {
    const t = m[1].trim();
    if (/^(?:\.\.\/[a-z0-9-]+\/)?(?:scripts|references)\/[A-Za-z0-9_./-]+$/.test(t)) refs.add(t);
    else if (/^\.\.\/[a-z0-9-]+\/SKILL\.md$/.test(t)) refs.add(t);
  }
  for (const m of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const t = m[1];
    if (!/^(?:[a-z]+:|#)/i.test(t)) refs.add(t.replace(/#.*$/, ""));
  }
  return [...refs];
}

/**
 * @param {string} [root]
 * @returns {string[]} findings (empty = pass)
 */
export function checkSkillSize(root = REPO_ROOT) {
  /** @type {string[]} */
  const findings = [];
  const skillsDir = join(root, "skills");

  // `${CLAUDE_` must not appear anywhere under skills/ (REQ-ASK-010).
  for (const rel of walk(skillsDir)) {
    if (!/\.(md|mjs|json|txt|yaml|yml)$/.test(rel)) continue;
    if (readText(skillsDir, rel).includes("${CLAUDE_"))
      findings.push(`skills/${rel}: contains \${CLAUDE_ (REQ-ASK-010)`);
  }

  /** @type {Record<string, string>} */
  const bodies = {};
  for (const skill of SKILL_NAMES) {
    const file = `skills/${skill}/SKILL.md`;
    if (!existsSync(join(root, file))) {
      findings.push(`${file}: missing`);
      continue;
    }
    const text = readText(root, file);
    const lines = text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
    if (lines >= MAX_SKILL_LINES)
      findings.push(`${file}: ${lines} lines (must be < ${MAX_SKILL_LINES})`);
    const body = bodyOf(text);
    bodies[skill] = body;
    if (!body.includes(RESOLVE_SENTENCE))
      findings.push(`${file}: missing the resolve-against-skill-directory sentence`);

    // Links: resolve and ≤ 1 directory segment deep inside the skill.
    const skillDir = join(root, "skills", skill);
    for (const ref of pathReferences(body)) {
      const target = resolve(skillDir, ref);
      if (!existsSync(target)) findings.push(`${file}: reference "${ref}" does not resolve`);
      const inSkill = ref.startsWith("../") ? ref.replace(/^\.\.\/[a-z0-9-]+\//, "") : ref;
      const segments = inSkill.split("/").length - 1;
      if (segments > 1)
        findings.push(`${file}: reference "${ref}" is ${segments} directory segments deep (max 1)`);
    }

    // The three mandated restatements, verbatim, in all four skills (§D3.5).
    RESTATEMENTS.forEach((line, i) => {
      if (!body.includes(line))
        findings.push(`${file}: mandated restatement ${i + 1} missing or not verbatim`);
    });

    // References file set (§D3.4).
    const refDir = join(skillDir, "references");
    const present = existsSync(refDir)
      ? readdirSync(refDir)
          .filter((f) => f.endsWith(".md"))
          .sort()
      : [];
    const expected = [...(REFERENCE_FILES[skill] ?? [])].sort();
    if (present.join(",") !== expected.join(","))
      findings.push(
        `skills/${skill}/references/: [${present.join(", ")}] ≠ the §D3.4 set [${expected.join(", ")}]`,
      );

    // Unit keywords (REQ-ASK-019) as a union over the domain skill's references.
    if (UNIT_KEYWORDS[skill]) {
      const all = present.map((f) => readText(refDir, f));
      for (const kw of UNIT_KEYWORDS[skill])
        if (!all.some((t) => t.includes(kw)))
          findings.push(
            `skills/${skill}/references/: no reference states the unit keyword ${JSON.stringify(kw)}`,
          );
      present.forEach((f, i) => {
        if (!UNIT_KEYWORDS[skill].some((kw) => all[i].includes(kw)))
          findings.push(`skills/${skill}/references/${f}: states none of the unit keywords`);
      });
    }
  }

  // Setup skill: the never-autonomously list has exactly the four items.
  const setup = bodies[SETUP_SKILL];
  if (setup) {
    const safety = sectionOf(setup, "Safety rules");
    const modes = sectionOf(setup, "Execution modes");
    if (!safety) findings.push(`skills/${SETUP_SKILL}/SKILL.md: no "## Safety rules" section`);
    if (!modes) findings.push(`skills/${SETUP_SKILL}/SKILL.md: no "## Execution modes" section`);
    if (safety) {
      const listStart = safety.indexOf("An agent must never do any of the following autonomously:");
      if (listStart < 0)
        findings.push(`skills/${SETUP_SKILL}/SKILL.md: never-autonomously list intro missing`);
      else {
        const after = safety.slice(listStart);
        const items = [...after.matchAll(/^\s*(\d+)\.\s+(.*)$/gm)].map((m) => m[2]);
        if (items.length !== 4)
          findings.push(
            `skills/${SETUP_SKILL}/SKILL.md: never-autonomously list has ${items.length} items, expected exactly 4`,
          );
        NEVER_ITEMS.forEach((re, i) => {
          if (!items.some((it) => re.test(it)))
            findings.push(
              `skills/${SETUP_SKILL}/SKILL.md: never-autonomously item ${i + 1} (${re.source}) missing`,
            );
        });
      }
    }

    // Sentence intersection: domain SKILL.md ∩ (setup Safety rules + Execution modes) = the three restatements.
    const rules = sentencesOf(`${modes ?? ""}\n\n${safety ?? ""}`);
    const allowed = new Set(RESTATEMENTS);
    for (const skill of DOMAIN_SKILLS) {
      const body = bodies[skill];
      if (!body) continue;
      const shared = [...sentencesOf(body)].filter((s) => rules.has(s));
      for (const s of shared)
        if (!allowed.has(s))
          findings.push(
            `skills/${skill}/SKILL.md: shares a rules sentence with the setup skill beyond the three restatements: ${JSON.stringify(s)}`,
          );
      for (const r of RESTATEMENTS)
        if (!rules.has(r))
          findings.push(
            `skills/${SETUP_SKILL}/SKILL.md: rules sections do not carry the restatement ${JSON.stringify(r.slice(0, 40))}…`,
          );
    }
  }

  // Domain skills carry the pointer to the setup skill.
  for (const skill of DOMAIN_SKILLS) {
    if (bodies[skill] && !new RegExp(escapeRe(`../${SETUP_SKILL}/SKILL.md`)).test(bodies[skill]))
      findings.push(`skills/${skill}/SKILL.md: missing the ../${SETUP_SKILL}/SKILL.md pointer`);
  }
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = report("check:skill-size", checkSkillSize());
}
