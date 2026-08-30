// @ts-check
// Key custody (SPEC-ASK-003 §D2.1, §D2.4, §D3 assertion; SPEC-ASK-002 §D5.3
// step 1, Q-SPEC-ASK-D; REQ-ASK-040, 051, 052). This is the ONLY module
// that reads `SUI_PRIVATE_KEY`. It is called by the `--execute` path
// alone — after the dry-run passed, or, when no `--address`/`SUI_ADDRESS`
// is given, once up front to derive the sender (Q-IMPL-ASK-031) — and
// returns `{ signer, address }` only: never the decoded bytes, never the
// string. Every encoding of the secret is registered with the redaction
// hook at decode time so it can never surface in any output path.
import "./root.mjs";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";

import { ScriptError, registerSecret, usageError } from "./output.mjs";

/**
 * @typedef {{ toSuiAddress: () => string, signTransaction: (bytes: Uint8Array) => Promise<{ bytes: string, signature: string }> }} SignerLike
 * @typedef {{ signer: SignerLike, address: string }} LoadedSigner
 */

/**
 * Read and decode `SUI_PRIVATE_KEY` from the given variables (defaults to
 * `process.env`). Missing/blank or malformed ⇒ exit 2 `E_USAGE` (the value
 * is never echoed); a non-Ed25519 scheme ⇒ exit 2 `E_KEY_SCHEME`.
 * @param {Record<string, string | undefined>} [vars]
 * @returns {LoadedSigner}
 */
export function loadSigner(vars = process.env) {
  const raw = vars.SUI_PRIVATE_KEY;
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") {
    throw usageError(
      "E_USAGE: --execute requires SUI_PRIVATE_KEY in the environment (a bech32-encoded Sui private key); it is never accepted as a flag",
    );
  }
  // Register the string before decoding so even a decode failure path is redacted.
  registerSecret(value);
  let decoded;
  try {
    decoded = decodeSuiPrivateKey(value);
  } catch {
    // No cause: the SDK error would quote the value.
    throw usageError("E_USAGE: SUI_PRIVATE_KEY is not a valid bech32 Sui private key");
  }
  registerSecret(decoded.secretKey);
  if (decoded.scheme !== "ED25519") {
    throw new ScriptError(
      "E_KEY_SCHEME",
      `E_KEY_SCHEME: only Ed25519 keys are supported in --execute; got ${decoded.scheme}`,
    );
  }
  const signer = Ed25519Keypair.fromSecretKey(decoded.secretKey);
  decoded.secretKey.fill(0);
  return { signer, address: signer.toSuiAddress() };
}

/**
 * The signer/sender assertion (SPEC-ASK-003 §D3): the key's address must be
 * the address the transaction was built and simulated for. Runs before any
 * sign call; mismatch ⇒ exit 5 `E_GUARD_SIGNER_MISMATCH`.
 * @param {SignerLike} signer
 * @param {string} address the build/simulate address
 * @returns {string} the address (unchanged) when they match
 */
export function assertSignerMatches(signer, address) {
  const derived = signer.toSuiAddress();
  if (derived !== address) {
    throw new ScriptError(
      "E_GUARD_SIGNER_MISMATCH",
      `E_GUARD_SIGNER_MISMATCH: key address ${derived} ≠ build address ${address}`,
    );
  }
  return address;
}
