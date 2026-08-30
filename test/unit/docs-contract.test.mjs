// @ts-check
// `docs-contract.test.mjs` — Chunk 7 (T51a/b/c): the offline enforcement of
// SPEC-ASK-001's document contract (V001-1..8, V001-11, V001-12), the
// SPEC-ASK-003 docs-side items (V003-1 docs half, V003-14 grep half,
// V003-15) and the SPEC-ASK-007 safety-posture greps (§D5, §D7, V007-3).
// The `npm run check:*` scripts under `test/checks/` are imported directly
// so the unit suite and the CI job enforce one implementation; negative
// cases run the same checks on a scratch copy of the tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ADDRESS_BALANCE_SENTENCE,
  DOMAIN_SKILLS,
  GAP_IDS_IMPLEMENTATION,
  GAP_IDS_RESEARCH,
  README_ERROR_CODES,
  README_HEADINGS,
  REFERENCE_FILES,
  REPO_ROOT,
  RESTATEMENTS,
  SETUP_SKILL,
  SKILL_NAMES,
  bodyOf,
  parseFrontmatter,
  readText,
  sectionOf,
  sentencesOf,
} from "../checks/lib.mjs";
import { readmeVersion } from "../checks/version-gate.mjs";
import { checkFrontmatter } from "../checks/frontmatter.mjs";
import { checkSdkMap } from "../checks/sdk-map.mjs";
import { checkSkillSize } from "../checks/skill-size.mjs";
import { validateSkills } from "../checks/validate-skills.mjs";
import { SCHEMA_DIR, validateAgainst, validatePlugin } from "../checks/validate-plugin.mjs";

const root = REPO_ROOT;

// The bech32 private-key prefix, built at runtime so this test file is not
// itself a source-code hit of the word (SPEC-ASK-007 §D5 whitelist).
const KEY_WORD = ["suipriv", "key"].join("");

/**
 * Copy the parts of the tree the checks read into a scratch directory
 * (never `node_modules`), apply a mutation, and return the path.
 * @param {(dir: string) => void} mutate
 */
function scratchTree(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "alphafi-docs-contract-"));
  for (const rel of ["skills", ".claude-plugin", "docs", "package.json", "README.md", "LICENSE"]) {
    cpSync(join(root, rel), join(dir, rel), { recursive: true });
  }
  mutate(dir);
  return dir;
}

/**
 * Every file under a directory (repo-relative), skipping node_modules/.git.
 * @param {string} rel
 * @returns {string[]}
 */
