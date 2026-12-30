import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransactionContext: vi.fn(),
  createVerifiedLocalAgentModelSelection: vi.fn(),
}));

vi.mock("../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../src/db/transaction", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));
vi.mock("../../../../src/ai/local-model-provider", () => ({
  createVerifiedLocalAgentModelSelection: mocks.createVerifiedLocalAgentModelSelection,
  isLocalModelRoutingEnabled: () => process.env.ENGINEERING_DIRECT_MODEL_ROUTING === "local",
}));

import { GET } from "./route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function request(headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.test/api/local-model/status", {
    method: "GET",
    headers: {
      Authorization: "Bearer user-access-token",
      "x-engineering-director-tenant": TENANT_ID,
      ...headers,
    },
  });
}

describe("GET /api/local-model/status", () => {
  const previousRouting = process.env.ENGINEERING_DIRECT_MODEL_ROUTING;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ENGINEERING_DIRECT_MODEL_ROUTING = "local";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransactionContext.mockImplementation(async (_context: unknown, work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId: TENANT_ID,
      userSubject: "user-subject-1",
      role: "owner",
    });
    mocks.createVerifiedLocalAgentModelSelection.mockResolvedValue({
      model: {},
      modelContextWindowTokens: 8192,
    });
  });

  afterEach(() => {
    if (previousRouting === undefined) delete process.env.ENGINEERING_DIRECT_MODEL_ROUTING;
    else process.env.ENGINEERING_DIRECT_MODEL_ROUTING = previousRouting;
  });

  it("reports ready only after the configured local model passes its capability preflight", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ mode: "local", available: true });
    expect(mocks.createVerifiedLocalAgentModelSelection).toHaveBeenCalledOnce();
  });

  it("does not probe or advertise a hosted fallback when local routing is not selected", async () => {
    process.env.ENGINEERING_DIRECT_MODEL_ROUTING = "direct";
    const response = await GET(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      mode: "off",
      available: false,
      reason: "local_routing_not_selected",
    });
    expect(mocks.createVerifiedLocalAgentModelSelection).not.toHaveBeenCalled();
  });

  it("reports local mode unavailable when the runtime or model preflight fails", async () => {
    mocks.createVerifiedLocalAgentModelSelection.mockRejectedValue(new Error("runtime unavailable"));
    const response = await GET(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      mode: "local",
      available: false,
      reason: "local_runtime_unavailable",
    });
  });

  it("rejects unauthenticated requests before database or model access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
    expect(mocks.createVerifiedLocalAgentModelSelection).not.toHaveBeenCalled();
  });

  it("requires active tenant membership", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(mocks.createVerifiedLocalAgentModelSelection).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests", async () => {
    const response = await GET(request({ origin: "https://attacker.example" }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });
});
