import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signLocalWorkerPairingChallenge, type LocalWorkerPairingChallenge } from "../../../../../../../src/sandbox/local-worker-pairing.js";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: { tenantId: "10000000-0000-4000-8000-000000000001", role: "owner" as "owner" | "admin" | "member" | "viewer" },
  query: vi.fn(),
}));
vi.mock("../../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../../src/db/tenant-transaction", () => ({ withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction }));
vi.mock("../../../../../../../src/db/transaction", () => ({ setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext }));
vi.mock("../../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } },
}));
import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const challengeId = "30000000-0000-4000-8000-000000000003";
const actorSubject = "owner-subject";
const pair = generateKeyPairSync("ed25519");
const challenge: LocalWorkerPairingChallenge = {
  challengeId, tenantId, workspaceId, actorSubject, keyId: "a".repeat(32),
  challenge: Buffer.alloc(32, 7).toString("base64url"),
  expiresAt: Date.now() + 4 * 60 * 1000,
};
const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const origin = "https://apprentice.example";
const endpoint = `${origin}/api/workspaces/${workspaceId}/workers/pairing-challenges/${challengeId}`;
const params = { params: Promise.resolve({ workspaceId, challengeId }) };

function request(signature: string) {
  return new Request(endpoint, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ signature }),
  });
}

describe("local worker pairing proof completion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: actorSubject });
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM app.local_worker_pairing_challenges")) {
        return { rows: [{
          challengeId, tenantId, workspaceId, actorSubject, label: "Desktop",
          keyId: challenge.keyId, publicKeyPem, challenge: challenge.challenge,
          expiresAt: String(challenge.expiresAt), consumedAt: null,
        }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, mocks.membership));
  });

  it("registers a worker only after valid proof and consumes the challenge", async () => {
    const signature = signLocalWorkerPairingChallenge(challenge, pair.privateKey);
    const response = await POST(request(signature), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      worker: { label: "Desktop", keyId: challenge.keyId, capabilities: ["node_builtin_tests"], status: "active" },
    });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("UPDATE app.local_worker_pairing_challenges SET consumed_at"), [challengeId]);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app.local_workers"), expect.any(Array));
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("worker.registered"), expect.any(Array));
  });

  it("rejects proof signed by a different private key without registering a worker", async () => {
    const wrong = generateKeyPairSync("ed25519");
    const signature = signLocalWorkerPairingChallenge(challenge, wrong.privateKey);
    const response = await POST(request(signature), params);
    expect(response.status).toBe(401);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO app.local_workers"))).toBe(false);
  });

  it("rejects an already consumed challenge", async () => {
    mocks.query.mockImplementation(async (sql: string) => sql.includes("FROM app.local_worker_pairing_challenges")
      ? { rows: [{ challengeId, tenantId, workspaceId, actorSubject, label: "Desktop", keyId: challenge.keyId, publicKeyPem, challenge: challenge.challenge, expiresAt: String(challenge.expiresAt), consumedAt: "2026-12-29T00:00:00Z" }], rowCount: 1 }
      : { rows: [], rowCount: 1 });
    const response = await POST(request(signLocalWorkerPairingChallenge(challenge, pair.privateKey)), params);
    expect(response.status).toBe(404);
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO app.local_workers"))).toBe(false);
  });
});
