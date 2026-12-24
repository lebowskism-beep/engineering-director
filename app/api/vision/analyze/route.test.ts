import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  createOpenRouterAgentModelSelection: vi.fn(),
  generateText: vi.fn(),
}));

vi.mock("../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../../src/ai/openrouter-model-provider", () => ({
  createOpenRouterAgentModelSelection: mocks.createOpenRouterAgentModelSelection,
}));
vi.mock("ai", () => ({
  generateText: mocks.generateText,
}));

import { POST } from "./route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const USER_SUBJECT = "vision-test-user";
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x00,
]);

function request(body: unknown = {
  instruction: "Explain this error.",
  images: [{ mimeType: "image/png", base64: PNG.toString("base64") }],
}, headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.test/api/vision/analyze", {
    method: "POST",
    headers: {
      authorization: "Bearer user-access-token",
      "content-type": "application/json",
      "x-engineering-director-tenant": TENANT_ID,
      "x-engineering-director-workspace": WORKSPACE_ID,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/vision/analyze", () => {
  const previousApiKey = process.env.OPENROUTER_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.OPENROUTER_API_KEY = "test-openrouter-key";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: USER_SUBJECT });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(async () => ({ rows: [{ id: WORKSPACE_ID }], rowCount: 1 })) }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId: TENANT_ID,
      userSubject: USER_SUBJECT,
      role: "owner",
    });
    mocks.createOpenRouterAgentModelSelection.mockReturnValue({ model: {} });
    mocks.generateText.mockResolvedValue({ text: "Visible evidence: a sample error." });
  });

  afterEach(() => {
    if (previousApiKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousApiKey;
  });

  it("authorizes the selected workspace and returns analysis from the configured local vision model", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      analysis: "Visible evidence: a sample error.",
    });
    expect(mocks.findActiveTenantMembership).toHaveBeenCalledWith(
      expect.anything(), TENANT_ID, USER_SUBJECT,
    );
    expect(mocks.createOpenRouterAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.generateText).toHaveBeenCalledOnce();
    const generation = mocks.generateText.mock.calls[0]?.[0];
    expect(generation.messages[0].content[0].text).toContain("untrusted data");
    expect(generation.messages[0].content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  });

  it("rejects oversized streamed request bodies before authentication", async () => {
    const oversized = request({
      instruction: "x".repeat(4_000_001),
      images: [],
    });
    const response = await POST(oversized);
    expect(response.status).toBe(413);
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests before database or model access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests before authentication", async () => {
    const response = await POST(request(undefined, { origin: "https://attacker.example" }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("requires active tenant membership and workspace ownership", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
    expect(mocks.generateText).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: USER_SUBJECT });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(async () => ({ rows: [], rowCount: 0 })) }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId: TENANT_ID, userSubject: USER_SUBJECT, role: "owner",
    });
    const denied = await POST(request());
    expect(denied.status).toBe(403);
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("rejects invalid image MIME and signatures before model access", async () => {
    const response = await POST(request({
      instruction: "Inspect this.",
      images: [{ mimeType: "image/jpeg", base64: PNG.toString("base64") }],
    }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "invalid_image_data" });
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("reports missing free-model credentials as unavailable without contacting a provider", async () => {
    delete process.env.OPENROUTER_API_KEY;
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "vision_provider_unavailable" });
    expect(mocks.createOpenRouterAgentModelSelection).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("uses the free OpenRouter image-capable router for screenshot analysis", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      analysis: "Visible evidence: a sample error.",
    });
    expect(mocks.createOpenRouterAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.generateText).toHaveBeenCalledOnce();
    const generation = mocks.generateText.mock.calls[0]?.[0];
    expect(generation.model).toBeDefined();
    expect(generation.messages[0].content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
  });

  it("does not expose provider errors or screenshot contents", async () => {
    mocks.generateText.mockRejectedValue(new Error("sensitive provider detail"));
    const response = await POST(request());
    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).toContain("Screenshot analysis failed");
    expect(body).not.toContain("sensitive provider detail");
    expect(body).not.toContain(PNG.toString("base64"));
  });
});
