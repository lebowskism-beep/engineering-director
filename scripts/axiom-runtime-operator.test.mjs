import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, lstat, symlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPublicKey } from "node:crypto";
import { verifyAxiomRuntimePairingProof } from "../src/axiom/runtime-pairing.ts";

const script = resolve("scripts/axiom-runtime-operator.mjs");

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
  });
}

async function withTempDirectory(work) {
  const directory = await mkdtemp(join(tmpdir(), "axiom-runtime-operator-"));
  try { await work(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

if (process.platform !== "linux") {
  process.stdout.write("Axiom runtime operator tests require Linux; skipped.\n");
  process.exit(0);
}

await withTempDirectory(async (directory) => {
  const keyPath = join(directory, "runtime.key");
  const generated = run(["keygen", "--path", keyPath]);
  assert.equal(generated.status, 0, generated.stderr);
  const material = JSON.parse(generated.stdout);
  assert.match(material.keyId, /^[A-Za-z0-9_-]{1,128}$/);
  assert.equal(material.privateKeyPath, keyPath);
  assert.match(material.fingerprintSha256, /^[0-9a-f]{64}$/);
  assert.match(material.publicKeyPem, /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(generated.stdout, /BEGIN PRIVATE KEY/);
  assert.equal((await lstat(keyPath)).mode & 0o777, 0o600);

  const challenge = {
    challengeId: "30000000-0000-4000-8000-000000000003",
    runtimeId: "40000000-0000-4000-8000-000000000004",
    tenantId: "10000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000002",
    approvedBySubject: "verified-operator",
    keyId: material.keyId,
    status: "pending",
    challenge: Buffer.alloc(32, 0x42).toString("base64url"),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
    fingerprintSha256: material.fingerprintSha256,
  };
  const challengePath = join(directory, "pairing-challenge.json");
  await writeFile(challengePath, JSON.stringify(challenge), { mode: 0o600 });

  const signed = run(["sign-pairing", "--key", keyPath, "--challenge-file", challengePath]);
  assert.equal(signed.status, 0, signed.stderr);
  const proof = JSON.parse(signed.stdout);
  assert.equal(proof.challengeId, challenge.challengeId);
  assert.match(proof.signature, /^[A-Za-z0-9_-]{86}$/);
  assert.equal(
    verifyAxiomRuntimePairingProof(
      { ...challenge, expiresAt: Date.parse(challenge.expiresAt) },
      proof.signature,
      createPublicKey(material.publicKeyPem),
    ),
    true,
  );

  const secondKeyPath = join(directory, "second-runtime.key");
  const secondKey = run(["keygen", "--path", secondKeyPath]);
  assert.equal(secondKey.status, 0, secondKey.stderr);
  const mismatched = run(["sign-pairing", "--key", secondKeyPath, "--challenge-file", challengePath]);
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /does not match/i);

  const consumedPath = join(directory, "consumed.json");
  await writeFile(consumedPath, JSON.stringify({ ...challenge, status: "consumed" }), { mode: 0o600 });
  const consumed = run(["sign-pairing", "--key", keyPath, "--challenge-file", consumedPath]);
  assert.notEqual(consumed.status, 0);
  assert.match(consumed.stderr, /not pending/i);

  const wrongFingerprintPath = join(directory, "wrong-fingerprint.json");
  await writeFile(wrongFingerprintPath, JSON.stringify({ ...challenge, fingerprintSha256: "0".repeat(64) }), { mode: 0o600 });
  const wrongFingerprint = run(["sign-pairing", "--key", keyPath, "--challenge-file", wrongFingerprintPath]);
  assert.notEqual(wrongFingerprint.status, 0);
  assert.match(wrongFingerprint.stderr, /does not match/i);

  const unknownFieldPath = join(directory, "unknown-field.json");
  await writeFile(unknownFieldPath, JSON.stringify({ ...challenge, shellAccess: true }), { mode: 0o600 });
  const unknownField = run(["sign-pairing", "--key", keyPath, "--challenge-file", unknownFieldPath]);
  assert.notEqual(unknownField.status, 0);
  assert.match(unknownField.stderr, /unsupported fields/i);

  const relativePath = run(["sign-pairing", "--key", keyPath, "--challenge-file", "relative-challenge.json"]);
  assert.notEqual(relativePath.status, 0);
  assert.match(relativePath.stderr, /absolute/i);

  const expiredPath = join(directory, "expired.json");
  await writeFile(expiredPath, JSON.stringify({ ...challenge, expiresAt: new Date(Date.now() - 1).toISOString() }), { mode: 0o600 });
  const expired = run(["sign-pairing", "--key", keyPath, "--challenge-file", expiredPath]);
  assert.notEqual(expired.status, 0);
  assert.match(expired.stderr, /expired|validity window/i);

  const symlinkPath = join(directory, "challenge-link.json");
  await symlink(challengePath, symlinkPath);
  const symlinkResult = run(["sign-pairing", "--key", keyPath, "--challenge-file", symlinkPath]);
  assert.notEqual(symlinkResult.status, 0);

  const overwrite = run(["keygen", "--path", keyPath]);
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /exist|EEXIST/i);
});

process.stdout.write("Axiom runtime keygen and pairing-signature tests passed.\n");
