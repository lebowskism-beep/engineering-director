import {
  constants as fsConstants,
  type FileHandle,
} from "node:fs";
import { mkdir, lstat, open, link, unlink } from "node:fs/promises";
import {
  createPrivateKey,
  createPublicKey,
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { localWorkerPublicKeyFingerprint } from "./local-worker-pairing.js";

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_PRIVATE_KEY_BYTES = 16 * 1024;

export interface LocalWorkerKeyMaterial {
  keyId: string;
  privateKeyPath: string;
  publicKeyPem: string;
  publicKeyFingerprint: string;
}

function requireSupportedPlatform(): void {
  // Node's mode bits do not provide a reliable Windows ACL guarantee.
  // Fail closed until a Windows ACL-specific implementation is available.
  if (process.platform !== "linux" || typeof fsConstants.O_NOFOLLOW !== "number") {
    throw new Error("Secure local worker key storage currently requires Linux with O_NOFOLLOW support (including WSL2).");
  }
}

function validateKeyId(keyId: string): void {
  if (!KEY_ID_PATTERN.test(keyId)) throw new Error("Local worker key identifier is invalid.");
}

async function requirePrivateDirectory(directory: string, create: boolean): Promise<void> {
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory) {
    throw new Error("Local worker key directory must be a real directory, not a symbolic link.");
  }
  if ((info.mode & 0o077) !== 0 || (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("Local worker key directory permissions must be owner-only (0700).");
  }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(directory, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
    await handle.sync();
  } finally {
    await handle?.close();
  }
}

/**
 * Creates an Ed25519 worker key without overwriting an existing identity.
 * Private material is written atomically with owner-only permissions and is
 * never returned from this API.
 */
export async function createLocalWorkerKeyMaterial(input: {
  privateKeyPath: string;
  keyId?: string;
}): Promise<LocalWorkerKeyMaterial> {
  requireSupportedPlatform();
  if (!isAbsolute(input.privateKeyPath)) throw new Error("Local worker key path must be absolute.");
  const privateKeyPath = resolve(input.privateKeyPath);
  const directory = dirname(privateKeyPath);
  await requirePrivateDirectory(directory, true);

  const keyId = input.keyId ?? randomBytes(18).toString("base64url");
  validateKeyId(keyId);
  const pair = generateKeyPairSync("ed25519");
  const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const temporaryPath = resolve(directory, `.worker-key-${randomUUID()}.tmp`);
  let handle: FileHandle | undefined;
  let linked = false;
  try {
    handle = await open(
      temporaryPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(privatePem, { encoding: "utf8" });
    await handle.sync();
    await handle.close();
    handle = undefined;
    // link() is atomic and fails if the destination already exists.
    await link(temporaryPath, privateKeyPath);
    linked = true;
    await unlink(temporaryPath);
    await syncDirectory(directory);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    if (linked) await unlink(privateKeyPath).catch(() => undefined);
    throw error;
  }

  return {
    keyId,
    privateKeyPath,
    publicKeyPem,
    publicKeyFingerprint: localWorkerPublicKeyFingerprint(publicKeyPem),
  };
}

/**
 * Opens a paired worker key without following symlinks, checks owner-only
 * permissions, and verifies that it is an Ed25519 private key.
 */
export async function loadLocalWorkerPrivateKey(privateKeyPathInput: string) {
  requireSupportedPlatform();
  if (!isAbsolute(privateKeyPathInput)) throw new Error("Local worker key path must be absolute.");
  const privateKeyPath = resolve(privateKeyPathInput);
  const directory = dirname(privateKeyPath);
  await requirePrivateDirectory(directory, false);

  const before = await lstat(privateKeyPath);
  if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > MAX_PRIVATE_KEY_BYTES ||\n      (typeof process.getuid === "function" && before.uid !== process.getuid())) {
    throw new Error("Local worker private key file is invalid.");
  }
  if ((before.mode & 0o077) !== 0) {
    throw new Error("Local worker private key permissions must be owner-only (0600).");
  }

  const handle = await open(privateKeyPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||\n        (typeof process.getuid === "function" && opened.uid !== process.getuid()) ||
        (opened.mode & 0o077) !== 0 || opened.size !== before.size) {
      throw new Error("Local worker private key changed while it was being opened.");
    }
    const pem = await handle.readFile({ encoding: "utf8" });
    if (Buffer.byteLength(pem, "utf8") > MAX_PRIVATE_KEY_BYTES) {
      throw new Error("Local worker private key file exceeds its size limit.");
    }
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("Local worker private key must use Ed25519.");
    }
    return privateKey;
  } finally {
    await handle.close();
  }
}

export function exportLocalWorkerPublicKey(privateKey: ReturnType<typeof createPrivateKey>): {
  publicKeyPem: string;
  publicKeyFingerprint: string;
} {
  const publicKeyPem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
  const fingerprint = createHash("sha256").update(publicKeyPem, "utf8").digest("hex");
  return { publicKeyPem, publicKeyFingerprint: fingerprint };
}