function walk(rel = "") {
  /** @type {string[]} */
  const out = [];
  const abs = join(root, rel);
  for (const entry of readdirSync(abs).sort()) {
    if (entry === "node_modules" || entry === ".git") continue;
    const r = rel ? join(rel, entry) : entry;
    if (statSync(join(root, r)).isDirectory()) out.push(...walk(r));
    else out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// T51a — tree and package contract (V001-1, V001-2, V001-3, V001-4, V001-7)
// ---------------------------------------------------------------------------

test("tree_shape (V001-1): skills/ is exactly the four alphafi-* names; domain skills have SKILL.md + references/*.md + scripts/*.mjs; the setup skill has SKILL.md, references/, scripts/check-env.mjs and scripts/lib/ (REQ-ASK-003, 004, 005)", () => {
  const dirs = readdirSync(join(root, "skills")).sort();
  assert.deepEqual(dirs, [...SKILL_NAMES].sort());
  for (const d of dirs) assert.match(d, /^alphafi-/);
  for (const skill of DOMAIN_SKILLS) {
    const dir = join(root, "skills", skill);
    assert.ok(existsSync(join(dir, "SKILL.md")), `${skill}/SKILL.md`);
    assert.ok(
      readdirSync(join(dir, "references")).some((f) => f.endsWith(".md")),
      `${skill}/references`,
    );
    assert.ok(
      readdirSync(join(dir, "scripts")).some((f) => f.endsWith(".mjs")),
      `${skill}/scripts`,
    );
  }
  const setup = join(root, "skills", SETUP_SKILL);
  assert.ok(existsSync(join(setup, "SKILL.md")));
  assert.ok(existsSync(join(setup, "references")));
  const setupScripts = readdirSync(join(setup, "scripts")).sort();
  assert.deepEqual(
    setupScripts,
    ["check-env.mjs", "lib"],
    "setup scripts/ is check-env.mjs + lib/ only",
  );
  assert.ok(readdirSync(join(setup, "scripts", "lib")).some((f) => f.endsWith(".mjs")));
});

test("license_present (V001-2): root LICENSE is MIT verbatim and license: MIT is in the four SKILL.md (REQ-ASK-002)", () => {
  const license = readText(root, "LICENSE");
  assert.match(license, /^MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  const hits = SKILL_NAMES.filter((s) =>
    /^license: MIT$/m.test(readText(root, "skills", s, "SKILL.md")),
  );
  assert.equal(hits.length, 4);
  assert.equal(JSON.parse(readText(root, "package.json")).license, "MIT");
});

test("frontmatter_keyset (V001-3): check:frontmatter is clean on the tree; a scratch copy with a sixth key, a Claude-only field, or a list-valued metadata fails (REQ-ASK-006, 007, 008, 045)", () => {
  assert.deepEqual(checkFrontmatter(root), []);
  const sixth = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-stsui", "SKILL.md");
    writeFileSync(
      f,
      readFileSync(f, "utf8").replace(
        /^license: MIT$/m,
        "license: MIT\nhomepage: https://alphafi.xyz",
      ),
    );
  });
  try {
    const findings = checkFrontmatter(sixth);
    assert.ok(
      findings.some((f) => /key "homepage" is outside the allowed set/.test(f)),
      findings.join("\n"),
    );
  } finally {
    rmSync(sixth, { recursive: true, force: true });
  }
  const claudeOnly = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-vaults", "SKILL.md");
    writeFileSync(
      f,
      readFileSync(f, "utf8").replace(
        /^license: MIT$/m,
        "license: MIT\ndisable-model-invocation: true",
      ),
    );
  });
  try {
    assert.ok(
      checkFrontmatter(claudeOnly).some((f) => /"disable-model-invocation" is outside/.test(f)),
    );
  } finally {
    rmSync(claudeOnly, { recursive: true, force: true });
  }
  const listValued = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-alphalend", "SKILL.md");
    writeFileSync(
      f,
      readFileSync(f, "utf8").replace(/^ {2}author: AlphaFi$/m, "  author:\n    - AlphaFi"),
    );
  });
  try {
    assert.ok(checkFrontmatter(listValued).some((f) => /holds a list/.test(f)));
  } finally {
    rmSync(listValued, { recursive: true, force: true });
  }
  // The parser itself: every frontmatter is the exact five keys with string-valued metadata.
  for (const skill of SKILL_NAMES) {
    const { data, findings } = parseFrontmatter(readText(root, "skills", skill, "SKILL.md"));
    assert.deepEqual(findings, []);
    assert.deepEqual(Object.keys(data).sort(), [
      "compatibility",
      "description",
      "license",
      "metadata",
      "name",
    ]);
    for (const v of Object.values(/** @type {object} */ (data.metadata)))
      assert.equal(typeof v, "string");
  }
});

test("skill_size_and_links (V001-4): check:skill-size is clean; every SKILL.md < 500 lines; no ${CLAUDE_ under skills/; the resolve sentence is in all four; a 500-line scratch SKILL.md and a two-segment path fail (REQ-ASK-009, 010)", () => {
  assert.deepEqual(checkSkillSize(root), []);
  for (const skill of SKILL_NAMES) {
    const text = readText(root, "skills", skill, "SKILL.md");
    assert.ok(text.trimEnd().split("\n").length < 500, `${skill}: < 500 lines`);
    assert.ok(
      text.includes(
        "Resolve every `scripts/` and `references/` path in this file against the directory this SKILL.md was loaded from.",
      ),
    );
  }
  for (const rel of walk("skills"))
    assert.ok(!readText(root, rel).includes("${CLAUDE_"), `${rel} must not contain \${CLAUDE_`);
  const long = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-stsui", "SKILL.md");
    writeFileSync(f, readFileSync(f, "utf8") + "\n".repeat(400) + "padding\n");
  });
  try {
    assert.ok(checkSkillSize(long).some((f) => /lines \(must be < 500\)/.test(f)));
  } finally {
    rmSync(long, { recursive: true, force: true });
  }
  const deep = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-stsui", "SKILL.md");
    writeFileSync(
      f,
      readFileSync(f, "utf8") +
        "\nSee `scripts/lib/sdk.mjs` and `references/missing.md` and `${CLAUDE_SKILL_DIR}`.\n",
    );
  });
  try {
    const findings = checkSkillSize(deep);
    assert.ok(
      findings.some((f) => /"scripts\/lib\/sdk.mjs" is 2 directory segments deep/.test(f)),
      findings.join("\n"),
    );
    assert.ok(findings.some((f) => /"references\/missing.md" does not resolve/.test(f)));
    assert.ok(findings.some((f) => /contains \$\{CLAUDE_/.test(f)));
  } finally {
    rmSync(deep, { recursive: true, force: true });
  }
});

