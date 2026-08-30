// @ts-check
// Chunk 8 (T55) — the SPEC-ASK-007 §D1 test-matrix reconciliation and the
// coverage audit (V007-1 unit_offline). Runs the audit module against the
// real tree (zero unassigned rows, every matrix REQ cited) and against
// scratch trees / synthetic lcov reports for the negatives. Offline.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { REPO_ROOT } from "../checks/lib.mjs";
import {
  LIB_MODULES,
  MATRIX,
  RELOCATED,
  auditMatrix,
  lcovFiles,
  reqIdsIn,
  testNames,
} from "../checks/test-name-audit.mjs";

test("matrix_table (V007-1): the audit's MATRIX transcribes the thirteen SPEC-ASK-007 §D1 rows with their REQ sets; LIB_MODULES is the 23 lib modules of SPEC-ASK-002 §D1 + SPEC-ASK-004/005/006 §D1 and every one exists (REQ-ASK-069)", () => {
  assert.equal(MATRIX.length, 13);
  const rows = Object.fromEntries(MATRIX.map((m) => [m.row, m.reqs]));
  assert.deepEqual(rows["units.test.mjs"], ["049", "069"]);
  assert.deepEqual(rows["health-factor.test.mjs"], ["058", "060", "061"]);
  assert.deepEqual(rows["plumbing.test.mjs"], ["027", "029", "035", "041"]);
  assert.deepEqual(rows["guardrails.test.mjs"], ["055", "062", "063", "064", "065", "066"]);
  assert.deepEqual(rows["keys.test.mjs"], ["040", "051", "052"]);
  assert.deepEqual(rows["modes.test.mjs"], [
    "036",
    "037",
    "038",
    "039",
    "040",
    "041",
    "046",
    "047",
    "053",
    "081",
  ]);
  assert.deepEqual(rows["cli.test.mjs"], ["049"]);
  assert.deepEqual(rows["summary.test.mjs"], ["056", "057", "067"]);
  assert.deepEqual(rows["env-and-probe.test.mjs"], ["025", "042", "043", "044", "048", "050"]);
  assert.deepEqual(rows["root-locate.test.mjs"], ["011", "014"]);
  assert.deepEqual(rows["reads-*.test.mjs"], ["020", "021", "022", "023", "024", "025"]);
  assert.deepEqual(rows["writes-*.test.mjs"], [
    "026",
    "027",
    "028",
    "029",
    "030",
    "031",
    "032",
    "033",
    "034",
  ]);
  assert.deepEqual(rows["docs-contract.test.mjs"], [
    ...["002", "003", "004", "005", "006", "007", "008", "009", "010"],
    "013",
    ...["015", "016", "017", "018", "019"],
    "045",
    "054",
    "068",
    "075",
    "080",
  ]);
  assert.equal(LIB_MODULES.length, 23);
  for (const m of LIB_MODULES) assert.ok(existsSync(join(REPO_ROOT, m)), m);
  assert.equal(new Set(LIB_MODULES).size, 23);
});

test("name_parsing (V007-1): testNames extracts the first string of every test()/it() call incl. escaped quotes; reqIdsIn expands `REQ-ASK-021`, abbreviated lists `REQ-ASK-006, 007, 008` and ranges `REQ-ASK-020–025` / `020-025` and stops at prose (REQ-ASK-069)", () => {
  const src = `
    test("alpha (REQ-ASK-001)", () => {});
    test('beta \\'q\\' (REQ-ASK-006, 007, 008, 045)', () => {});
    it(\`gamma (REQ-ASK-020–025; REQ-ASK-030-031)\`, () => {});
    describe("not a test", () => { test("delta REQ-ASK-014: the failure names npm install", () => {}); });
  `;
  const names = testNames(src);
  assert.equal(names.length, 4);
  assert.equal(names[1], "beta 'q' (REQ-ASK-006, 007, 008, 045)");
  assert.deepEqual([...reqIdsIn(names[0])], ["001"]);
  assert.deepEqual([...reqIdsIn(names[1])], ["006", "007", "008", "045"]);
  assert.deepEqual(
    [...reqIdsIn(names[2])],
    ["020", "021", "022", "023", "024", "025", "030", "031"],
  );
  assert.deepEqual([...reqIdsIn(names[3])], ["014"]);
  assert.deepEqual([...reqIdsIn("no ids here")], []);
});

test("matrix_reconciliation (V007-1, Q-PLAN-ASK-H): on the real tree every §D1 row maps to ≥ 1 file in its family (zero unassigned rows), every matrix REQ is cited by ≥ 1 unit-test name, and the only in-family gaps are the two documented relocations (035 → reads-alphalend, 048 → writes-vaults; 027–029 cited in writes-alphalend since T71) (REQ-ASK-069)", () => {
  const { findings, rows, uncited } = auditMatrix();
  assert.deepEqual(findings, []);
  assert.deepEqual(uncited, []);
  assert.ok(
    rows.every((r) => r.files.length >= 1),
    "no unassigned rows",
  );
  assert.deepEqual(rows.find((r) => r.row === "guardrails.test.mjs")?.files, [
    "guardrails-alphalend.test.mjs",
    "guardrails-stsui.test.mjs",
    "guardrails-vaults.test.mjs",
    "guardrails.test.mjs",
  ]);
  const gaps = Object.fromEntries(
    rows.filter((r) => r.missingInFamily.length).map((r) => [r.row, r.missingInFamily]),
  );
  // REQ-ASK-027/028/029 are cited in-family since T71 (writes-alphalend through-script cases).
  assert.deepEqual(gaps, {
    "plumbing.test.mjs": ["035"],
    "env-and-probe.test.mjs": ["048"],
  });
  assert.deepEqual(Object.keys(RELOCATED).sort(), ["035", "048"]);
});

