// @ts-check
// SPEC-ASK-007 §D1 matrix row `cli.test.mjs`: SPEC-ASK-002 V11 cli_contract
// — `--help` without client construction, `--json` parses, non-zero on a
// failed dry-run, no key material in output (REQ-ASK-049); V1 usage half
// (REQ-ASK-036); SPEC-ASK-003 §D2.2 key-bearing-flag rejection.
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseArgs, renderHelp } from "../../skills/alphafi-sui-setup/scripts/lib/cli.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";

/** @type {import("../../skills/alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
const WRITE_SPEC = {
  skill: "alphafi-stsui",
  script: "stake.mjs",
  journey: "W8",
  kind: "write",
  description: "Stake SUI for stSUI.",
  defaults: { maxDeviationBps: 10 },
};
/** @type {import("../../skills/alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
const READ_SPEC = {
  skill: "alphafi-stsui",
  script: "info.mjs",
  journey: "R5",
  kind: "read",
  description: "Show stSUI info.",
};

/** @param {() => unknown} fn @param {RegExp} [re] @returns {ScriptError} */
function expectUsage(fn, re) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ScriptError, `expected ScriptError, got ${String(e)}`);
    assert.equal(e.code, "E_USAGE");
    assert.equal(e.exitCode, 2);
    if (re) assert.match(e.message, re);
    return e;
  }
  assert.fail("expected a throw");
}

test("mode_exclusivity (usage half): no mode flag ⇒ dry-run; two mode flags ⇒ exit 2 (REQ-ASK-036)", () => {
  const r = parseArgs(["--address", "0x1", "--amount", "0.5"], WRITE_SPEC);
  assert.equal(r.help, false);
  if (r.help) return;
  assert.equal(r.flags.mode, "dry-run");
  assert.equal(
    parseArgs(["--emit-tx"], WRITE_SPEC).help === false &&
      parseArgs(["--emit-tx"], WRITE_SPEC).flags?.mode,
    "emit-tx",
  );
  assert.equal(parseArgs(["--execute"], WRITE_SPEC).flags?.mode, "execute");
  assert.equal(parseArgs(["--dry-run"], WRITE_SPEC).flags?.mode, "dry-run");
  for (const argv of [
    ["--execute", "--emit-tx"],
    ["--emit-tx", "--execute"],
    ["--dry-run", "--execute"],
    ["--dry-run", "--emit-tx", "--execute"],
  ]) {
    expectUsage(
      () => parseArgs(argv, WRITE_SPEC),
      /exactly one of --dry-run, --emit-tx, --execute/,
    );
  }
});

test("cli_contract: --yes and --out require their mode; defaults and validation of the write flags (REQ-ASK-049)", () => {
  expectUsage(() => parseArgs(["--yes"], WRITE_SPEC), /--yes requires --execute/);
  expectUsage(() => parseArgs(["--yes", "--emit-tx"], WRITE_SPEC), /--yes requires --execute/);
  expectUsage(() => parseArgs(["--out", "x.json"], WRITE_SPEC), /--out requires --emit-tx/);
  expectUsage(
    () => parseArgs(["--out", "x.json", "--execute"], WRITE_SPEC),
    /--out requires --emit-tx/,
  );
  const ok = parseArgs(["--execute", "--yes"], WRITE_SPEC);
  assert.equal(ok.flags?.yes, true);
  const out = parseArgs(["--emit-tx", "--out", "x.json"], WRITE_SPEC);
  assert.equal(out.flags?.out, "x.json");

  const d = parseArgs([], WRITE_SPEC).flags;
  assert.ok(d);
  assert.equal(d.minHf, "1.2");
  assert.equal(d.maxGas, "0.1");
  assert.equal(d.gasMargin, 20);
  assert.equal(d.maxDeviationBps, 10);
  assert.equal(d.all, false);
  assert.equal(d.json, false);
  assert.equal(d.quiet, false);
  assert.equal(d.amount, undefined);

  const v = parseArgs(
    [
      "--min-hf",
      "1.5",
      "--max-gas",
      "0.2",
      "--gas-margin",
      "0",
      "--max-deviation-bps=600",
      "--amount",
      "1.25",
      "--all",
    ],
    WRITE_SPEC,
  ).flags;
  assert.ok(v);
  assert.equal(v.minHf, "1.5");
  assert.equal(v.maxGas, "0.2");
  assert.equal(v.gasMargin, 0);
  assert.equal(v.maxDeviationBps, 600);
  assert.equal(v.amount, "1.25");
  assert.equal(v.all, true);

  expectUsage(() => parseArgs(["--gas-margin", "1.5"], WRITE_SPEC), /--gas-margin/);
  expectUsage(() => parseArgs(["--gas-margin", "-1"], WRITE_SPEC), /--gas-margin/);
  expectUsage(() => parseArgs(["--max-gas", "abc"], WRITE_SPEC), /--max-gas/);
  expectUsage(() => parseArgs(["--amount", "-1"], WRITE_SPEC), /--amount/);
  expectUsage(() => parseArgs(["--amount"], WRITE_SPEC), /--amount requires a value/);
  expectUsage(() => parseArgs(["--bogus"], WRITE_SPEC), /unknown flag --bogus/);
  // Write-only flags are unknown to read scripts; a stray positional is an error.
  expectUsage(() => parseArgs(["--execute"], READ_SPEC), /unknown flag --execute/);
  expectUsage(() => parseArgs(["extra"], READ_SPEC), /unexpected argument/);
});

