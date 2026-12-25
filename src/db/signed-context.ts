import { createHmac, randomUUID } from "node:crypto";

export type DatabaseIdentityContext =
  | { kind: "subject"; userSubject: string }
  | { kind: "bootstrap"; userSubject: string }
  | {
      kind: "tenant";
      userSubject: string;
      tenantId: string;
      workspaceId?: string;
    }
  | {
      kind: "service";
      service: "sprites-termination-reconciler";
    };

export interface SignedDatabaseContext {
  payload: string;
  signature: string;
}

interface SigningOptions {
  env?: Record<string, string | undefined>;
  nowSeconds?: number;
}

const CONTEXT_AUDIENCE = "engineering-director-db";
const CONTEXT_LIFETIME_SECONDS = 180;
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUBJECT_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function readKeyring(env: Record<string, string | undefined>): {
  activeKeyId: string;
  keys: Map<string, Buffer>;
} {
  const activeKeyId = env.DATABASE_CONTEXT_ACTIVE_KEY_ID;
  const encodedKeyring = env.DATABASE_CONTEXT_SIGNING_KEYS;
  if (!activeKeyId || !encodedKeyring) {
    throw new Error("Database context signing is not configured.");
  }
  if (!KEY_ID_PATTERN.test(activeKeyId)) {
    throw new Error("Database context signing configuration is invalid.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(encodedKeyring);
  } catch {
    throw new Error("Database context signing configuration is invalid.");
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new Error("Database context signing configuration is invalid.");
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length < 1 || entries.length > 2) {
    throw new Error("Database context signing configuration is invalid.");
  }

  const keys = new Map<string, Buffer>();
  for (const [keyId, encodedKey] of entries) {
    if (
      !KEY_ID_PATTERN.test(keyId) ||
      typeof encodedKey !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(encodedKey)
    ) {
      throw new Error("Database context signing configuration is invalid.");
    }
    const key = Buffer.from(encodedKey, "base64url");
    if (
      encodedKey.length < 43 ||
      encodedKey.length > 86 ||
      key.byteLength < 32 ||
      key.toString("base64url") !== encodedKey
    ) {
      throw new Error("Database context signing configuration is invalid.");
    }
    keys.set(keyId, key);
  }

  if (!keys.has(activeKeyId)) {
    throw new Error("Database context active signing key is unavailable.");
  }
  return { activeKeyId, keys };
}

function validateContext(context: DatabaseIdentityContext): void {
  if (!context) {
    throw new Error("Database identity context is invalid.");
  }

  if (context.kind === "service") {
    if (context.service !== "sprites-termination-reconciler") {
      throw new Error("Database identity context is invalid.");
    }
    return;
  }

  if (
    (context.kind !== "subject" && context.kind !== "bootstrap" && context.kind !== "tenant") ||
    typeof context.userSubject !== "string" ||
    context.userSubject.length < 1 ||
    context.userSubject.length > 255 ||
    SUBJECT_CONTROL_PATTERN.test(context.userSubject)
  ) {
    throw new Error("Database identity context is invalid.");
  }

  if (context.kind !== "tenant") return;

  if (
    !UUID_PATTERN.test(context.tenantId) ||
    (context.workspaceId !== undefined &&
      !UUID_PATTERN.test(context.workspaceId))
  ) {
    throw new Error("Database identity context is invalid.");
  }
}

export function signDatabaseIdentityContext(
  context: DatabaseIdentityContext,
  options: SigningOptions = {},
): SignedDatabaseContext {
  validateContext(context);
  const env = options.env ?? process.env;
  const { activeKeyId, keys } = readKeyring(env);
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (
    !Number.isSafeInteger(nowSeconds) ||
    nowSeconds < 0 ||
    !Number.isSafeInteger(nowSeconds + CONTEXT_LIFETIME_SECONDS)
  ) {
    throw new Error("Database context clock is invalid.");
  }

  const claims = {
    v: "1",
    kid: activeKeyId,
    aud: CONTEXT_AUDIENCE,
    kind: context.kind,
    sub: context.kind === "service" ? context.service : context.userSubject,
    service: context.kind === "service" ? context.service : null,
    tenant: context.kind === "tenant" ? context.tenantId : null,
    workspace:
      context.kind === "tenant" ? context.workspaceId ?? null : null,
    iat: String(nowSeconds),
    exp: String(nowSeconds + CONTEXT_LIFETIME_SECONDS),
    nonce: randomUUID(),
  };
  const payload = JSON.stringify(claims);
  const signature = createHmac("sha256", keys.get(activeKeyId)!)
    .update(payload, "utf8")
    .digest("hex");

  return { payload, signature };
}
