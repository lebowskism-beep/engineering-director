#!/usr/bin/env node
import { constants as fsConstants } from "node:fs";
import { createPublicKey } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  createLocalWorkerKeyMaterial,
  loadLocalWorkerPrivateKey,
} from "../src/sandbox/local-worker-key-store.ts";
import {
  axiomRuntimePublicKeyFingerprint,
  signAxiomRuntimePairingChallenge,
} from "../src/axiom/runtime-pairing.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

function usage() {
  process.stdout.write([
    "Axiom runtime host operator",
    "",
    "  node scripts/axiom-runtime-operator.mjs keygen --path /absolute/path/axiom-runtime.key",
    "  node scripts/axiom-runtime-operator.mjs sign-pairing --key /absolute/path/axiom-runtime.key --challenge-file /absolute/path/pairing-challenge.json",
    "",
    "keygen creates a Linux/WSL2 Ed25519 key using owner-only storage and prints public material only.",
    "Register its keyId and publicKeyPem with the authenticated Axiom operator API.",
    "sign-pairing signs the exact challenge locally. Submit its signature to the authenticated pair endpoint.",
    "No private key is printed, transmitted, or sent to the application server.",
    "",
  ].join("\n"));
}

function parseFlags(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--help" || flag === "-h") return { help: true };
    if (!["--path", "--key", "--challenge-file"].includes(flag) || values.has(flag)) {
      throw new Error(`Unknown or duplicate option: ${flag}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`A value is required for ${flag}.`);
    values.set(flag, value);
    index += 1;
  }
  return { help: false, values };
}

async function readChallengeFile(pathInput) {
  if (!isAbsolute(pathInput)) throw new Error("Challenge file path must be absolute.");
  const path = resolve(pathInput);
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 2 || info.size > 4_096) {
      throw new Error("Pairing challenge file must be a regular file no larger than 4 KiB.");
    }
    const text = await handle.readFile({ encoding: "utf8" });
    if (Buffer.byteLength(text, "utf8") > 4_096) throw new Error("Pairing challenge file exceeds 4 KiB.");
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Pairing challenge JSON must be an object.");
    }
    const allowed = new Set([
      "approvedBySubject", "challenge", "challengeId", "expiresAt", "fingerprintSha256",
      "keyId", "replayed", "runtimeId", "status", "tenantId", "workspaceId",
    ]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
      throw new Error("Pairing challenge JSON contains unsupported fields.");
    }
    if (
      !UUID.test(value.challengeId) || !UUID.test(value.runtimeId) ||
      !UUID.test(value.tenantId) || !UUID.test(value.workspaceId) ||
      typeof value.approvedBySubject !== "string" ||
      value.approvedBySubject.length < 1 || value.approvedBySubject.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(value.approvedBySubject) ||
      typeof value.keyId !== "string" || !KEY_ID.test(value.keyId) ||
      typeof value.challenge !== "string" || !CHALLENGE.test(value.challenge) ||
      (typeof value.expiresAt !== "string" && typeof value.expiresAt !== "number")
    ) {
      throw new Error("Pairing challenge JSON does not match the Axiom runtime challenge contract.");
    }
    if (value.status !== undefined && value.status !== "pending") {
      throw new Error("Pairing challenge is not pending and cannot be signed.");
    }
    const expiresAt = typeof value.expiresAt === "number" ? value.expiresAt : Date.parse(value.expiresAt);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 5 * 60 * 1000) {
      throw new Error("Pairing challenge is expired or outside its five-minute validity window.");
    }
    if (value.fingerprintSha256 !== undefined &&
        (typeof value.fingerprintSha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.fingerprintSha256))) {
      throw new Error("Pairing challenge public-key fingerprint is invalid.");
    }
    return { ...value, expiresAt };
  } finally {
    await handle.close();
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help" || command === "-h") {
    usage();
    return;
  }
  const parsed = parseFlags(args);
  if (parsed.help) {
    usage();
    return;
  }

  if (command === "keygen") {
    if (parsed.values.size !== 1 || !parsed.values.has("--path")) {
      throw new Error("keygen requires exactly --path with an absolute file path.");
    }
    const result = await createLocalWorkerKeyMaterial({ privateKeyPath: parsed.values.get("--path") });
    process.stdout.write(JSON.stringify({
      keyId: result.keyId,
      privateKeyPath: result.privateKeyPath,
      publicKeyPem: result.publicKeyPem,
      fingerprintSha256: axiomRuntimePublicKeyFingerprint(result.publicKeyPem),
    }, null, 2) + "\n");
    return;
  }

  if (command === "sign-pairing") {
    if (parsed.values.size !== 2 || !parsed.values.has("--key") || !parsed.values.has("--challenge-file")) {
      throw new Error("sign-pairing requires exactly --key and --challenge-file.");
    }
    const privateKey = await loadLocalWorkerPrivateKey(parsed.values.get("--key"));
    const challenge = await readChallengeFile(parsed.values.get("--challenge-file"));
    const publicKeyPem = createPublicKey(privateKey)
      .export({ type: "spki", format: "pem" }).toString();
    const fingerprint = axiomRuntimePublicKeyFingerprint(publicKeyPem);
    if (challenge.fingerprintSha256 !== undefined && challenge.fingerprintSha256 !== fingerprint) {
      throw new Error("The selected private key does not match the public key registered for this challenge.");
    }
    const signature = signAxiomRuntimePairingChallenge(challenge, privateKey);
    process.stdout.write(JSON.stringify({ challengeId: challenge.challengeId, signature }, null, 2) + "\n");
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  process.stderr.write(`Axiom runtime operator: ${error instanceof Error ? error.message : "operation failed"}\n`);
  process.exitCode = 1;
});
