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
  assert.equal(parseArgs(["--emit-tx"], WRITE_SPEC).flags?.mode, "emit-tx");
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

// ---------------------------------------------------------------------------
// V11 cli_contract through the script entry point `runScript` (REQ-ASK-049;
// SPEC-ASK-002 §D6/§D7/§D10; SPEC-ASK-003 §D2.3 redaction).
// ---------------------------------------------------------------------------
import {
  runScript,
  progress,
  redact,
  registerSecret,
  ScriptError as ScriptErrorOut,
} from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { captureOutput, makeClientStub, makeThrowawayEd25519 } from "../helpers/index.mjs";
import { toBase64, toHex } from "@mysten/sui/utils";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";

/** A read script body: two sections + a progress line. */
const readMain = async (/** @type {any} */ rt) => {
  progress(rt.ctx, "fetching positions");
  rt.envelope.sections = {
    positions: { status: "empty", items: [] },
    balance: { status: "ok", amountBase: "10000000", amountHuman: "0.01", symbol: "SUI" },
  };
};

/**
 * @param {string[]} argv
 * @param {(rt: any) => Promise<void>} main
 * @param {Record<string, string>} [envVars]
 */
async function run(argv, main, envVars = {}) {
  const { client } = makeClientStub({ getReferenceGasPrice: { referenceGasPrice: "100" } });
  let constructed = 0;
  return captureOutput(async (cap) => {
    const exitCode = await runScript(READ_SPEC, main, {
      argv,
      envVars,
      stdout: cap.stdout,
      stderr: cap.stderr,
      clientFactory: () => {
        constructed++;
        return client;
      },
    });
    return { exitCode, constructed };
  });
}

test("cli_contract: --help exits 0 with the help text on stdout and no client construction (REQ-ASK-049)", async () => {
  const r = await run(["--help"], async () => assert.fail("main must not run"));
  assert.equal(r.result.exitCode, 0);
  assert.equal(r.result.constructed, 0);
  assert.equal(r.stdout, renderHelp(READ_SPEC));
  assert.equal(r.stderr, "");
});

test("cli_contract: --json output parses and carries every field the human summary shows, in the same order (REQ-ASK-049)", async () => {
  const json = await run(["--json", "--address", "0x1"], readMain);
  assert.equal(json.result.exitCode, 0);
  const envelope = JSON.parse(json.stdout);
  assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.skill, "alphafi-stsui");
  assert.equal(envelope.script, "info.mjs");
  assert.equal(envelope.journey, "R5");
  assert.equal(envelope.network, "mainnet");
  assert.equal(envelope.mode, "read");
  assert.equal(envelope.ok, true);
  assert.equal(envelope.exitCode, 0);
  assert.equal(envelope.sender, "0x" + "0".repeat(63) + "1");
  assert.deepEqual(envelope.sections.positions, { status: "empty", items: [] });
  assert.deepEqual(envelope.warnings, []);
  assert.deepEqual(envelope.errors, []);
  assert.deepEqual(Object.keys(envelope), [
    "schemaVersion",
    "skill",
    "script",
    "journey",
    "network",
    "mode",
    "ok",
    "exitCode",
    "sender",
    "sections",
    "warnings",
    "errors",
  ]);
  // Human rendering: same fields, same order, amounts as `<human> <SYMBOL> (<base> base units)`.
  const human = await run(["--address", "0x1"], readMain);
  assert.equal(human.result.exitCode, 0);
  const idx = (/** @type {string} */ s) => human.stdout.indexOf(s);
  for (const key of [
    "skill",
    "script",
    "journey",
    "network",
    "mode",
    "ok",
    "exitCode",
    "sender",
    "sections",
    "warnings",
    "errors",
  ]) {
    assert.ok(idx(key) >= 0, `human summary lacks ${key}`);
  }
  assert.ok(
    idx("skill") < idx("journey") &&
      idx("journey") < idx("sections") &&
      idx("sections") < idx("errors"),
  );
  assert.match(human.stdout, /0\.01 SUI \(10000000 base units\)/);
  assert.match(human.stdout, /positions: empty/);
  // Progress went to stderr, never stdout.
  assert.match(human.stderr, /… fetching positions/);
  assert.doesNotMatch(human.stdout, /fetching positions/);
  assert.doesNotMatch(json.stdout, /fetching positions/);
});

test("cli_contract: --quiet drops the stderr progress lines and leaves stdout unchanged (REQ-ASK-049)", async () => {
  const loud = await run(["--json", "--address", "0x1"], readMain);
  const quiet = await run(["--json", "--address", "0x1", "--quiet"], readMain);
  assert.match(loud.stderr, /fetching positions/);
  assert.equal(quiet.stderr, "");
  assert.equal(quiet.stdout, loud.stdout);
});

