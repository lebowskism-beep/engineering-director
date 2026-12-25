import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  getUserModelPreference: vi.fn(),
  setUserModelPreference: vi.fn(),
  withDatabaseTransactionContext: vi.fn(),
}));

vi.mock("../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/model-preferences", () => ({
  getUserModelPreference: mocks.getUserModelPreference,
  setUserModelPreference: mocks.setUserModelPreference,
}));
vi.mock("../../../../src/db/transaction", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));

import { GET, PUT } from "./route";

const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const endpoint = `${origin}/api/preferences/model`;

function request(method: "GET" | "PUT", options: {
  body?: string;
  headers?: Record<string, string>;
  includeOrigin?: boolean;
} = {}): Request {
  const headers = new Headers(options.headers);
  if (options.includeOrigin !== false) headers.set("origin", origin);
  return new Request(endpoint, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

describe("free model preference API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.getUserModelPreference.mockResolvedValue("openai/gpt-oss-120b");
    mocks.setUserModelPreference.mockResolvedValue("openai/gpt-oss-120b");
    mocks.withDatabaseTransactionContext.mockImplementation(async (_context: unknown, work: (client: object) => Promise<unknown>) =>
      work({}),
    );
  });

  it("marks a user's model preference private and non-cacheable", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ modelId: "openai/gpt-oss-120b", defaultModelId: "openai/gpt-oss-120b", billing: "free-only", models: [expect.objectContaining({ id: "openai/gpt-oss-120b", provider: "Groq" }), expect.objectContaining({ id: "nvidia/nemotron-3.5-lightning:free", provider: "NVIDIA via OpenRouter", billing: "free-api" })] });
  });

  it("allows a reviewed free model preference update with bearer auth and no Origin header", async () => {
    const response = await PUT(request("PUT", { body: JSON.stringify({ modelId: "openai/gpt-oss-120b" }), headers: { "content-type": "application/json", authorization: "Bearer native-access-token" }, includeOrigin: false }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ modelId: "openai/gpt-oss-120b" });
    expect(mocks.setUserModelPreference).toHaveBeenCalledOnce();
  });

  it("rejects paid model preference updates", async () => {
    const response = await PUT(request("PUT", {
      body: JSON.stringify({ modelId: "openai/gpt-5.5" }),
      headers: { "content-type": "application/json" },
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "Choose a supported model.",
    });
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
    expect(mocks.setUserModelPreference).not.toHaveBeenCalled();
  });

  it("rejects oversized streamed preference updates without a Content-Length header", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2049));
      },
    });
    const streamed = new Request(endpoint, {
      method: "PUT",
      headers: {
        origin,
        authorization: "Bearer native-access-token",
        "content-type": "application/json",
      },
      body,
      duplex: "half",
    } as RequestInit);

    const response = await PUT(streamed);
    expect(response.status).toBe(413);
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
    expect(mocks.setUserModelPreference).not.toHaveBeenCalled();
  });

  it("marks authentication failures private and non-cacheable", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await GET(request("GET"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
