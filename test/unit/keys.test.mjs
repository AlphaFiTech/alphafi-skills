// @ts-check
// SPEC-ASK-007 §D1 matrix row `keys.test.mjs`: SPEC-ASK-003 V1
// key_never_surfaced (runtime half, T21), V2 signer_mismatch; SPEC-ASK-002
// V5 execute_order (scheme half) (REQ-ASK-040, 051, 052). Every key here is
// a throwaway generated in memory by test/helpers/keys.mjs; nothing ever
// touches the network or disk.
import { test } from "node:test";
import assert from "node:assert/strict";

import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { toBase64, toHex } from "@mysten/sui/utils";
import { verifyTransactionSignature } from "@mysten/sui/verify";

import {
  assertSignerMatches,
  loadSigner,
} from "../../skills/alphafi-sui-setup/scripts/lib/keys.mjs";
import { ScriptError, redact } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { makeThrowawayEd25519, makeThrowawaySecp256k1 } from "../helpers/index.mjs";

/** @param {() => unknown} fn @returns {ScriptError} */
function expectScriptError(fn) {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ScriptError, `expected ScriptError, got ${String(e)}`);
    return e;
  }
  assert.fail("expected a throw");
}

test("execute_order (scheme half): an Ed25519 throwaway key decodes to { signer, address } and signs fixture bytes to a valid signature (REQ-ASK-040)", async () => {
  const key = makeThrowawayEd25519();
  const loaded = loadSigner({ SUI_PRIVATE_KEY: key.secretKey });
  assert.deepEqual(Object.keys(loaded).sort(), ["address", "signer"], "never the bytes or string");
  assert.equal(loaded.address, key.address);
  assert.equal(loaded.signer.toSuiAddress(), key.address);
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const { signature } = await loaded.signer.signTransaction(bytes);
  const pk = await verifyTransactionSignature(bytes, signature);
  assert.equal(pk.toSuiAddress(), key.address, "signature verifies for the derived address");
});

test("execute_order (scheme half): a Secp256k1 throwaway key ⇒ exit 2 E_KEY_SCHEME naming the scheme, no signer (REQ-ASK-040)", () => {
  const key = makeThrowawaySecp256k1();
  const e = expectScriptError(() => loadSigner({ SUI_PRIVATE_KEY: key.secretKey }));
  assert.equal(e.code, "E_KEY_SCHEME");
  assert.equal(e.exitCode, 2);
  assert.match(e.message, /only Ed25519 keys are supported in --execute; got Secp256k1/);
  assert.equal(e.message.includes(key.secretKey), false);
});

test("signer_mismatch: key for address A with build address B ⇒ exit 5 E_GUARD_SIGNER_MISMATCH naming both addresses (REQ-ASK-052)", () => {
  const a = makeThrowawayEd25519();
  const b = makeThrowawayEd25519();
  const { signer } = loadSigner({ SUI_PRIVATE_KEY: a.secretKey });
  const e = expectScriptError(() => assertSignerMatches(signer, b.address));
  assert.equal(e.code, "E_GUARD_SIGNER_MISMATCH");
  assert.equal(e.exitCode, 5);
  assert.equal(
    e.message,
    `E_GUARD_SIGNER_MISMATCH: key address ${a.address} ≠ build address ${b.address}`,
  );
  // The matching address passes and returns the address.
  assert.equal(assertSignerMatches(signer, a.address), a.address);
});

test("keys.mjs reads only SUI_PRIVATE_KEY; a missing or malformed value ⇒ exit 2 E_USAGE that never echoes the value (REQ-ASK-051)", () => {
  /** @type {string[]} */
  const accessed = [];
  const key = makeThrowawayEd25519();
  const env = new Proxy(
    { SUI_PRIVATE_KEY: key.secretKey, SUI_ADDRESS: "0x1", OTHER: "x" },
    {
      get(target, prop) {
        if (typeof prop === "string") accessed.push(prop);
        return Reflect.get(target, prop);
      },
    },
  );
  loadSigner(env);
  assert.deepEqual([...new Set(accessed)], ["SUI_PRIVATE_KEY"]);

  const missing = expectScriptError(() => loadSigner({}));
  assert.equal(missing.code, "E_USAGE");
  assert.equal(missing.exitCode, 2);
  assert.match(missing.message, /SUI_PRIVATE_KEY/);
  const blank = expectScriptError(() => loadSigner({ SUI_PRIVATE_KEY: "   " }));
  assert.equal(blank.code, "E_USAGE");

  const bad = expectScriptError(() => loadSigner({ SUI_PRIVATE_KEY: "hunter2-not-a-key" }));
  assert.equal(bad.code, "E_USAGE");
  assert.equal(bad.exitCode, 2);
  assert.match(bad.message, /not a valid bech32 Sui private key/);
  assert.equal(bad.message.includes("hunter2"), false, "the value is never echoed");
  assert.equal(bad.cause, undefined, "no cause carries the value either");
});

test("key_never_surfaced: decoding registers the bech32 string and the secret's base64/hex with the redaction hook (REQ-ASK-051)", () => {
  const key = makeThrowawayEd25519();
  const { secretKey } = decodeSuiPrivateKey(key.secretKey);
  loadSigner({ SUI_PRIVATE_KEY: key.secretKey });
  assert.equal(redact(`k=${key.secretKey}`), "k=[REDACTED]");
  assert.equal(redact(`b=${toBase64(secretKey)}`), "b=[REDACTED]");
  assert.equal(redact(`h=${toHex(secretKey)}`), "h=[REDACTED]");
  assert.equal(redact(`h=0x${toHex(secretKey)}`), "h=[REDACTED]");
});