test("cli_contract: a failing script exits non-zero with the error in the envelope; usage errors are exit 2 (REQ-ASK-049)", async () => {
  const guard = await run(["--json"], async () => {
    throw new ScriptErrorOut("E_GUARD_BALANCE", "E_GUARD_BALANCE: amount exceeds balance");
  });
  assert.equal(guard.result.exitCode, 5);
  const env = JSON.parse(guard.stdout);
  assert.equal(env.ok, false);
  assert.equal(env.exitCode, 5);
  assert.deepEqual(env.errors, [
    { code: "E_GUARD_BALANCE", message: "E_GUARD_BALANCE: amount exceeds balance" },
  ]);
  const usage = await run(["--bogus"], readMain);
  assert.equal(usage.result.exitCode, 2);
  assert.match(usage.stdout, /E_USAGE/);
  assert.match(usage.stdout, /unknown flag --bogus/);
  const envErr = await run([], readMain, { SUI_NETWORK: "nope" });
  assert.equal(envErr.result.exitCode, 2);
  // An unexpected non-ScriptError is reported as E_UPSTREAM (exit 4), never a bare stack on stdout.
  const crash = await run(["--json"], async () => {
    throw new TypeError("sdk exploded");
  });
  assert.equal(crash.result.exitCode, 4);
  assert.equal(JSON.parse(crash.stdout).errors[0].code, "E_UPSTREAM");
  assert.match(JSON.parse(crash.stdout).errors[0].cause, /sdk exploded/);
});

test("key_never_surfaced (runtime half): stdout+stderr under a throwaway key contain no key material, even when a script echoes it (REQ-ASK-049, 051)", async () => {
  const key = makeThrowawayEd25519();
  const { secretKey: bytes } = decodeSuiPrivateKey(key.secretKey);
  const b64 = toBase64(bytes);
  const hex = toHex(bytes);
  registerSecret(bytes);
  const leaky = async (/** @type {any} */ rt) => {
    progress(rt.ctx, `loaded ${process.env.SUI_PRIVATE_KEY ?? key.secretKey}`);
    rt.envelope.sections = { debug: { status: "ok", raw: key.secretKey, b64, hex } };
    rt.envelope.warnings.push(`saw ${b64}`);
    throw new ScriptErrorOut("E_GUARD_X", `E_GUARD_X: ${hex}`);
  };
  for (const argv of [["--json"], []]) {
    const r = await run(argv, leaky, { SUI_PRIVATE_KEY: key.secretKey });
    const all = r.stdout + r.stderr;
    assert.equal(all.includes(key.secretKey), false, "bech32 leaked");
    assert.equal(all.includes(b64), false, "base64 leaked");
    assert.equal(all.includes(hex), false, "hex leaked");
    assert.match(all, /\[REDACTED\]/);
  }
  // The regex hook alone catches any bech32 key, registered or not.
  const other = makeThrowawayEd25519();
  assert.equal(redact(`k=${other.secretKey} ok`), "k=[REDACTED] ok");
  assert.equal(redact("nothing to see"), "nothing to see");
});

test("cli_contract (key half, T21): the --help and --json snapshots under a throwaway key in the environment contain no key material and never name the key value (REQ-ASK-049, 051)", async () => {
  const key = makeThrowawayEd25519();
  const { secretKey: bytes } = decodeSuiPrivateKey(key.secretKey);
  const needles = [key.secretKey, toBase64(bytes), toHex(bytes)];
  const help = await run(["--help"], async () => {}, { SUI_PRIVATE_KEY: key.secretKey });
  assert.equal(help.result.exitCode, 0);
  assert.match(help.stdout, /SUI_PRIVATE_KEY/);
  assert.match(help.stdout, /bech32-encoded Sui private key/);
  const json = await run(
    ["--json"],
    async (rt) => {
      rt.envelope.sections = { probe: { status: "ok", hasKey: rt.env.hasKey } };
    },
    { SUI_PRIVATE_KEY: key.secretKey },
  );
  assert.equal(json.result.exitCode, 0);
  assert.equal(JSON.parse(json.stdout).sections.probe.hasKey, true, "presence only");
  for (const n of needles) {
    assert.equal(help.stdout.includes(n), false);
    assert.equal((json.stdout + json.stderr).includes(n), false);
  }
  assert.equal(
    (help.stdout + json.stdout).includes("[REDACTED]"),
    false,
    "nothing needed redacting",
  );
});
