import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, lstat, symlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPublicKey } from "node:crypto";
import { verifyLocalWorkerPairingProof } from "../src/sandbox/local-worker-pairing.ts";

const script = resolve("scripts/local-worker-operator.mjs");

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
  });
}

async function withTempDirectory(work) {
  const directory = await mkdtemp(join(tmpdir(), "axiom-worker-operator-"));
  try { await work(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

if (process.platform !== "linux") {
  process.stdout.write("Local worker operator tests require Linux; skipped.\n");
  process.exit(0);
}

await withTempDirectory(async (directory) => {
  const keyPath = join(directory, "worker.key");
  const generated = run(["keygen", "--path", keyPath]);
  assert.equal(generated.status, 0, generated.stderr);
  const material = JSON.parse(generated.stdout);
  assert.equal(material.privateKeyPath, keyPath);
  assert.match(material.publicKeyFingerprintSha256, /^[0-9a-f]{64}$/);
  assert.match(material.publicKeyPem, /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(generated.stdout, /BEGIN PRIVATE KEY/);
  const keyStat = await lstat(keyPath);
  assert.equal(keyStat.isFile(), true);
  assert.equal(keyStat.mode & 0o777, 0o600);

  const challenge = {
    challengeId: "30000000-0000-4000-8000-000000000003",
    tenantId: "10000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000002",
    actorSubject: "operator-e2e",
    keyId: "e2e-key-id",
    challenge: "A".repeat(43),
    expiresAt: Date.now() + 120_000,
  };
  const challengePath = join(directory, "challenge.json");
  await writeFile(challengePath, JSON.stringify(challenge), { mode: 0o600 });
  const signed = run(["sign-pairing", "--key", keyPath, "--challenge-file", challengePath]);
  assert.equal(signed.status, 0, signed.stderr);
  const proof = JSON.parse(signed.stdout);
  assert.equal(proof.challengeId, challenge.challengeId);
  assert.match(proof.signature, /^[A-Za-z0-9_-]{86}$/);
  assert.equal(
    verifyLocalWorkerPairingProof(challenge, proof.signature, createPublicKey(material.publicKeyPem)),
    true,
  );

  const expiredPath = join(directory, "expired.json");
  await writeFile(expiredPath, JSON.stringify({ ...challenge, expiresAt: Date.now() - 1 }), { mode: 0o600 });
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

process.stdout.write("Local worker operator keygen and pairing-signature tests passed.\n");
