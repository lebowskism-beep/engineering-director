import { createHash } from "node:crypto";

const API_BASE_URL = "https://api.sprites.dev/v1";
const API_VERSION = "2026-12-01";
const OWNER_LABEL = "engineering-director-managed";

type JsonRecord = Record<string, unknown>;

export interface SpritesControlPlaneOptions {
  token: string;
  fetch?: typeof globalThis.fetch;
}

export interface ManagedSpriteIdentity {
  /** Eve session ID. It is hashed before becoming a provider-visible name. */
  sessionId: string;
  /** Stable application namespace, not a user-controlled provider setting. */
  namespace: string;
}

export interface ManagedSprite {
  name: string;
  id: string;
  externalGroupId: string;
  status: "cold" | "warm" | "running" | "suspended" | "deleting" | "error";
}

export interface SecureSpriteControlPlane {
  ensureReady(identity: ManagedSpriteIdentity, signal?: AbortSignal): Promise<ManagedSprite>;
  resume(identity: ManagedSpriteIdentity, signal?: AbortSignal): Promise<ManagedSprite>;
  stop(identity: ManagedSpriteIdentity, signal?: AbortSignal): Promise<void>;
  delete(identity: ManagedSpriteIdentity, signal?: AbortSignal): Promise<void>;
}

export class ManagedSpriteGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedSpriteGoneError";
  }
}

const DENY_ALL_POLICY = Object.freeze({
  rules: Object.freeze([{ domain: "*", action: "deny" }]),
});

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSprite(value: unknown): ManagedSprite {
  const outer = isRecord(value) && isRecord(value.data) ? value.data : value;
  if (!isRecord(outer)) throw new Error("Sprites API returned an invalid Sprite response.");
  const { name, id, external_group_id: externalGroupId, status, backend } = outer;
  if (
    typeof name !== "string" ||
    typeof id !== "string" ||
    typeof externalGroupId !== "string" ||
    !["cold", "warm", "running", "suspended", "deleting", "error"].includes(String(status))
  ) {
    throw new Error("Sprites API returned incomplete Sprite identity or status.");
  }
  if (backend !== "sprites_2") {
    throw new Error("The selected resource is not a Sprites 2 instance.");
  }
  return {
    name,
    id,
    externalGroupId,
    status: status as ManagedSprite["status"],
  };
}

function hasDenyAllPolicy(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.rules) || value.rules.length !== 1) return false;
  const rule = value.rules[0];
  return isRecord(rule) &&
    rule.domain === "*" &&
    rule.action === "deny" &&
    Object.keys(rule).length === 2;
}

function identityFor(identity: ManagedSpriteIdentity): { name: string; externalGroupId: string } {
  if (
    !identity.sessionId ||
    identity.sessionId.length > 512 ||
    !identity.namespace ||
    identity.namespace.length > 128
  ) {
    throw new Error("The managed Sprite identity is invalid.");
  }
  const digest = createHash("sha256")
    .update(identity.namespace)
    .update("\0")
    .update(identity.sessionId)
    .digest("hex");
  return {
    name: `ed-${digest.slice(0, 40)}`,
    externalGroupId: `engineering-director:${digest}`,
  };
}