test("package_json_contract (V001-7): private, ESM, engines >=22.14, exact @alphafi/* pins and an exact @mysten/sui 2.x, no forbidden specifiers, the eight script names, one top-level @mysten/sui in the lockfile, node_modules/ ignored (REQ-ASK-015, 016)", () => {
  const pkg = JSON.parse(readText(root, "package.json"));
  assert.equal(pkg.name, "alphafi-skills");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=22.14");
  const deps = /** @type {Record<string, string>} */ (pkg.dependencies);
  assert.equal(deps["@alphafi/alphalend-sdk"], "4.1.0");
  assert.equal(deps["@alphafi/alphafi-sdk"], "2.2.0");
  assert.equal(deps["@alphafi/stsui-sdk"], "2.0.3");
  assert.match(deps["@mysten/sui"], /^2\.\d+\.\d+$/);
  const alphafi = Object.keys(deps)
    .filter((d) => d.startsWith("@alphafi/"))
    .sort();
  assert.deepEqual(alphafi, [
    "@alphafi/alphafi-sdk",
    "@alphafi/alphalend-sdk",
    "@alphafi/stsui-sdk",
  ]);
  for (const [name, spec] of Object.entries({ ...deps, ...pkg.devDependencies })) {
    assert.doesNotMatch(
      spec,
      /^(git\+|file:|link:|github:|https?:)/,
      `${name}: forbidden specifier ${spec}`,
    );
    assert.doesNotMatch(name, /mcp/i, `${name}: no *mcp* package`);
    assert.match(spec, /^\d+\.\d+\.\d+/, `${name}: exact pin expected, got ${spec}`);
  }
  for (const s of [
    "test",
    "test:integration",
    "lint",
    "validate:skills",
    "validate:plugin",
    "check:frontmatter",
    "check:skill-size",
    "check:sdk-map",
  ])
    assert.ok(
      typeof pkg.scripts[s] === "string" && !/not yet implemented/.test(pkg.scripts[s]),
      `scripts.${s}`,
    );
  const lock = readText(root, "package-lock.json");
  assert.equal(
    (lock.match(/"node_modules\/@mysten\/sui":/g) ?? []).length,
    1,
    "one top-level @mysten/sui in the lockfile",
  );
  assert.match(readText(root, ".gitignore"), /^node_modules\/$/m);
  assert.match(readText(root, ".gitignore"), /^\.env$/m);
});

// ---------------------------------------------------------------------------
// T51b — content contract (V001-5, V001-6, V001-8, V001-11, V001-12)
// ---------------------------------------------------------------------------

