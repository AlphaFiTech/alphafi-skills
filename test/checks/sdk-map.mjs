// @ts-check
// `npm run check:sdk-map` — SPEC-ASK-001 §D2 per-skill SDK mapping (V001-8
// sdk_map_grep; REQ-ASK-016, 017; SPEC-ASK-007 §D4 job 4): an import-
// statement grep over `skills/<name>/scripts/**/*.mjs` (static, bare,
// re-export and dynamic forms) — every package specifier must be the
// skill's own SDK, `@mysten/sui/*`, a generic root dependency (never
// `@alphafi/*`), or `node:*`; each domain skill must actually import its
// SDK; `alphafi-stsui` must never reach `@alphafi/alphafi-sdk`; relative
// imports may only point inside the skill or at
// `../../alphafi-sui-setup/scripts/lib/`; and `grep -ri mcp` over
// `skills/*/scripts/` is empty. Dependency-free. Exit 1 on any finding.
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, SDK_BY_SKILL, SKILL_NAMES, importSpecifiers, listMjs, report } from "./lib.mjs";

/**
 * The package name of a specifier (`@scope/name/sub` → `@scope/name`).
 * @param {string} spec
 */
export function packageOf(spec) {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * Package specifiers reachable from a set of entry files by following
 * relative imports transitively (so a domain script cannot launder a
 * forbidden package through a helper module). Relative imports that leave
 * `skills/` are reported as findings.
 * @param {string} root
 * @param {string[]} entries absolute paths
 * @returns {{ packages: Map<string, string>, findings: string[] }} package → first importer (repo-relative)
 */
export function packageClosure(root, entries) {
  /** @type {Map<string, string>} */
  const packages = new Map();
  /** @type {string[]} */
  const findings = [];
  const skillsDir = resolve(root, "skills");
  const queue = [...entries];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    if (!existsSync(file)) continue;
    const rel = relative(root, file);
    const src = readFileSync(file, "utf8");
    for (const spec of importSpecifiers(src)) {
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith(".")) {
        const target = resolve(file, "..", spec);
        if (relative(skillsDir, target).startsWith("..")) {
          findings.push(`${rel}: relative import "${spec}" leaves skills/`);
          continue;
        }
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
        continue;
      }
      const name = packageOf(spec);
      if (!packages.has(name)) packages.set(name, rel);
    }
  }
  return { packages, findings };
}

/**
 * @param {string} [root]
 * @returns {string[]} findings (empty = pass)
 */
export function checkSdkMap(root = REPO_ROOT) {
  /** @type {string[]} */
  const findings = [];
  const pkgPath = join(root, "package.json");
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {};
  const deps = Object.keys(pkg.dependencies ?? {});
  const generic = deps.filter((d) => !d.startsWith("@alphafi/"));

  for (const skill of SKILL_NAMES) {
    const scriptsDir = join(root, "skills", skill, "scripts");
    const allowed = new Set([...generic, ...(SDK_BY_SKILL[skill] ?? [])]);
    const files = listMjs(scriptsDir);
    for (const file of files) {
      if (/mcp/i.test(readFileSync(file, "utf8")))
        findings.push(`${relative(root, file)}: mentions "mcp" (REQ-ASK-016)`);
    }
    // Direct imports of this skill's own files must be allowed for it …
    const direct = packageClosure(root, []);
    for (const file of files) {
      for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
        if (spec.startsWith("node:") || spec.startsWith(".")) continue;
        direct.packages.set(packageOf(spec), relative(root, file));
      }
    }
    // … and so must everything reachable through relative imports (REQ-ASK-017 "use only").
    const closure = packageClosure(root, files);
    findings.push(...closure.findings);
    for (const [name, importer] of [...direct.packages, ...closure.packages]) {
      if (!allowed.has(name))
        findings.push(
          `${importer}: package "${name}" is not allowed for ${skill} (allowed: ${[...allowed].sort().join(", ")}, node:*)`,
        );
    }
    for (const sdk of SDK_BY_SKILL[skill] ?? [])
      if (!direct.packages.has(sdk))
        findings.push(`skills/${skill}/scripts/: never imports its SDK "${sdk}"`);
  }
  return [...new Set(findings)];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = report("check:sdk-map", checkSdkMap());
}
