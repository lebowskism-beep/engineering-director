import { mkdtemp, chmod, lstat, readFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createLocalWorkerKeyMaterial,
  exportLocalWorkerPublicKey,
  loadLocalWorkerPrivateKey,
} from "./local-worker-key-store.js";

const supported = process.platform === "linux";

describe("local worker private key lifecycle", () => {
  it.skipIf(!supported)("creates an owner-only Ed25519 key without exposing private material", async () => {
    const directory = await mkdtemp(join(tmpdir(), "axiom-worker-key-"));
    try {
      await chmod(directory, 0o700);
      const created = await createLocalWorkerKeyMaterial({ privateKeyPath: join(directory, "worker.pem") });
      const file = await lstat(created.privateKeyPath);
      const pem = await readFile(created.privateKeyPath, "utf8");
      expect(file.mode & 0o777).toBe(0o600);
      expect(pem).not.toContain(created.publicKeyPem);
      expect(created.publicKeyFingerprint).toMatch(/^[0-9a-f]{64}$/);
      const loaded = await loadLocalWorkerPrivateKey(created.privateKeyPath);
      expect(loaded.asymmetricKeyType).toBe("ed25519");
      expect(exportLocalWorkerPublicKey(loaded)).toMatchObject({
        publicKeyPem: created.publicKeyPem,
        publicKeyFingerprint: created.publicKeyFingerprint,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(!supported)("never overwrites an existing key file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "axiom-worker-key-"));
    try {
      await chmod(directory, 0o700);
      const path = join(directory, "worker.pem");
      const first = await createLocalWorkerKeyMaterial({ privateKeyPath: path });
      await expect(createLocalWorkerKeyMaterial({ privateKeyPath: path })).rejects.toThrow();
      const loaded = await loadLocalWorkerPrivateKey(path);
      expect(exportLocalWorkerPublicKey(loaded).publicKeyFingerprint).toBe(first.publicKeyFingerprint);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(!supported)("rejects permissive key and directory permissions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "axiom-worker-key-"));
    try {
      await chmod(directory, 0o700);
      const path = join(directory, "worker.pem");
      await createLocalWorkerKeyMaterial({ privateKeyPath: path });
      await chmod(path, 0o644);
      await expect(loadLocalWorkerPrivateKey(path)).rejects.toThrow("owner-only");
      await chmod(path, 0o600);
      await chmod(directory, 0o755);
      await expect(loadLocalWorkerPrivateKey(path)).rejects.toThrow("directory permissions");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(!supported)("rejects a symbolic link instead of following it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "axiom-worker-key-"));
    try {
      await chmod(directory, 0o700);
      const target = join(directory, "target.pem");
      const linkPath = join(directory, "worker.pem");
      await createLocalWorkerKeyMaterial({ privateKeyPath: target });
      await symlink(target, linkPath);
      await expect(loadLocalWorkerPrivateKey(linkPath)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