test("mandated_restatements (V001-5): the three §D3.5 lines are verbatim in all four SKILL.md; the setup never-autonomously list has exactly four items incl. --gas-margin; each domain SKILL.md ∩ setup rules sections = exactly the three; a fourth shared sentence fails (REQ-ASK-004, 053, 054, 068)", () => {
  for (const skill of SKILL_NAMES) {
    const body = bodyOf(readText(root, "skills", skill, "SKILL.md"));
    for (const line of RESTATEMENTS)
      assert.ok(body.includes(line), `${skill}: ${line.slice(0, 30)}…`);
  }
  const setup = bodyOf(readText(root, "skills", SETUP_SKILL, "SKILL.md"));
  const safety = sectionOf(setup, "Safety rules");
  const modes = sectionOf(setup, "Execution modes");
  assert.ok(safety && modes);
  const items = [
    ...safety
      .slice(safety.indexOf("An agent must never do any of the following autonomously:"))
      .matchAll(/^\d+\.\s+(.*)$/gm),
  ].map((m) => m[1]);
  assert.equal(items.length, 4);
  assert.ok(items.some((i) => i.includes("`--gas-margin`")));
  const rules = sentencesOf(`${modes}\n\n${safety}`);
  for (const skill of DOMAIN_SKILLS) {
    const shared = [...sentencesOf(bodyOf(readText(root, "skills", skill, "SKILL.md")))]
      .filter((s) => rules.has(s))
      .sort();
    assert.deepEqual(
      shared,
      [...RESTATEMENTS].sort(),
      `${skill}: intersection is exactly the three restatements`,
    );
  }
  const fourth = scratchTree((d) => {
    const f = join(d, "skills", "alphafi-vaults", "SKILL.md");
    // A genuine sentence from the setup skill's Safety rules section, copied verbatim.
    writeFileSync(
      f,
      readFileSync(f, "utf8") +
        "\nGuardrails run in every mode, refuse (never clamp), and report every reason: simulation status; sender outflow bounded by the expected debits plus the gas budget (10 bps on exact legs); any debit from another address; AlphaLend projected health factor below `--min-hf` (default `1.2`) on withdraw/borrow; expected-vs-simulated deviation above `--max-deviation-bps` (stake/unstake 10, vault deposit/withdraw 100); gas budget above `--max-gas` (default `0.1` SUI).\n",
    );
  });
  try {
    const findings = checkSkillSize(fourth);
    assert.ok(
      findings.some((f) => /alphafi-vaults\/SKILL.md: shares a rules sentence/.test(f)),
      findings.join("\n"),
    );
  } finally {
    rmSync(fourth, { recursive: true, force: true });
  }
  const threeItems = scratchTree((d) => {
    const f = join(d, "skills", SETUP_SKILL, "SKILL.md");
    writeFileSync(
      f,
      readFileSync(f, "utf8").replace(
        /^4\. chaining dry-run → execute without the human step\.\n/m,
        "",
      ),
    );
  });
  try {
    assert.ok(
      checkSkillSize(threeItems).some((f) => /never-autonomously list has 3 items/.test(f)),
    );
  } finally {
    rmSync(threeItems, { recursive: true, force: true });
  }
});

