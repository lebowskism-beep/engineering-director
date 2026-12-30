import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransactionContext: vi.fn(),
  createLiveVoiceSession: vi.fn(),
  isValidLiveVoiceOffer: vi.fn(),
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
vi.mock("../../../../src/voice/live-session", () => ({
  createLiveVoiceSession: mocks.createLiveVoiceSession,
  isValidLiveVoiceOffer: mocks.isValidLiveVoiceOffer,
  LiveVoiceProviderError: class LiveVoiceProviderError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
      this.name = "LiveVoiceProviderError";
    }
  },
}));

import { POST } from "./route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";

function request(body: unknown = { sdp: OFFER }, headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.test/api/live/session", {
    method: "POST",
    headers: {
      Authorization: "Bearer user-access-token",
      "Content-Type": "application/json",
      "x-engineering-director-tenant": TENANT_ID,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/live/session", () => {
  const previousMode = process.env.ENGINEERING_DIRECTOR_VOICE_MODE;
  const previousEnabled = process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED;
  const previousApiKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ENGINEERING_DIRECTOR_VOICE_MODE = "hosted";
    process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED = "true";
    process.env.OPENAI_API_KEY = "server-only-key";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.isValidLiveVoiceOffer.mockImplementation((sdp: string) => sdp.startsWith("v=0\r\nm=audio "));
    mocks.withDatabaseTransactionContext.mockImplementation(async (_context: unknown, work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId: TENANT_ID,
      userSubject: "user-subject-1",
      role: "owner",
    });
    mocks.createLiveVoiceSession.mockResolvedValue({
      sessionId: "live_test_123",
      answerSdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
    });
  });

  afterEach(() => {
    if (previousMode === undefined) delete process.env.ENGINEERING_DIRECTOR_VOICE_MODE;
    else process.env.ENGINEERING_DIRECTOR_VOICE_MODE = previousMode;
    if (previousEnabled === undefined) delete process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED;
    else process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED = previousEnabled;
    if (previousApiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousApiKey;
  });

  it("authenticates tenant access and returns a private client-delegated session", async () => {
    const response = await POST(request({ sdp: OFFER, voice: "cedar" }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      sessionId: "live_test_123",
      sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
    });
    expect(mocks.findActiveTenantMembership).toHaveBeenCalledWith(
      expect.anything(), TENANT_ID, "user-subject-1",
    );
    expect(mocks.createLiveVoiceSession).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: "server-only-key",
      sdp: OFFER,
      voice: "cedar",
      safetyIdentifier: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });

  it("rejects unauthenticated callers before tenant lookup", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("requires a selected tenant and active membership", async () => {
    expect((await POST(request({ sdp: OFFER }, { "x-engineering-director-tenant": "" }))).status).toBe(400);
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("keeps paid voice disabled unless the server feature flag is enabled", async () => {
    process.env.ENGINEERING_DIRECTOR_VOICE_MODE = "hosted";
    process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED = "false";
    expect((await POST(request())).status).toBe(503);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("fails closed when the paid voice feature flag is unset, even if an API key exists", async () => {
    delete process.env.ENGINEERING_DIRECTOR_VOICE_MODE;
    process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED = "true";
    process.env.OPENAI_API_KEY = "server-only-key";
    expect((await POST(request())).status).toBe(503);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });


  it("does not route local mode to the hosted realtime provider", async () => {
    process.env.ENGINEERING_DIRECTOR_VOICE_MODE = "local";
    process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED = "true";
    process.env.OPENAI_API_KEY = "server-only-key";
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("No hosted provider was contacted"),
    });
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("validates and forwards restored voice history to the provider", async () => {
    const history = [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Find the failing test." }],
      },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "I will inspect the test output." }],
      },
    ];
    const response = await POST(request({ sdp: OFFER, history }));
    expect(response.status).toBe(201);
    expect(mocks.createLiveVoiceSession).toHaveBeenCalledWith(expect.objectContaining({ history }));
  });

  it("rejects malformed restored voice history before provider access", async () => {
    const response = await POST(request({
      sdp: OFFER,
      history: [{ type: "message", role: "system", content: [] }],
    }));
    expect(response.status).toBe(400);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("rejects voice names that are not in the provider catalogue", async () => {
    const response = await POST(request({ sdp: OFFER, voice: "unsupported-voice" }));
    expect(response.status).toBe(400);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("rejects cross-origin browser requests", async () => {
    const response = await POST(request({ sdp: OFFER }, { origin: "https://attacker.example" }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("rejects an oversized streamed body without a Content-Length header before authentication", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(152_001));
      },
    });
    const streamed = new Request("https://app.example.test/api/live/session", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-access-token",
        "Content-Type": "application/json",
        "x-engineering-director-tenant": TENANT_ID,
      },
      body,
      duplex: "half",
    } as RequestInit);

    const response = await POST(streamed);
    expect(response.status).toBe(413);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
  });

  it("rejects malformed offers and unsupported content types", async () => {
    expect((await POST(request({ sdp: "not-an-sdp" }))).status).toBe(400);
    expect(mocks.createLiveVoiceSession).not.toHaveBeenCalled();
    const wrongType = await POST(new Request("https://app.example.test/api/live/session", {
      method: "POST",
      headers: {
        Authorization: "Bearer user-access-token",
        "Content-Type": "text/plain",
        "x-engineering-director-tenant": TENANT_ID,
      },
      body: OFFER,
    }));
    expect(wrongType.status).toBe(415);
  });
});
