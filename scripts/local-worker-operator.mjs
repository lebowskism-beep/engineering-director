#!/usr/bin/env node
import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { createLocalWorkerKeyMaterial, loadLocalWorkerPrivateKey } from "../src/sandbox/local-worker-key-store.ts";
import { signLocalWorkerPairingChallenge } from "../src/sandbox/local-worker-pairing.ts";

function usage() {
  process.stdout.write([
    "Axiom local worker operator",
    "",
    "  node scripts/local-worker-operator.mjs keygen --path /absolute/path/axiom-worker.key",
    "  node scripts/local-worker-operator.mjs sign-pairing --key /absolute/path/axiom-worker.key --challenge-file ./worker-pairing-challenge.json",
    "",
    "keygen writes an Ed25519 private key with owner-only permissions and prints only public pairing material.",
    "sign-pairing signs a short-lived challenge locally. It does not contact Axiom or transmit the private key.",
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
    if (!info.isFile() || info.size < 2 || info.size > 4096) {
      throw new Error("Pairing challenge file must be a regular file no larger than 4 KiB.");
    }
    const text = await handle.readFile({ encoding: "utf8" });
    if (Buffer.byteLength(text, "utf8") > 4096) throw new Error("Pairing challenge file exceeds 4 KiB.");
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Pairing challenge JSON must be an object.");
    }
    const keys = Object.keys(value).sort().join(",");
    if (keys !== "actorSubject,challenge,challengeId,expiresAt,keyId,tenantId,workspaceId") {
      throw new Error("Pairing challenge JSON has an unexpected shape.");
    }
    if (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now() || value.expiresAt > Date.now() + 5 * 60 * 1000) {
      throw new Error("Pairing challenge is expired or outside its five-minute validity window.");
    }
    return value;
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
      privateKeyPath: result.privateKeyPath,
      keyId: result.keyId,
      publicKeyPem: result.publicKeyPem,
      publicKeyFingerprintSha256: result.publicKeyFingerprint,
    }, null, 2) + "\n");
    return;
  }
  if (command === "sign-pairing") {
    if (parsed.values.size !== 2 || !parsed.values.has("--key") || !parsed.values.has("--challenge-file")) {
      throw new Error("sign-pairing requires exactly --key and --challenge-file.");
    }
    const privateKey = await loadLocalWorkerPrivateKey(parsed.values.get("--key"));
    const challenge = await readChallengeFile(parsed.values.get("--challenge-file"));
    const signature = signLocalWorkerPairingChallenge(challenge, privateKey);
    process.stdout.write(JSON.stringify({ challengeId: challenge.challengeId, signature }, null, 2) + "\n");
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  process.stderr.write(`Axiom worker operator: ${error instanceof Error ? error.message : "operation failed"}\n`);
  process.exitCode = 1;
});
