// @ts-check
// `node test/checks/test-name-audit.mjs [--lcov <file>]` — SPEC-ASK-007 §D1 /
// V007-1 unit_offline audit (REQ-ASK-069), owned by Chunk 8 (T55):
//   1. every §D1 matrix row maps to ≥ 1 file under `test/unit/` under the
//      Q-PLAN-ASK-H file-family reading (`guardrails.test.mjs` ⇔
//      `guardrails*.test.mjs`, `reads-*` / `writes-*` ⇔ the three domains) —
//      zero unassigned rows;
//   2. every REQ-ASK id the matrix cites appears in ≥ 1 unit-test name
//      (names cite ids as `REQ-ASK-021`, abbreviated lists `REQ-ASK-006, 007`
//      and ranges `REQ-ASK-020–025`, the way the RTM does);
//   3. with `--lcov <file>`: the coverage report (`node --test
//      --experimental-test-coverage --test-reporter=lcov`) lists every `lib/`
//      module of SPEC-ASK-002 §D1 and SPEC-ASK-004/005/006 §D1.
// Dependency-free (`node:*` only). Exit 1 on any finding.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, report } from "./lib.mjs";

/** @param {number} a @param {number} b */
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i).padStart(3, "0"));

/**
 * SPEC-ASK-007 §D1 unit test matrix (file → REQs), transcribed verbatim with
 * the Q-PLAN-ASK-H family patterns. `covers` is the row's verification-item
 * text, kept so a reader can compare this table to the spec line by line.
 * @type {ReadonlyArray<{ row: string, family: RegExp, covers: string, reqs: string[] }>}
 */
export const MATRIX = Object.freeze([
  {
    row: "units.test.mjs",
    family: /^units\.test\.mjs$/,
    covers: "human ↔ base for decimals 6, 8, 9, 18; too-many-fractional-digits usage error",
    reqs: ["049", "069"],
  },
  {
    row: "health-factor.test.mjs",
    family: /^health-factor\.test\.mjs$/,
    covers: "SPEC-ASK-003 V6–V8",
    reqs: ["058", "060", "061"],
  },
  {
    row: "plumbing.test.mjs",
    family: /^plumbing\.test\.mjs$/,
    covers: "SPEC-ASK-004 V2, V4, V5, V6",
    reqs: ["027", "029", "035", "041"],
  },
  {
    row: "guardrails.test.mjs",
    family: /^guardrails(-(alphalend|vaults|stsui))?\.test\.mjs$/,
    covers:
      "SPEC-ASK-003 V4, V9–V13 (fixture halves in guardrails.test.mjs, through-script halves in guardrails-<domain>.test.mjs — Q-PLAN-ASK-H)",
    reqs: ["055", ...range(62, 66)],
  },
  {
    row: "keys.test.mjs",
    family: /^keys\.test\.mjs$/,
    covers: "SPEC-ASK-003 V1, V2; SPEC-ASK-002 V5 (scheme)",
    reqs: ["040", "051", "052"],
  },
  {
    row: "modes.test.mjs",
    family: /^modes\.test\.mjs$/,
    covers: "SPEC-ASK-002 V1, V2, V3, V4, V5, V6, V9; SPEC-ASK-003 V3",
    reqs: ["036", "037", "038", "039", "040", "041", "046", "047", "053", "081"],
  },
  {
    row: "cli.test.mjs",
    family: /^cli\.test\.mjs$/,
    covers:
      "SPEC-ASK-002 V11 (--help without client construction, --json parses, non-zero on failed dry-run, no key material in output)",
    reqs: ["049"],
  },
  {
    row: "summary.test.mjs",
    family: /^summary\.test\.mjs$/,
    covers: "SPEC-ASK-003 V5, V14; side-effect codes per journey",
    reqs: ["056", "057", "067"],
  },
  {
    row: "env-and-probe.test.mjs",
    family: /^env-and-probe\.test\.mjs$/,
    covers: "SPEC-ASK-002 V7, V8, V10, V12",
    reqs: ["025", "042", "043", "044", "048", "050"],
  },
  {
    row: "root-locate.test.mjs",
    family: /^root-locate\.test\.mjs$/,
    covers: "SPEC-ASK-001 V9 (symlink + foreign cwd + missing deps)",
    reqs: ["011", "014"],
  },
  {
    row: "reads-*.test.mjs",
    family: /^reads-(alphalend|vaults|stsui)\.test\.mjs$/,
    covers:
      "SPEC-ASK-004 V1–V3, SPEC-ASK-005 V1–V2, SPEC-ASK-006 V1–V2 (incl. the R5 partial-unknown case, Q-SPEC-ASK-Q)",
    reqs: range(20, 25),
  },
  {
    row: "writes-*.test.mjs",
    family: /^writes-(alphalend|vaults|stsui)\.test\.mjs$/,
    covers: "remaining domain verification items",
    reqs: range(26, 34),
  },
  {
    row: "docs-contract.test.mjs",
    family: /^docs-contract\.test\.mjs$/,
    covers:
      "SPEC-ASK-001 V1–V8, V11–V12 (tree, frontmatter, restatements, references keywords, README headings, sdk-gaps)",
    reqs: [...range(2, 10), "013", ...range(15, 19), "045", "054", "068", "075", "080"],
  },
]);