test("matrix_negatives (V007-1): a scratch unit directory missing a family file, or citing no test for a matrix REQ, or whose test names cite a REQ only outside the family and its relocation, fails with a finding naming the row / id (REQ-ASK-069)", () => {
  const root = mkdtempSync(join(tmpdir(), "alphafi-matrix-audit-"));
  const unit = join(root, "test", "unit");
  mkdirSync(unit, { recursive: true });
  try {
    // copy the real suite's names into a scratch tree (names only — no code)
    for (const m of MATRIX) {
      const real = readFileSync(
        join(REPO_ROOT, "test", "unit", m.row.replace("*", "alphalend")),
        "utf8",
      );
      const names = testNames(real).map((n) => `test(${JSON.stringify(n)}, () => {});`);
      writeFileSync(join(unit, m.row.replace("*", "alphalend")), names.join("\n") + "\n");
    }
    for (const domain of ["vaults", "stsui"])
      for (const kind of ["reads", "writes"]) {
        const real = readFileSync(
          join(REPO_ROOT, "test", "unit", `${kind}-${domain}.test.mjs`),
          "utf8",
        );
        writeFileSync(
          join(unit, `${kind}-${domain}.test.mjs`),
          testNames(real)
            .map((n) => `test(${JSON.stringify(n)}, () => {});`)
            .join("\n") + "\n",
        );
      }
    for (const f of ["plumbing.test.mjs", "guardrails.test.mjs"]) {
      // plumbing/guardrails are needed for the relocations; copy their names too
      const real = readFileSync(join(REPO_ROOT, "test", "unit", f), "utf8");
      writeFileSync(
        join(unit, f),
        testNames(real)
          .map((n) => `test(${JSON.stringify(n)}, () => {});`)
          .join("\n") + "\n",
      );
    }
    assert.deepEqual(auditMatrix({ root }).findings, []);

    // 1. a family with no file
    rmSync(join(unit, "units.test.mjs"));
    let r = auditMatrix({ root });
    assert.ok(
      r.findings.some((f) => /matrix row units\.test\.mjs: no test file in its family/.test(f)),
      r.findings.join("\n"),
    );
    // 2. a matrix REQ cited nowhere (058 is cited only by health-factor names)
    rmSync(join(unit, "health-factor.test.mjs"));
    r = auditMatrix({ root });
    assert.ok(
      r.findings.some((f) => /REQ-ASK-058: cited by no unit-test name/.test(f)),
      r.findings.join("\n"),
    );
    assert.deepEqual(r.uncited, ["058"]);
    // 3. cited only outside the family (and no relocation): units back with 069 only,
    //    049 in an unrelated file ⇒ an in-family finding for the units row, no tree-wide one
    writeFileSync(join(unit, "units.test.mjs"), 'test("x (REQ-ASK-069)", () => {});\n');
    writeFileSync(join(unit, "zzz.test.mjs"), 'test("elsewhere (REQ-ASK-049)", () => {});\n');
    r = auditMatrix({ root });
    assert.ok(
      r.findings.some((f) =>
        /matrix row units\.test\.mjs: REQ-ASK-049 is cited by no test name in its family$/.test(f),
      ),
      r.findings.join("\n"),
    );
    assert.ok(
      !r.findings.some((f) => /REQ-ASK-049: cited by no unit-test name/.test(f)),
      "049 is cited tree-wide",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coverage_modules (V007-1): lcovFiles reads SF records relative to the root; an lcov listing all 23 lib modules passes and one missing a module fails naming it (the real report is audited by the CI step, not here — it is being written while this suite runs under test:coverage) (REQ-ASK-069)", () => {
  const full = LIB_MODULES.map((m) => `SF:${join(REPO_ROOT, m)}\nend_of_record`).join("\n") + "\n";
  assert.deepEqual(lcovFiles(full, REPO_ROOT), [...LIB_MODULES]);
  assert.deepEqual(auditMatrix({ lcov: full }).modulesMissing, []);
  const partial = full.replace(
    `SF:${join(REPO_ROOT, "skills/alphafi-vaults/scripts/lib/receipts.mjs")}\n`,
    "",
  );
  const r = auditMatrix({ lcov: partial });
  assert.deepEqual(r.modulesMissing, ["skills/alphafi-vaults/scripts/lib/receipts.mjs"]);
  assert.ok(
    r.findings.some(
      (f) =>
        f === "coverage: skills/alphafi-vaults/scripts/lib/receipts.mjs is not in the lcov report",
    ),
  );
  assert.deepEqual(auditMatrix({ lcov: "" }).modulesMissing.length, 23);
});