test('references_fileset (V001-6): the §D3.4 files exist per skill and nothing else; each domain skill\'s references state the REQ-ASK-019 unit keywords (human units, percent, already divided by 1e18, string, "0" as applicable) (REQ-ASK-005, 018, 019)', () => {
  for (const skill of SKILL_NAMES) {
    const present = readdirSync(join(root, "skills", skill, "references")).sort();
    assert.deepEqual(present, [...REFERENCE_FILES[skill]].sort(), skill);
  }
  const refText = (/** @type {string} */ skill) =>
    REFERENCE_FILES[skill].map((f) => readText(root, "skills", skill, "references", f)).join("\n");
  for (const kw of ["human units", "percent", "already divided by 1e18", "string"])
    assert.ok(refText("alphafi-alphalend").includes(kw), `alphalend: ${kw}`);
  for (const kw of ["human units", "percent", "string"])
    assert.ok(refText("alphafi-vaults").includes(kw), `vaults: ${kw}`);
  for (const kw of ["human units", "percent", "string", '"0"'])
    assert.ok(refText("alphafi-stsui").includes(kw), `stsui: ${kw}`);
  assert.ok(
    readText(root, "skills", "alphafi-alphalend", "references", "units-and-types.md").includes(
      "marketId",
    ),
  );
  const missing = scratchTree((d) =>
    rmSync(join(d, "skills", "alphafi-stsui", "references", "units-and-types.md")),
  );
  try {
    assert.ok(
      checkSkillSize(missing).some((f) =>
        /alphafi-stsui\/references\/: \[.*\] ≠ the §D3.4 set/.test(f),
      ),
    );
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});

test("sdk_map_grep (V001-8): check:sdk-map is clean; grep -ri mcp skills/*/scripts/ is empty; each domain skill imports its own SDK; a scratch stsui script importing @alphafi/alphafi-sdk, and an 'mcp' mention, fail (REQ-ASK-016, 017)", () => {
  assert.deepEqual(checkSdkMap(root), []);
  for (const skill of SKILL_NAMES) {
    for (const rel of walk(join("skills", skill, "scripts")))
      assert.doesNotMatch(readText(root, rel), /mcp/i, rel);
  }
  const leak = scratchTree((d) => {
    writeFileSync(
      join(d, "skills", "alphafi-stsui", "scripts", "leak.mjs"),
      'import "../../alphafi-sui-setup/scripts/lib/root.mjs";\nimport { AlphaFiSDK } from "@alphafi/alphafi-sdk";\nexport const x = AlphaFiSDK; // an MCP mention\n',
    );
  });
  try {
    const findings = checkSdkMap(leak);
    assert.ok(
      findings.some((f) =>
        /leak\.mjs: package "@alphafi\/alphafi-sdk" is not allowed for alphafi-stsui/.test(f),
      ),
      findings.join("\n"),
    );
    assert.ok(findings.some((f) => /leak\.mjs: mentions "mcp"/.test(f)));
  } finally {
    rmSync(leak, { recursive: true, force: true });
  }
  const laundered = scratchTree((d) => {
    writeFileSync(
      join(d, "skills", "alphafi-sui-setup", "scripts", "lib", "laundry.mjs"),
      'export const m = await import("@alphafi/stsui-sdk");\n',
    );
    const f = join(d, "skills", "alphafi-sui-setup", "scripts", "check-env.mjs");
    writeFileSync(f, readFileSync(f, "utf8") + '\nawait import("./lib/laundry.mjs");\n');
  });
  try {
    assert.ok(
      checkSdkMap(laundered).some((f) =>
        /laundry\.mjs: package "@alphafi\/stsui-sdk" is not allowed for alphafi-sui-setup/.test(f),
      ),
    );
  } finally {
    rmSync(laundered, { recursive: true, force: true });
  }
});

/**
 * Runtime `E_*` message templates: every template literal in the three
 * runtime files whose code is one of the README's four, with `${expr}`
 * normalised to `<name>` (the README quotes them in that form).
 * @returns {string[]}
 */
function runtimeTemplates() {
  /** @type {string[]} */
  const out = [];
  const files = ["output.mjs", "root.mjs", "client.mjs"].map((f) =>
    join("skills", SETUP_SKILL, "scripts", "lib", f),
  );
  for (const rel of files) {
    const src = readText(root, rel);
    for (const m of src.matchAll(
      /`((?:E_DEPS_MISSING|E_RPC_NOT_GRPC|E_RPC_UNREACHABLE|E_UPSTREAM): [^`]*)`/g,
    )) {
      out.push(m[1].replace(/\$\{([^}]*)\}/g, (_, expr) => `<${normaliseExpr(expr)}>`));
    }
  }
  return out;
}

/** @param {string} expr */
function normaliseExpr(expr) {
  const e = expr.trim();
  if (/^causeText\(/.test(e)) return "cause";
  return e.split(".").pop() ?? e;
}

test("readme_headings (V001-11): README has every §D7 heading in order, the three install recipes with clone+symlink first, the plugin npm install step, ${CLAUDE_PLUGIN_DATA} only in README, the bech32 key word only in the env-var row, and a troubleshooting entry per error code quoting the runtime message templates diff-equal (REQ-ASK-013, 014, 075; SPEC-ASK-007 §D7)", () => {
  const readme = readText(root, "README.md");
  const headings = [...readme.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  const positions = README_HEADINGS.map((h) => headings.indexOf(h));
  assert.ok(
    positions.every((p) => p >= 0),
    `missing headings: ${README_HEADINGS.filter((_, i) => positions[i] < 0).join(", ")}`,
  );
  for (let i = 1; i < positions.length; i++)
    assert.ok(positions[i] > positions[i - 1], `heading order at ${README_HEADINGS[i]}`);

  const install = sectionOf(readme, "Install") ?? "";
  const recipes = [...install.matchAll(/^### \d\. (.+)$/gm)].map((m) => m[1]);
  assert.equal(recipes.length, 3);
  assert.match(recipes[0], /Clone \+ symlink/);
  assert.match(recipes[1], /npx skills add AlphaFiTech\/alphafi-skills/);
  assert.match(recipes[2], /plugin marketplace/);
  assert.match(install, /ln -s "\$PWD\/skills\/\$s" "<project>\/\.claude\/skills\/\$s"/);
  for (const alt of [".opencode/skills/", ".kilo/skills/", ".agents/skills/", "~/.claude/skills/"])
    assert.ok(install.includes(alt), alt);
  assert.match(install, /\/plugin marketplace add AlphaFiTech\/alphafi-skills/);
  assert.match(install, /\/plugin install alphafi-skills@alphafi-skills/);
  assert.match(install, /npm install/);
  assert.ok(readme.includes("${CLAUDE_PLUGIN_DATA}"), "README carries the optional bootstrap note");

  const prereq = sectionOf(readme, "Prerequisites") ?? "";
  assert.match(prereq, /Node\.js ≥ 22\.14/);
  assert.match(prereq, /testnet best-effort/);
  for (const host of [
    "fullnode.mainnet.sui.io:443",
    "graphql.mainnet.sui.io",
    "api.alphalend.xyz",
    "api.alphafi.xyz",
    "hermes.pyth.network",
    "ws.stsui.com",
  ])
    assert.ok(prereq.includes(host), host);
  const env = sectionOf(readme, "Environment variables") ?? "";
  for (const v of [
    "SUI_NETWORK",
    "SUI_RPC_URL",
    "SUI_GRAPHQL_URL",
    "ALPHAFI_API_URL",
    "SUI_ADDRESS",
    "SUI_PRIVATE_KEY",
    "SUI_RPC_TOKEN",
  ])
    assert.ok(env.includes(`\`${v}\``), v);
  assert.match(env, /gRPC/);
  assert.match(env, /JSON-RPC URLs no longer work on public fullnodes/);
  assert.equal(
    readme.split(KEY_WORD).length - 1,
    1,
    "the bech32 key word appears once (env-var row)",
  );
  const modes = sectionOf(readme, "Execution modes") ?? "";
  for (const m of ["`--dry-run`", "`--emit-tx`", "`--execute`"]) assert.ok(modes.includes(m), m);
  assert.match(modes, /agent.*--emit-tx/s);
  assert.match(modes, /operator/);
  assert.match(sectionOf(readme, "Safety") ?? "", /skills\/alphafi-sui-setup\/SKILL\.md/);
  const matrix = sectionOf(readme, "Support matrix") ?? "";
  for (const h of ["Claude Code", "opencode", "Kilo"]) assert.ok(matrix.includes(h), h);
  assert.match(matrix, /documented-not-verified/);
  const known = sectionOf(readme, "Known dependency issues") ?? "";
  assert.match(known, /grpcUrl/);
  assert.match(known, /alphalend-sdk@3\.1\.1/);
  assert.match(known, /npm ls/);
  assert.equal(
    (
      known.replace(/\s+/g, " ").match(/functional; may be flagged by supply-chain scanners/gi) ??
      []
    ).length,
    3,
  );

  const trouble = sectionOf(readme, "Troubleshooting") ?? "";
  for (const code of README_ERROR_CODES)
    assert.match(trouble, new RegExp(`\\*\\*\`${code}\`\\*\\*`), code);
  const templates = runtimeTemplates();
  assert.ok(templates.length >= 5, `found ${templates.length} runtime templates`);
  for (const t of templates)
    assert.ok(trouble.includes(t), `README troubleshooting must quote: ${t}`);
});