/**
 * Q-PLAN-ASK-H relocations: matrix REQs whose named tests live in a different
 * family than the row that lists them (REQ → the family that holds them and
 * why). Any other in-family gap is a finding.
 * @type {Readonly<Record<string, { family: RegExp, why: string }>>}
 */
export const RELOCATED = Object.freeze({
  "027": {
    family: /^plumbing\.test\.mjs$/,
    why: "SPEC-ASK-004 V5/V6 moved from writes-alphalend to plumbing (Q-PLAN-ASK-H decision 1)",
  },
  "028": {
    family: /^plumbing\.test\.mjs$/,
    why: "SPEC-ASK-004 V5/V6 moved from writes-alphalend to plumbing (Q-PLAN-ASK-H decision 1)",
  },
  "029": {
    family: /^plumbing\.test\.mjs$/,
    why: "SPEC-ASK-004 V5/V6 moved from writes-alphalend to plumbing (Q-PLAN-ASK-H decision 1)",
  },
  "035": {
    family: /^reads-alphalend\.test\.mjs$/,
    why: "SPEC-ASK-004 V2 is shared between plumbing and reads-alphalend; the named test is in reads-alphalend",
  },
  "048": {
    family: /^writes-vaults\.test\.mjs$/,
    why: "the V002-10 cache-bypass instance is domain-owned (writes-vaults cache_clear) per Q-PLAN-ASK-H decision 3",
  },
});

/**
 * Every `scripts/lib/` module named by SPEC-ASK-002 §D1 (setup skill) and
 * SPEC-ASK-004/005/006 §D1 (domain skills) — the coverage summary must list
 * each one (V007-1).
 * @type {readonly string[]}
 */
export const LIB_MODULES = Object.freeze([
  ...[
    "root",
    "env",
    "cli",
    "client",
    "modes",
    "gas",
    "output",
    "units",
    "guardrails",
    "summary",
    "keys",
    "confirm",
  ].map((m) => `skills/alphafi-sui-setup/scripts/lib/${m}.mjs`),
  ...["health-factor", "market-resolve", "position-plumbing", "sdk", "write-runner"].map(
    (m) => `skills/alphafi-alphalend/scripts/lib/${m}.mjs`,
  ),
  ...["pool-resolve", "receipts", "sdk", "write-runner"].map(
    (m) => `skills/alphafi-vaults/scripts/lib/${m}.mjs`,
  ),
  ...["sdk", "write-runner"].map((m) => `skills/alphafi-stsui/scripts/lib/${m}.mjs`),
]);

/**
 * Test names of a `node:test` file: the first string argument of every
 * top-level or nested `test(` / `it(` call. Names are single-line literals
 * in this repo; escaped quotes are honoured.
 * @param {string} source
 * @returns {string[]}
 */