test("key-bearing flags are rejected as E_USAGE whatever their spelling (SPEC-ASK-003 §D2.2, REQ-ASK-051)", () => {
  for (const flag of [
    "--private-key",
    "--key",
    "--KEY=abc",
    "--secret",
    "--api-secret",
    "--mnemonic",
    "--keystore",
    "--keystore-path",
    "--sui-private-key",
  ]) {
    const err = expectUsage(
      () => parseArgs([flag, "value"], WRITE_SPEC),
      /never accept key material/,
    );
    // The rejection names the flag but never echoes its value.
    assert.equal(err.message.includes("value"), false);
    assert.equal(err.message.includes("abc"), false);
  }
});

test("cli_contract: --help renders usage, flags, environment variables, exit codes and every threshold default with no side effects (REQ-ASK-049)", () => {
  const r = parseArgs(["--help", "--execute", "--bogus"], WRITE_SPEC);
  assert.equal(r.help, true);
  if (!r.help) return;
  const text = r.text;
  assert.equal(text, renderHelp(WRITE_SPEC));
  assert.match(text, /Usage: node .*stake\.mjs/);
  for (const needle of [
    "--help",
    "--json",
    "--address",
    "--quiet",
    "--dry-run",
    "--emit-tx",
    "--execute",
    "--out",
    "--yes",
    "--min-hf",
    "1.2",
    "--max-gas",
    "0.1",
    "--gas-margin",
    "20",
    "--max-deviation-bps",
    "10",
    "--amount",
    "--all",
    "SUI_NETWORK",
    "SUI_RPC_URL",
    "SUI_GRAPHQL_URL",
    "ALPHAFI_API_URL",
    "SUI_ADDRESS",
    "SUI_PRIVATE_KEY",
    "gRPC",
    "Exit codes",
    " 0 ",
    " 2 ",
    " 3 ",
    " 4 ",
    " 5 ",
    " 6 ",
    " 7 ",
    " 8 ",
  ]) {
    assert.ok(text.includes(needle), `help lacks ${JSON.stringify(needle)}`);
  }
  // Read scripts: common flags only, no write flags, no key variable prompt beyond the table.
  const rh = renderHelp(READ_SPEC);
  assert.match(rh, /--address/);
  assert.doesNotMatch(rh, /--emit-tx/);
  assert.doesNotMatch(rh, /--min-hf/);
});

test("cli_contract: common flags parse for read scripts; --address value and --quiet/--json booleans (REQ-ASK-049)", () => {
  const r = parseArgs(["--json", "--quiet", "--address=0x2"], READ_SPEC);
  assert.ok(r.flags);
  assert.equal(r.flags.json, true);
  assert.equal(r.flags.quiet, true);
  assert.equal(r.flags.address, "0x2");
  assert.equal(r.flags.mode, "read");
});