test("sdk_gaps_doc (V001-12): docs/sdk-gaps.md lists all 21 RQ1 ids plus the three implementation-found ids, each with a workaround cell and an issue-link-or-pending cell; G-A7/G-V11 cross-reference the README Known-dependency section (REQ-ASK-080)", () => {
  const doc = readText(root, "docs", "sdk-gaps.md");
  /** @type {Map<string, { sdk: string, gap: string, workaround: string, issue: string }>} */
  const rows = new Map();
  for (const line of doc.split("\n")) {
    if (!/^\| G-[AVS]\d+\s*\|/.test(line)) continue;
    // Split on unescaped pipes (cells may carry `\|`).
    const cells = line
      .replace(/\\\|/g, "\uE000")
      .split("|")
      .slice(1, -1)
      .map((c) => c.replaceAll("\uE000", "|").trim());
    assert.equal(cells.length, 5, `five columns: ${line.slice(0, 40)}`);
    rows.set(cells[0], { sdk: cells[1], gap: cells[2], workaround: cells[3], issue: cells[4] });
  }
  for (const id of [...GAP_IDS_RESEARCH, ...GAP_IDS_IMPLEMENTATION]) {
    const row = rows.get(id);
    assert.ok(row, `${id} row`);
    assert.ok(row.workaround.length > 0, `${id} workaround`);
    assert.ok(
      /^`issue pending`$/.test(row.issue) ||
        /^https?:\/\//.test(row.issue) ||
        /^\[.*\]\(https?:\/\/.*\)$/.test(row.issue),
      `${id} issue cell: ${row.issue}`,
    );
  }
  assert.equal(rows.size, GAP_IDS_RESEARCH.length + GAP_IDS_IMPLEMENTATION.length);
  assert.match(rows.get("G-A7")?.workaround ?? "", /README §Known dependency issues/);
  assert.match(rows.get("G-V11")?.workaround ?? "", /README §Known dependency issues/);
  assert.match(rows.get("G-A8")?.gap ?? "", /getUserPositionCapIds/);
  assert.match(rows.get("G-V12")?.gap ?? "", /snake_case/);
  assert.match(rows.get("G-S4")?.gap ?? "", /getBalances/);
});