export function testNames(source) {
  const out = [];
  const re = /\b(?:test|it)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const m of source.matchAll(re)) out.push(m[2].replace(/\\(["'`])/g, "$1"));
  return out;
}

/**
 * REQ-ASK ids cited by a test name: `REQ-ASK-021`, abbreviated lists
 * (`REQ-ASK-006, 007, 008`) and ranges (`REQ-ASK-020–025`, `020-025`).
 * @param {string} name
 * @returns {Set<string>}
 */
export function reqIdsIn(name) {
  /** @type {Set<string>} */
  const ids = new Set();
  const re = /REQ-ASK-(\d{3}((?:\s*[,–-]\s*(?:and\s+)?\d{3})*))/g;
  for (const m of name.matchAll(re)) {
    const tokens = m[1].split(/\s*,\s*(?:and\s+)?/);
    for (const t of tokens) {
      const r = t.match(/^(\d{3})\s*[–-]\s*(\d{3})$/);
      if (r) for (const id of range(Number(r[1]), Number(r[2]))) ids.add(id);
      else if (/^\d{3}$/.test(t.trim())) ids.add(t.trim());
    }
  }
  return ids;
}

/**
 * Source files (`SF:` records) of an lcov report, relative to `root` when
 * they are absolute paths under it.
 * @param {string} lcov
 * @param {string} root
 */
export function lcovFiles(lcov, root) {
  const prefix = root.endsWith("/") ? root : root + "/";
  return lcov
    .split("\n")
    .filter((l) => l.startsWith("SF:"))
    .map((l) => l.slice(3).trim())
    .map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f));
}

/**
 * @param {object} [opts]
 * @param {string} [opts.root]
 * @param {string} [opts.unitDir] unit-test directory, relative to root
 * @param {string} [opts.lcov] lcov report text (optional — coverage check skipped when absent)
 * @returns {{ findings: string[], rows: { row: string, files: string[], missingInFamily: string[] }[], uncited: string[], modulesMissing: string[] }}
 */
export function auditMatrix({ root = REPO_ROOT, unitDir = "test/unit", lcov } = {}) {
  /** @type {string[]} */
  const findings = [];
  const dir = join(root, unitDir);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".test.mjs"))
        .sort()
    : [];
  /** @type {Map<string, Set<string>>} file → cited ids */
  const cited = new Map();
  for (const f of files) {
    const ids = new Set();
    for (const name of testNames(readFileSync(join(dir, f), "utf8")))
      for (const id of reqIdsIn(name)) ids.add(id);
    cited.set(f, ids);
  }
  /** @type {Set<string>} */
  const citedAnywhere = new Set([...cited.values()].flatMap((s) => [...s]));

  const rows = MATRIX.map((m) => {
    const members = files.filter((f) => m.family.test(f));
    if (members.length === 0)
      findings.push(`matrix row ${m.row}: no test file in its family under ${unitDir}/`);
    const inFamily = new Set(members.flatMap((f) => [...(cited.get(f) ?? [])]));
    const missingInFamily = m.reqs.filter((r) => !inFamily.has(r));
    for (const r of missingInFamily) {
      const reloc = RELOCATED[r];
      const holders = files.filter((f) => reloc?.family.test(f) && cited.get(f)?.has(r));
      if (!reloc || holders.length === 0)
        findings.push(
          `matrix row ${m.row}: REQ-ASK-${r} is cited by no test name in its family${reloc ? ` nor in its Q-PLAN-ASK-H relocation ${reloc.family}` : ""}`,
        );
    }
    return { row: m.row, files: members, missingInFamily };
  });

  const matrixReqs = [...new Set(MATRIX.flatMap((m) => m.reqs))].sort();
  const uncited = matrixReqs.filter((r) => !citedAnywhere.has(r));
  for (const r of uncited)
    findings.push(`REQ-ASK-${r}: cited by no unit-test name (matrix requires ≥ 1)`);

  /** @type {string[]} */
  let modulesMissing = [];
  if (lcov !== undefined) {
    const seen = new Set(lcovFiles(lcov, root));
    modulesMissing = LIB_MODULES.filter((m) => !seen.has(m));
    for (const m of modulesMissing) findings.push(`coverage: ${m} is not in the lcov report`);
  }
  return { findings, rows, uncited, modulesMissing };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--lcov");
  const lcovPath = i >= 0 ? process.argv[i + 1] : undefined;
  if (i >= 0 && (!lcovPath || !existsSync(lcovPath))) {
    process.stderr.write(`test-name-audit: --lcov ${lcovPath ?? "<missing>"} not found\n`);
    process.exit(1);
  }
  const lcov = lcovPath ? readFileSync(lcovPath, "utf8") : undefined;
  const { findings, rows, modulesMissing } = auditMatrix({ lcov });
  for (const r of rows)
    process.stderr.write(
      `  ${r.row.padEnd(24)} → ${r.files.join(", ") || "(none)"}${r.missingInFamily.length ? `  [not cited in-family: ${r.missingInFamily.join(", ")}]` : ""}\n`,
    );
  if (lcov !== undefined)
    process.stderr.write(
      `  coverage: ${LIB_MODULES.length - modulesMissing.length}/${LIB_MODULES.length} lib modules listed\n`,
    );
  process.exitCode = report("test-name-audit", findings);
}
