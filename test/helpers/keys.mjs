// @ts-check
// Throwaway keypairs for unit tests (SPEC-ASK-007 §D1/§D5): generated fresh
// per call, held in memory only, never written to disk. Used by the key
// custody tests (SPEC-ASK-003 §D2, scheme rejection) and the mocked
// --execute paths. No real key ever enters this tree.
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";

/**
 * @typedef {{ keypair: any, address: string, secretKey: string, scheme: string }} ThrowawayKey
 */

/** @returns {ThrowawayKey} */
export function makeThrowawayEd25519() {
  const keypair = Ed25519Keypair.generate();
  return {
    keypair,
    address: keypair.toSuiAddress(),
    secretKey: keypair.getSecretKey(),
    scheme: keypair.getKeyScheme(),
  };
}

/** Secp256k1 keypair — only ever used to assert that the runtime rejects it. @returns {ThrowawayKey} */
export function makeThrowawaySecp256k1() {
  const keypair = Secp256k1Keypair.generate();
  return {
    keypair,
    address: keypair.toSuiAddress(),
    secretKey: keypair.getSecretKey(),
    scheme: keypair.getKeyScheme(),
  };
}