// ---------------------------------------------------------------------------
// V003-1 key_never_surfaced — full path (T21; REQ-ASK-049, 051): a throwaway
// Ed25519 key in the environment; on success and on every failure path the
// concatenated stdout + stderr + emitted files + recorded error messages
// contain neither the bech32 string nor the secret's base64/hex.
// ---------------------------------------------------------------------------
import { loadFixture } from "../helpers/index.mjs";
import { SUI, makeJourney, makeTxStub, runSyntheticWrite, withChange } from "./write-harness.mjs";

test("key_never_surfaced (full path): success, usage, simulation failure, guardrail refusal, confirmation refusal and execution failure — no key material anywhere, and key-bearing flags are rejected (REQ-ASK-051)", async () => {
  const key = makeThrowawayEd25519();
  const { secretKey } = decodeSuiPrivateKey(key.secretKey);
  const needles = [key.secretKey, toBase64(secretKey), toHex(secretKey)];
  const ok = withChange(await loadFixture("simulation-14657220.json"), SUI, "-24657220", {
    address: key.address,
  });
  const failed = await loadFixture("simulation-failed.json");
  const overflow = withChange(ok, SUI, "-99999999999", { address: key.address });
  const execOk = {
    $kind: "Transaction",
    Transaction: {
      digest: "OkDigest" + "1".repeat(36),
      effects: { status: { success: true }, gasUsed: ok.gas.gasUsed },
      balanceChanges: [],
    },
  };
  const execFailed = {
    $kind: "FailedTransaction",
    FailedTransaction: {
      digest: "FailDigest" + "1".repeat(34),
      effects: {
        status: { success: false, error: { message: "MoveAbort(x, 7)" } },
        gasUsed: ok.gas.gasUsed,
      },
      balanceChanges: [],
    },
  };
  /** @type {{ name: string, argv: string[], simulation?: unknown, execution?: unknown, exit: number, tty?: { isTTY: boolean, answers: string[] } }[]} */
  const paths = [
    {
      name: "success (execute --yes)",
      argv: ["--amount", "0.01", "--execute", "--yes"],
      simulation: ok,
      execution: execOk,
      exit: 0,
    },
    {
      name: "success (execute, prompt yes)",
      argv: ["--amount", "0.01", "--execute"],
      simulation: ok,
      execution: execOk,
      exit: 0,
      tty: { isTTY: true, answers: ["yes"] },
    },
    { name: "success (dry-run)", argv: ["--amount", "0.01"], simulation: ok, exit: 0 },
    { name: "success (emit-tx)", argv: ["--amount", "0.01", "--emit-tx"], simulation: ok, exit: 0 },
    { name: "usage", argv: ["--amount", "0.01", "--execute", "--emit-tx"], exit: 2 },
    {
      name: "usage (bad amount)",
      argv: ["--amount", "0.1234567891", "--execute", "--yes"],
      exit: 2,
    },
    {
      name: "simulation failure",
      argv: ["--amount", "0.01", "--execute", "--yes"],
      simulation: failed,
      exit: 6,
    },
    {
      name: "guardrail refusal",
      argv: ["--amount", "0.01", "--execute", "--yes"],
      simulation: overflow,
      exit: 5,
    },
    {
      name: "confirmation required",
      argv: ["--amount", "0.01", "--execute"],
      simulation: ok,
      exit: 7,
    },
    {
      name: "execution failure",
      argv: ["--amount", "0.01", "--execute", "--yes"],
      simulation: ok,
      execution: execFailed,
      exit: 8,
    },
  ];
  for (const p of paths) {
    for (const json of [["--json"], []]) {
      const { tx } = makeTxStub();
      const r = await runSyntheticWrite([...json, ...p.argv], {
        journey: makeJourney(tx),
        simulation: p.simulation,
        execution: p.execution,
        envVars: { SUI_PRIVATE_KEY: key.secretKey, SUI_ADDRESS: key.address },
        tty: p.tty,
      });
      assert.equal(r.exitCode, p.exit, `${p.name} ${json.join("")}: ${r.stdout}`);
      const everything = [
        r.stdout,
        r.stderr,
        ...Object.values(r.fileContents),
        JSON.stringify(r.envelope?.errors ?? []),
      ].join("\n");
      for (const n of needles) {
        assert.equal(
          everything.includes(n),
          false,
          `${p.name} ${json.join("")}: key material leaked`,
        );
      }
      assert.ok(everything.length > 0);
      // Only the derived address ever appears (a usage error may stop before the sender is resolved).
      if (r.envelope?.sender !== undefined) assert.equal(r.envelope.sender, key.address);
    }
  }
  // No script accepts key material as a flag (SPEC-ASK-003 §D2.2), whatever the spelling.
  for (const flag of [
    "--private-key",
    "--key",
    "--secret",
    "--mnemonic",
    "--keystore",
    "--sui-private-key",
  ]) {
    const { tx } = makeTxStub();
    const r = await runSyntheticWrite(["--json", flag, key.secretKey, "--execute", "--yes"], {
      journey: makeJourney(tx),
      envVars: { SUI_ADDRESS: key.address },
    });
    assert.equal(r.exitCode, 2, flag);
    assert.match(r.envelope.errors[0].message, /never accept key material/);
    assert.equal((r.stdout + r.stderr).includes(key.secretKey), false, `${flag}: value echoed`);
    assert.equal(r.calls.length, 0);
  }
});