// ---------------------------------------------------------------------------
// Plugin manifests (V001-10 offline half) and the validators' negative cases
// ---------------------------------------------------------------------------

test("plugin_validate (V001-10, Q-SPEC-ASK-N): both manifests carry the §D6 fields and validate against the offline schemas with PATH stripped of claude (log names the schema path); plugin.json version equals all four metadata.version; a manifest missing version fails (REQ-ASK-012, 076)", () => {
  /** @type {string[]} */
  const log = [];
  const r = validatePlugin({ root, pathVar: "", log: (m) => log.push(m) });
  assert.equal(r.path, "schema");
  assert.deepEqual(r.findings, []);
  assert.match(log[0], /path=schema/);
  assert.ok(log[0].includes(SCHEMA_DIR));
  const plugin = JSON.parse(readText(root, ".claude-plugin", "plugin.json"));
  const marketplace = JSON.parse(readText(root, ".claude-plugin", "marketplace.json"));
  assert.equal(plugin.name, "alphafi-skills");
  assert.equal(plugin.license, "MIT");
  assert.deepEqual(plugin.author, { name: "AlphaFi" });
  assert.equal(marketplace.name, "alphafi-skills");
  assert.deepEqual(marketplace.owner, { name: "AlphaFi" });
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(marketplace.plugins[0].source, "./");
  const versions = SKILL_NAMES.map(
    (s) =>
      /** @type {any} */ (parseFrontmatter(readText(root, "skills", s, "SKILL.md")).data.metadata)
        .version,
  );
  assert.deepEqual(new Set([plugin.version, ...versions]).size, 1, "five version fields identical");
  assert.equal(plugin.version, JSON.parse(readText(root, "package.json")).version);
  // The README's opening sentence states the same version (review C2, Q-IMPL-ASK-180).
  assert.equal(
    readmeVersion(readText(root, "README.md")),
    plugin.version,
    "README version sentence",
  );
  // Negative: missing version / a stray key / a second plugins entry.
  const schema = JSON.parse(
    readText(root, "test", "helpers", "plugin-schemas", "plugin.schema.json"),
  );
  const noVersion = Object.fromEntries(Object.entries(plugin).filter(([k]) => k !== "version"));
  assert.ok(validateAgainst(noVersion, schema).some((f) => /missing required "version"/.test(f)));
  assert.ok(
    validateAgainst({ ...plugin, extra: 1 }, schema).some((f) =>
      /unexpected property "extra"/.test(f),
    ),
  );
  const mSchema = JSON.parse(
    readText(root, "test", "helpers", "plugin-schemas", "marketplace.schema.json"),
  );
  assert.ok(
    validateAgainst(
      { ...marketplace, plugins: [...marketplace.plugins, ...marketplace.plugins] },
      mSchema,
    ).some((f) => /more than 1 items/.test(f)),
  );
  const drift = scratchTree((d) =>
    writeFileSync(
      join(d, ".claude-plugin", "plugin.json"),
      JSON.stringify({ ...plugin, version: "9.9.9" }),
    ),
  );
  try {
    const rr = validatePlugin({ root: drift, pathVar: "", log: () => {} });
    assert.equal(rr.findings.filter((f) => /≠ plugin.json version "9.9.9"/.test(f)).length, 4);
  } finally {
    rmSync(drift, { recursive: true, force: true });
  }
});

test("validate_skills (V001-3 last clause): the validate:skills check calls skills-ref validate once per skill directory and fails on a rejection (stubbed runner — the offline suite never spawns npx)", () => {
  /** @type {string[][]} */
  const calls = [];
  const ok = validateSkills(root, (args) => {
    calls.push(args);
    return { status: 0, stdout: `Valid skill: ${args[2]}\n`, stderr: "" };
  });
  assert.deepEqual(ok, []);
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.map((c) => c.slice(0, 2)),
    Array(4).fill(["skills-ref", "validate"]),
  );
  const bad = validateSkills(root, (args) => ({
    status: 1,
    stdout: "",
    stderr: `Invalid skill: ${args[2]}: name mismatch`,
  }));
  assert.equal(bad.length, 4);
  assert.match(bad[0], /skills-ref validate failed — .*name mismatch/);
});

