// @ts-check
// `npm run validate:plugin` — SPEC-ASK-001 §D6 / V001-10 plugin_validate and
// the Q-SPEC-ASK-N fallback (SPEC-ASK-007 §D4 job 5): when the `claude` CLI
// is on PATH, run `claude plugin validate --strict` on the repository (the
// marketplace) and on `.claude-plugin/plugin.json`; otherwise validate both
// manifests offline against `test/helpers/plugin-schemas/*.json` (JSON
// Schema 2020-12 subset, derived field-by-field from §D6). Either way the
// D6 lockstep rule is asserted: `plugin.json.version` equals every skill's
// `metadata.version`. The path that ran is logged on stderr
// (`validate:plugin: path=cli …` / `path=schema …`). Dependency-free.
// Exit 1 on any violation.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, SKILL_NAMES, parseFrontmatter, readText, report } from "./lib.mjs";

export const SCHEMA_DIR = join(REPO_ROOT, "test", "helpers", "plugin-schemas");

/**
 * Minimal JSON Schema (2020-12 subset) validator: `type`, `required`,
 * `properties`, `additionalProperties` (boolean), `pattern`, `minLength`,
 * `maxLength`, `const`, `enum`, `items`, `minItems`, `maxItems`. Enough for
 * the two manifest schemas; anything else in a schema is an error so a
 * schema edit cannot silently become a no-op.
 * @param {any} value
 * @param {any} schema
 * @param {string} [path]
 * @returns {string[]} violations
 */
export function validateAgainst(value, schema, path = "$") {
  /** @type {string[]} */
  const out = [];
  const KNOWN = new Set([
    "$schema",
    "$id",
    "title",
    "description",
    "type",
    "required",
    "properties",
    "additionalProperties",
    "pattern",
    "minLength",
    "maxLength",
    "const",
    "enum",
    "items",
    "minItems",
    "maxItems",
  ]);
  for (const k of Object.keys(schema))
    if (!KNOWN.has(k))
      out.push(`${path}: schema keyword "${k}" is not supported by the offline validator`);

  const type = schema.type;
  const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (type !== undefined && actual !== type) {
    out.push(`${path}: expected ${type}, got ${actual}`);
    return out;
  }
  if ("const" in schema && value !== schema.const)
    out.push(`${path}: expected ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  if (schema.enum && !schema.enum.includes(value))
    out.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      out.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      out.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      out.push(`${path}: ${JSON.stringify(value)} does not match /${schema.pattern}/`);
  }
  if (actual === "object") {
    for (const r of schema.required ?? [])
      if (!(r in value)) out.push(`${path}: missing required "${r}"`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(value)) {
      if (k in props) out.push(...validateAgainst(v, props[k], `${path}.${k}`));
      else if (schema.additionalProperties === false)
        out.push(`${path}: unexpected property "${k}"`);
    }
  }
  if (actual === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      out.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      out.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items)
      value.forEach((/** @type {any} */ item, /** @type {number} */ i) =>
        out.push(...validateAgainst(item, schema.items, `${path}[${i}]`)),
      );
  }
  return out;
}

/**
 * True when a `claude` executable is on the given PATH.
 * @param {string | undefined} pathVar
 */
export function claudeOnPath(pathVar = process.env.PATH) {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, "claude"))) return true;
  }
  return false;
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root]
 * @param {string} [opts.schemaDir]
 * @param {string | undefined} [opts.pathVar] PATH to probe for `claude` (tests pass a stripped one)
 * @param {(msg: string) => void} [opts.log] where the "path=…" line goes (stderr by default)
 * @returns {{ path: "cli" | "schema", findings: string[] }}
 */
export function validatePlugin({
  root = REPO_ROOT,
  schemaDir = SCHEMA_DIR,
  pathVar = process.env.PATH,
  log = (m) => process.stderr.write(m + "\n"),
} = {}) {
  /** @type {string[]} */
  const findings = [];
  const manifests = {
    plugin: join(root, ".claude-plugin", "plugin.json"),
    marketplace: join(root, ".claude-plugin", "marketplace.json"),
  };
  /** @type {Record<string, any>} */
  const parsed = {};
  for (const [name, file] of Object.entries(manifests)) {
    if (!existsSync(file)) {
      findings.push(`.claude-plugin/${name}.json: missing`);
      continue;
    }
    try {
      parsed[name] = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      findings.push(
        `.claude-plugin/${name}.json: invalid JSON — ${/** @type {Error} */ (err).message}`,
      );
    }
  }

  /** @type {"cli" | "schema"} */
  let path;
  if (claudeOnPath(pathVar)) {
    path = "cli";
    log(
      "validate:plugin: path=cli (claude plugin validate --strict on the repository and on .claude-plugin/plugin.json)",
    );
    for (const target of [root, manifests.plugin]) {
      const r = spawnSync("claude", ["plugin", "validate", "--strict", target], {
        encoding: "utf8",
        env: { ...process.env, PATH: pathVar ?? "" },
      });
      const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
      if (r.status !== 0 || /warning/i.test(out))
        findings.push(
          `claude plugin validate --strict ${target}: exit ${r.status} — ${out.split("\n").slice(-4).join(" | ")}`,
        );
    }
  } else {
    path = "schema";
    log(
      `validate:plugin: path=schema (claude not on PATH; JSON-schema check against ${schemaDir})`,
    );
    for (const name of ["plugin", "marketplace"]) {
      if (!(name in parsed)) continue;
      const schema = JSON.parse(readFileSync(join(schemaDir, `${name}.schema.json`), "utf8"));
      findings.push(...validateAgainst(parsed[name], schema, `${name}.json`));
    }
  }

  // D6 lockstep (both paths): plugin.json.version equals every metadata.version.
  const version = parsed.plugin?.version;
  for (const skill of SKILL_NAMES) {
    const file = join(root, "skills", skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const { data } = parseFrontmatter(readText(root, "skills", skill, "SKILL.md"));
    const v = /** @type {any} */ (data.metadata)?.version;
    if (v !== version)
      findings.push(
        `skills/${skill}/SKILL.md metadata.version ${JSON.stringify(v)} ≠ plugin.json version ${JSON.stringify(version)}`,
      );
  }
  if (parsed.marketplace?.plugins?.[0]?.name !== parsed.plugin?.name)
    findings.push("marketplace.json plugins[0].name ≠ plugin.json name");
  return { path, findings };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = report("validate:plugin", validatePlugin().findings);
}