export function createSecureSpriteControlPlane(
  options: SpritesControlPlaneOptions,
): SecureSpriteControlPlane {
  const token = options.token.trim();
  if (!token || token.length > 8192) throw new Error("A valid server-side Sprites API token is required.");
  const fetcher = options.fetch ?? globalThis.fetch;

  async function request(
    path: string,
    init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const response = await fetcher(`${API_BASE_URL}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        "sprites-api-version": API_VERSION,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
      redirect: "error",
    });
    return response;
  }

  async function readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new Error("Sprites API returned an unreadable JSON response.");
    }
  }

  async function getSprite(name: string, signal?: AbortSignal): Promise<ManagedSprite | null> {
    const response = await request(`/sprites/${encodeURIComponent(name)}`, { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Unable to inspect managed Sprite (HTTP ${response.status}).`);
    return readSprite(await readJson(response));
  }

  async function getPolicy(name: string, signal?: AbortSignal): Promise<unknown> {
    const response = await request(`/sprites/${encodeURIComponent(name)}/policy/network`, { signal });
    if (response.status === 404) return { rules: [] };
    if (!response.ok) throw new Error(`Unable to inspect Sprite egress policy (HTTP ${response.status}).`);
    return readJson(response);
  }

  async function setDenyAll(name: string, signal?: AbortSignal): Promise<void> {
    const response = await request(`/sprites/${encodeURIComponent(name)}/policy/network`, {
      method: "POST",
      body: DENY_ALL_POLICY,
      signal,
    });
    if (!response.ok) throw new Error(`Unable to apply deny-all Sprite egress policy (HTTP ${response.status}).`);
  }

  async function stopInternal(name: string, signal?: AbortSignal): Promise<void> {
    const response = await request(`/sprites/${encodeURIComponent(name)}/stop`, {
      method: "POST",
      body: {},
      signal,
    });
    if (!response.ok && response.status !== 409) {
      throw new Error(`Unable to stop managed Sprite (HTTP ${response.status}).`);
    }
    await response.text();
  }

  async function startInternal(name: string, signal?: AbortSignal): Promise<void> {
    const response = await request(`/sprites/${encodeURIComponent(name)}/start`, {
      method: "POST",
      body: {},
      signal,
    });
    if (!response.ok && response.status !== 409) {
      throw new Error(`Unable to start managed Sprite (HTTP ${response.status}).`);
    }
    await response.text();
  }

  async function stopAndConfirm(name: string, signal?: AbortSignal): Promise<void> {
    await stopInternal(name, signal);
    const stopped = await getSprite(name, signal);
    if (stopped && (stopped.status === "running" || stopped.status === "warm")) {
      throw new Error("Sprite did not stop; refusing to continue without verified egress isolation.");
    }
  }

  return {
    async ensureReady(identity, signal) {
      const expected = identityFor(identity);
      let sprite = await getSprite(expected.name, signal);

      if (!sprite) {
        const created = await request("/sprites", {
          method: "POST",
          body: {
            name: expected.name,
            external_group_id: expected.externalGroupId,
            labels: [OWNER_LABEL],
            start: false,
            config: {
              max_cpus: 1,
              max_ram_gb: 2,
              max_disk_gb: 10,
              auto_idle: true,
              idle_timeout_ms: 300_000,
            },
          },
          signal,
        });
        if (created.status === 409) {
          // Another process may have won the deterministic-name create race.
          sprite = await getSprite(expected.name, signal);
        } else if (!created.ok) {
          throw new Error(`Unable to create stopped managed Sprite (HTTP ${created.status}).`);
        } else {
          sprite = readSprite(await readJson(created));
        }
      }

      if (!sprite) throw new Error("The managed Sprite was not visible after creation.");
      if (
        sprite.name !== expected.name ||
        sprite.externalGroupId !== expected.externalGroupId
      ) {
        throw new Error("The existing Sprite does not belong to this exact session identity.");
      }

      let policy = await getPolicy(sprite.name, signal);
      if (!hasDenyAllPolicy(policy)) {
        // Never repair a potentially unrestricted running resource in place.
        if (sprite.status === "running" || sprite.status === "warm") {
          await stopAndConfirm(sprite.name, signal);
          const stopped = await getSprite(sprite.name, signal);
          if (!stopped) throw new Error("Managed Sprite disappeared during egress policy repair.");
          sprite = stopped;
        }
        await setDenyAll(sprite.name, signal);
        policy = await getPolicy(sprite.name, signal);
      }
      if (!hasDenyAllPolicy(policy)) {
        throw new Error("Sprite egress policy verification failed; execution remains blocked.");
      }

      if (sprite.status !== "running") {
        await startInternal(sprite.name, signal);
      }
      const ready = await getSprite(sprite.name, signal);
      if (!ready || ready.id !== sprite.id || ready.externalGroupId !== expected.externalGroupId) {
        throw new Error("Managed Sprite identity changed while starting.");
      }
      if (ready.status !== "running" && ready.status !== "warm") {
        throw new Error(`Managed Sprite did not become ready (status: ${ready.status}).`);
      }
      // Re-read policy after start to catch provider-side state drift before returning a connection.
      let verifiedPolicy: unknown;
      try {
        verifiedPolicy = await getPolicy(ready.name, signal);
      } catch {
        await stopAndConfirm(ready.name, signal);
        throw new Error("Unable to re-verify Sprite egress policy after startup; the Sprite was stopped and no connection was returned.");
      }
      if (!hasDenyAllPolicy(verifiedPolicy)) {
        await stopAndConfirm(ready.name, signal);
        throw new Error("Sprite egress policy changed during startup; the Sprite was stopped and no connection was returned.");
      }
      return ready;
    },

    async resume(identity, signal) {
      const expected = identityFor(identity);
      const sprite = await getSprite(expected.name, signal);
      if (!sprite) {
        throw new ManagedSpriteGoneError("The managed Sprite no longer exists.");
      }
      if (
        sprite.name !== expected.name ||
        sprite.externalGroupId !== expected.externalGroupId
      ) {
        throw new Error("The existing Sprite does not belong to this exact session identity.");
      }

      // Resume never creates or repairs resources. A missing or changed policy
      // is a hard stop because this is an already-existing execution boundary.
      const policy = await getPolicy(sprite.name, signal);
      if (!hasDenyAllPolicy(policy)) {
        if (sprite.status === "running" || sprite.status === "warm") {
          await stopAndConfirm(sprite.name, signal);
        }
        throw new Error("Existing Sprite deny-all policy is absent or changed; refusing to resume.");
      }

      if (sprite.status !== "running" && sprite.status !== "warm") {
        await startInternal(sprite.name, signal);
      }
      const ready = await getSprite(expected.name, signal);
      if (!ready) {
        throw new ManagedSpriteGoneError("The managed Sprite disappeared while resuming.");
      }
      if (ready.id !== sprite.id || ready.externalGroupId !== expected.externalGroupId) {
        throw new Error("Managed Sprite identity changed while resuming.");
      }
      if (ready.status !== "running" && ready.status !== "warm") {
        throw new Error("Managed Sprite did not become ready while resuming.");
      }
      let verifiedPolicy: unknown;
      try {
        verifiedPolicy = await getPolicy(ready.name, signal);
      } catch {
        await stopAndConfirm(ready.name, signal);
        throw new Error("Unable to re-verify Sprite egress policy after resume; the Sprite was stopped.");
      }
      if (!hasDenyAllPolicy(verifiedPolicy)) {
        await stopAndConfirm(ready.name, signal);
        throw new Error("Sprite egress policy changed during resume; the Sprite was stopped.");
      }
      return ready;
    },

    async stop(identity, signal) {
      const expected = identityFor(identity);
      const sprite = await getSprite(expected.name, signal);
      if (!sprite) return;
      if (sprite.externalGroupId !== expected.externalGroupId) {
        throw new Error("Refusing to stop a Sprite outside this exact session identity.");
      }
      if (sprite.status === "running" || sprite.status === "warm") {
        await stopAndConfirm(expected.name, signal);
      }
    },

    async delete(identity, signal) {
      const expected = identityFor(identity);
      const sprite = await getSprite(expected.name, signal);
      if (!sprite) return;
      if (sprite.externalGroupId !== expected.externalGroupId) {
        throw new Error("Refusing to delete a Sprite outside this exact session identity.");
      }
      const response = await request(`/sprites/${encodeURIComponent(expected.name)}`, {
        method: "DELETE",
        signal,
      });
      if (!response.ok && response.status !== 404) {
        throw new Error(`Unable to delete managed Sprite (HTTP ${response.status}).`);
      }
    },
  };
}
