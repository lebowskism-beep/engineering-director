import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  isValidTenantId: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  },
  withDatabaseAdvisoryLock: vi.fn(),
  createLocalAgentModelSelection: vi.fn(),
  probeOllamaModel: vi.fn(),
  generateText: vi.fn(),
}));

vi.mock("../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/tenant-memberships", () => ({
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../src/db/transaction", () => ({
  withDatabaseAdvisoryLock: mocks.withDatabaseAdvisoryLock,
}));
vi.mock("../../../../src/db/workspace-transaction", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));
vi.mock("../../../../src/web/tenant-context", () => ({
  TenantSelectionError: mocks.TenantSelectionError,
}));
vi.mock("../../../../src/ai/local-model-provider", () => ({
  createLocalAgentModelSelection: mocks.createLocalAgentModelSelection,
}));
vi.mock("../../../../src/ai/local-model-runtime", () => ({
  probeOllamaModel: mocks.probeOllamaModel,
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
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x07, 0x80, 0x00, 0x00, 0x04, 0x38,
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
  const previousRouting = process.env.ENGINEERING_DIRECT_MODEL_ROUTING;
  const previousBaseUrl = process.env.ED_LOCAL_MODEL_BASE_URL;
  const previousModelId = process.env.ED_LOCAL_MODEL_ID;
  const previousModelProvider = process.env.ED_LOCAL_MODEL_PROVIDER;
  const previousContextWindow = process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS;
  const previousHostedVision = process.env.ED_OPEN_WEIGHT_VISION_ENABLED;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ENGINEERING_DIRECT_MODEL_ROUTING = "local";
    process.env.ED_LOCAL_MODEL_BASE_URL = "http://127.0.0.1:11434";
    process.env.ED_LOCAL_MODEL_ID = "local-vision-test";
    process.env.ED_LOCAL_MODEL_PROVIDER = "ollama";
    process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS = "8192";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: USER_SUBJECT });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseAdvisoryLock.mockImplementation(async (_key: string, work: () => Promise<unknown>) => ({ acquired: true, value: await work() }));
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, access: unknown) => unknown) =>
        work({}, { tenantId: TENANT_ID, workspaceId: WORKSPACE_ID, userSubject: USER_SUBJECT, role: "owner", status: "active" }),
    );
    mocks.createLocalAgentModelSelection.mockReturnValue({ model: {} });
    mocks.probeOllamaModel.mockResolvedValue({
      ok: true,
      capabilities: ["vision", "tools"],
    });
    mocks.generateText.mockResolvedValue({ text: "Visible evidence: a sample error." });
  });

  afterEach(() => {
    if (previousRouting === undefined) delete process.env.ENGINEERING_DIRECT_MODEL_ROUTING;
    else process.env.ENGINEERING_DIRECT_MODEL_ROUTING = previousRouting;
    if (previousBaseUrl === undefined) delete process.env.ED_LOCAL_MODEL_BASE_URL;
    else process.env.ED_LOCAL_MODEL_BASE_URL = previousBaseUrl;
    if (previousModelId === undefined) delete process.env.ED_LOCAL_MODEL_ID;
    else process.env.ED_LOCAL_MODEL_ID = previousModelId;
    if (previousModelProvider === undefined) delete process.env.ED_LOCAL_MODEL_PROVIDER;
    else process.env.ED_LOCAL_MODEL_PROVIDER = previousModelProvider;
    if (previousContextWindow === undefined) delete process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS;
    else process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS = previousContextWindow;
    if (previousHostedVision === undefined) delete process.env.ED_OPEN_WEIGHT_VISION_ENABLED;
    else process.env.ED_OPEN_WEIGHT_VISION_ENABLED = previousHostedVision;
  });

  it("rejects concurrent tenant vision work with a retry hint", async () => {
    mocks.withDatabaseAdvisoryLock.mockResolvedValue({ acquired: false });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(await response.json()).toMatchObject({ code: "vision_capacity_busy" });
    expect(mocks.probeOllamaModel).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("authorizes the selected workspace and returns analysis from the configured local vision model", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      analysis: "Visible evidence: a sample error.",
    });
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      { userSubject: USER_SUBJECT, tenantId: TENANT_ID, workspaceId: WORKSPACE_ID },
      expect.any(Function),
    );
    expect(mocks.probeOllamaModel).toHaveBeenCalledWith(expect.objectContaining({
      baseUrl: "http://127.0.0.1:11434",
      model: "local-vision-test",
    }));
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
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests before database or model access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests before authentication", async () => {
    const response = await POST(request(undefined, { origin: "https://attacker.example" }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("requires active tenant membership and workspace access", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValueOnce(new mocks.WorkspaceAccessError());
    expect((await POST(request())).status).toBe(403);
    expect(mocks.generateText).not.toHaveBeenCalled();

    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValueOnce(
      new mocks.TenantSelectionError("tenant_not_found", "You do not have access to the selected organization."),
    );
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

  it("reports incomplete local vision configuration as unavailable even when text uses Groq", async () => {
    process.env.ENGINEERING_DIRECT_MODEL_ROUTING = "groq";
    delete process.env.ED_LOCAL_MODEL_PROVIDER;
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "local_vision_unavailable" });
    expect(mocks.createLocalAgentModelSelection).not.toHaveBeenCalled();
    expect(mocks.probeOllamaModel).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("uses local vision when the text agent is routed through Groq", async () => {
    process.env.ENGINEERING_DIRECT_MODEL_ROUTING = "groq";
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      analysis: "Visible evidence: a sample error.",
    });
    expect(mocks.createLocalAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.probeOllamaModel).toHaveBeenCalledOnce();
    expect(mocks.generateText).toHaveBeenCalledOnce();
  });

  it("ignores the retired hosted-vision opt-in and remains local-only", async () => {
    process.env.ED_OPEN_WEIGHT_VISION_ENABLED = "true";
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.createLocalAgentModelSelection).toHaveBeenCalledOnce();
    expect(mocks.generateText).toHaveBeenCalledOnce();
  });

  it("requires both local vision and tool capabilities", async () => {
    mocks.probeOllamaModel.mockResolvedValue({ ok: true, capabilities: ["vision"] });
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ code: "vision_capability_unavailable" });
    expect(mocks.generateText).not.toHaveBeenCalled();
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
