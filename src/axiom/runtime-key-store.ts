import {
  createLocalWorkerKeyMaterial,
  loadLocalWorkerPrivateKey,
} from "../sandbox/local-worker-key-store.js";
import { axiomRuntimePublicKeyFingerprint } from "./runtime-pairing.js";

export interface AxiomRuntimeKeyMaterial {
  keyId: string;
  privateKeyPath: string;
  publicKeyPem: string;
  fingerprintSha256: string;
}

/**
 * Reuses the already-audited Linux/WSL2 owner-only Ed25519 file primitive.
 * This does not reuse a worker identity or any worker database permissions:
 * Axiom runtime IDs, pairing domain, signatures, grants and auth remain separate.
 */
export async function createAxiomRuntimeKeyMaterial(input: {
  privateKeyPath: string;
  keyId?: string;
}): Promise<AxiomRuntimeKeyMaterial> {
  const material = await createLocalWorkerKeyMaterial(input);
  return {
    keyId: material.keyId,
    privateKeyPath: material.privateKeyPath,
    publicKeyPem: material.publicKeyPem,
    fingerprintSha256: axiomRuntimePublicKeyFingerprint(material.publicKeyPem),
  };
}

export async function loadAxiomRuntimePrivateKey(privateKeyPath: string) {
  return loadLocalWorkerPrivateKey(privateKeyPath);
}
