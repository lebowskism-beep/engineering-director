import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: { tenantId: "10000000-0000-4000-8000-000000000001", role: "owner" as "owner" | "admin" | "member" | "viewer" },
  query: vi.fn(),
}));
vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/db/tenant-transaction", () => ({ withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction }));
vi.mock("../../../../../../src/db/transaction", () => ({ setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext }));
vi.mock("../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } },
}));
import { POST } from "./route";

const workspaceId = "20000000-0000-4000-8000-000000000002";
const origin = "https://apprentice.example";
const endpoint = `${origin}/api/workspaces/${workspaceId}/workers/pairing-challenges`;
const params = { params: Promise.resolve({ workspaceId }) };
const publicKeyPem = () => generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();

function request(body: unknown) {
  return new Request(endpoint, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("local worker pairing challenge issuance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId: "10000000-0000-4000-8000-000000000001", role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "owner-subject" });
    mocks.query.mockImplementation(async (sql: string) => sql.includes("SELECT id FROM app.workspaces")
      ? { rows: [{ id: workspaceId }], rowCount: 1 }
      : sql.includes("SELECT count(*)::integer AS \"pendingCount\"")
        ? { rows: [{ pendingCount: 0 }], rowCount: 1 }
        : { rows: [], rowCount: 1 });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, mocks.membership));
  });

  it("rejects external OAuth clients before issuing a worker pairing challenge", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "owner-subject", oauthClientId: "external-client" });
    const response = await POST(request({ label: "Desktop", publicKeyPem: publicKeyPem() }), params);
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
  });

  it("persists a short-lived actor/workspace/key-bound challenge", async () => {
    const response = await POST(request({ label: "Desktop", publicKeyPem: publicKeyPem() }), params);
    expect(response.status).toBe(201);
    const { challenge } = await response.json();
    expect(challenge).toMatchObject({
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId,
      actorSubject: "owner-subject",
    });
    expect(challenge.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge.keyId).toMatch(/^[a-f0-9]{32}$/);
    expect(challenge.expiresAt).toBeGreaterThan(Date.now());
    expect(challenge.expiresAt).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO app.local_worker_pairing_challenges"), expect.any(Array));
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("worker.pairing_challenge_issued"), expect.any(Array));
  });

  it("rejects members who are not workspace admins", async () => {
    mocks.membership = { tenantId: "10000000-0000-4000-8000-000000000001", role: "member" };
    const response = await POST(request({ label: "Desktop", publicKeyPem: publicKeyPem() }), params);
    expect(response.status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects RSA keys before creating a challenge", async () => {
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    const response = await POST(request({ label: "Desktop", publicKeyPem: pem }), params);
    expect(response.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
