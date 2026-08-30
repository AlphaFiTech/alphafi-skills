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
