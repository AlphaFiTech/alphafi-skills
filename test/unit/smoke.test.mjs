// @ts-check
// Smoke test — keeps `npm test` green on the bare skeleton and
// pins the root package.json contract (SPEC-ASK-001 §D2) and the fixed
// script names CI and the README rely on (SPEC-ASK-007 §D1, §D4 job 2).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const pkg = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));

test("smoke: test runner executes under node:test", () => {
  assert.equal(1 + 1, 2);
});

test("package.json: root contract fields (SPEC-ASK-001 D2, REQ-ASK-015)", () => {
  assert.equal(pkg.name, "alphafi-skills");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=22.14");
});

test("package.json: exactly the three @alphafi/* SDKs at exact versions (REQ-ASK-015, 016)", () => {
  const alphafi = Object.entries(pkg.dependencies).filter(([name]) => name.startsWith("@alphafi/"));
  assert.deepEqual(alphafi.map(([name]) => name).sort(), [
    "@alphafi/alphafi-sdk",
    "@alphafi/alphalend-sdk",
    "@alphafi/stsui-sdk",
  ]);
  for (const [name, spec] of alphafi) {
    assert.match(spec, /^\d+\.\d+\.\d+$/, `${name} must be an exact pin`);
  }
  assert.match(pkg.dependencies["@mysten/sui"], /^2\.\d+\.\d+$/);
});

test("package.json: no git/file/link specifiers and no *mcp* package (REQ-ASK-016)", () => {
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const [name, spec] of Object.entries(all)) {
    assert.doesNotMatch(spec, /git\+|^file:|^link:|^https?:/, name);
    assert.ok(!name.toLowerCase().includes("mcp"), `${name} is an MCP package`);
  }
});

test("package.json: the eight fixed script names exist and the tooling gates are real (SPEC-ASK-007 D4)", () => {
  const expected = [
    "test",
    "test:integration",
    "lint",
    "validate:skills",
    "validate:plugin",
    "check:frontmatter",
    "check:skill-size",
    "check:sdk-map",
  ];
  for (const name of expected) {
    assert.ok(name in pkg.scripts, `missing script ${name}`);
  }
  assert.match(pkg.scripts.test, /node --test "test\/unit\/\*\*\/\*\.test\.mjs"/);
  assert.match(
    pkg.scripts["test:integration"],
    /node --test "test\/integration\/\*\*\/\*\.test\.mjs"/,
  );
  // lint = eslint + prettier + tsc --noEmit (T3); a placeholder is a failure.
  assert.match(pkg.scripts.lint, /eslint/);
  assert.match(pkg.scripts.lint, /prettier --check/);
  assert.match(pkg.scripts.lint, /tsc --noEmit/);
});