// ---------------------------------------------------------------------------
// T51c — safety-posture greps (V007-3, V003-1 docs half, V003-14 grep half, V003-15)
// ---------------------------------------------------------------------------

test("no_signing_in_ci (V007-3): .github/ contains neither SUI_PRIVATE_KEY nor --execute (green on an absent directory until the CI workflow lands) (REQ-ASK-077)", () => {
  if (!existsSync(join(root, ".github"))) return;
  for (const rel of walk(".github")) {
    const text = readText(root, rel);
    assert.ok(!text.includes("SUI_PRIVATE_KEY"), `${rel} mentions SUI_PRIVATE_KEY`);
    assert.ok(!text.includes("--execute"), `${rel} mentions --execute`);
  }
});

test("bech32_key_word_whitelist (V003-1 docs half; SPEC-ASK-007 §D5): docs hit only the env-var sentence; the only source-code occurrences in the whole tree are output.mjs's redaction regex and the gitleaks rule (REQ-ASK-051, 077)", () => {
  /** @type {string[]} */
  const hits = [];
  for (const rel of walk()) {
    if (/\.(png|jpg|lock)$/.test(rel) || rel === "package-lock.json") continue;
    if (readText(root, rel).includes(KEY_WORD)) hits.push(rel);
  }
  const docs = hits.filter((h) =>
    /^(README\.md|skills\/[^/]+\/SKILL\.md|skills\/[^/]+\/references\/.*\.md)$/.test(h),
  );
  for (const rel of docs) {
    const lines = readText(root, rel)
      .split("\n")
      .filter((l) => l.includes(KEY_WORD));
    assert.equal(lines.length, 1, `${rel}: one bech32-key-word line`);
    assert.match(
      lines[0],
      new RegExp("`SUI_PRIVATE_KEY`.*bech32 `" + KEY_WORD + "…`"),
      `${rel}: only the env-var sentence`,
    );
  }
  const source = hits.filter((h) => !docs.includes(h)).sort();
  assert.deepEqual(source, [
    ".gitleaks.toml",
    join("skills", SETUP_SKILL, "scripts", "lib", "output.mjs"),
  ]);
  assert.match(readText(root, ".pre-commit-config.yaml"), /gitleaks/);
  assert.ok(readText(root, ".gitleaks.toml").includes(KEY_WORD + "1[a-z0-9]{50,}"));
});

test("posture_text (V003-15) + address_balance_text grep half (V003-14): the setup skill carries the four-item never-autonomously list; every domain SKILL.md the three restatements; the §D7 sentence is in the setup skill, address-balance.md and each proceeds journey's reference (REQ-ASK-054, 067, 068)", () => {
  const setup = bodyOf(readText(root, "skills", SETUP_SKILL, "SKILL.md"));
  assert.ok(setup.includes("An agent must never do any of the following autonomously:"));
  for (const item of [
    "adding `--yes`",
    "moving a key into arguments, files or transcripts",
    "raising `--min-hf`, `--max-gas`, `--gas-margin` or `--max-deviation-bps` to force a pass",
    "chaining dry-run → execute without the human step",
  ])
    assert.ok(setup.includes(item), item);
  for (const skill of DOMAIN_SKILLS) {
    const body = bodyOf(readText(root, "skills", skill, "SKILL.md"));
    for (const line of RESTATEMENTS) assert.ok(body.includes(line), `${skill}`);
    assert.ok(body.includes(`../${SETUP_SKILL}/SKILL.md`), `${skill}: pointer`);
  }
  const carriers = [
    join("skills", SETUP_SKILL, "SKILL.md"),
    join("skills", SETUP_SKILL, "references", "address-balance.md"),
    join("skills", "alphafi-alphalend", "references", "withdraw.md"),
    join("skills", "alphafi-alphalend", "references", "borrow.md"),
    join("skills", "alphafi-alphalend", "references", "claim-rewards.md"),
    join("skills", "alphafi-vaults", "references", "withdraw.md"),
    join("skills", "alphafi-stsui", "references", "unstake.md"),
  ];
  for (const rel of carriers)
    assert.ok(readText(root, rel).includes(ADDRESS_BALANCE_SENTENCE), `${rel}: §D7 sentence`);
});
