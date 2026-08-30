// @ts-check
// SPEC-ASK-007 §D1 matrix row `units.test.mjs`: human ↔ base conversion for
// decimals 6, 8, 9, 18 and the too-many-fractional-digits usage error
// (SPEC-ASK-002 §D1 units.mjs, §D3 amount rule; REQ-ASK-049, REQ-ASK-069).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  toBase,
  toHuman,
  formatAmount,
  parseHumanAmount,
} from "../../skills/alphafi-sui-setup/scripts/lib/units.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";

const CASES = [
  { decimals: 6, human: "1.5", base: "1500000" },
  { decimals: 6, human: "0.000001", base: "1" },
  { decimals: 8, human: "0.12345678", base: "12345678" },
  { decimals: 9, human: "0.01", base: "10000000" },
  { decimals: 9, human: "14.757220", base: "14757220000" },
  { decimals: 18, human: "1", base: "1000000000000000000" },
  { decimals: 18, human: "0.000000000000000001", base: "1" },
  { decimals: 18, human: "123456789.123456789123456789", base: "123456789123456789123456789" },
];

test("units: human → base is exact for decimals 6, 8, 9, 18 (REQ-ASK-049, 069)", () => {
  for (const c of CASES)
    assert.equal(toBase(c.human, c.decimals), c.base, `${c.human}@${c.decimals}`);
  // Leading zeros / trailing zeros / no fractional part.
  assert.equal(toBase("007", 6), "7000000");
  assert.equal(toBase("1.500", 6), "1500000");
  assert.equal(toBase("0", 9), "0");
});

test("units: base → human is exact and trims trailing zeros (REQ-ASK-049, 069)", () => {
  assert.equal(toHuman("1500000", 6), "1.5");
  assert.equal(toHuman("12345678", 8), "0.12345678");
  assert.equal(toHuman("10000000", 9), "0.01");
  assert.equal(toHuman("1000000000000000000", 18), "1");
  assert.equal(toHuman("1", 18), "0.000000000000000001");
  assert.equal(toHuman("0", 9), "0");
  assert.equal(toHuman(24657220n, 9), "0.02465722");
  assert.equal(toHuman("-24657220", 9), "-0.02465722");
  // Round-trip on every case.
  for (const c of CASES)
    assert.equal(toHuman(toBase(c.human, c.decimals), c.decimals), toHuman(c.base, c.decimals));
});

test("units: formatAmount renders `<human> <SYMBOL> (<base> base units)` (SPEC-ASK-002 §D6, REQ-ASK-049)", () => {
  assert.equal(formatAmount("10000000", "SUI", 9), "0.01 SUI (10000000 base units)");
  assert.equal(formatAmount(9642194n, "stSUI", 9), "0.009642194 stSUI (9642194 base units)");
  assert.equal(formatAmount("1500000", "USDC", 6), "1.5 USDC (1500000 base units)");
});

test("units: too many fractional digits is an E_USAGE error naming the coin's decimals (REQ-ASK-049)", () => {
  try {
    parseHumanAmount("0.1234567", { symbol: "USDC", decimals: 6 });
    assert.fail("expected a throw");
  } catch (e) {
    assert.ok(e instanceof ScriptError);
    assert.equal(e.code, "E_USAGE");
    assert.equal(e.exitCode, 2);
    assert.match(e.message, /USDC/);
    assert.match(e.message, /6 decimals/);
    assert.match(e.message, /0\.1234567/);
  }
});

test("units: parseHumanAmount accepts non-negative decimals only and returns human + base (REQ-ASK-049)", () => {
  assert.deepEqual(parseHumanAmount("0.5", { symbol: "SUI", decimals: 9 }), {
    human: "0.5",
    base: "500000000",
  });
  assert.deepEqual(parseHumanAmount("0", { symbol: "SUI", decimals: 9 }), {
    human: "0",
    base: "0",
  });
  for (const bad of ["-1", "abc", "1e3", "", ".", "1.", "0x10", " 1"]) {
    assert.throws(
      () => parseHumanAmount(bad, { symbol: "SUI", decimals: 9 }),
      (/** @type {any} */ e) => e instanceof ScriptError && e.code === "E_USAGE",
      `expected E_USAGE for ${JSON.stringify(bad)}`,
    );
  }
});
