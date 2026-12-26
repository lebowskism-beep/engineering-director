import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withWorkerDatabaseTransaction: vi.fn(async (work: (client: object) => Promise<unknown>) => work({})),
  createSpritesExecProcessAdapter: vi.fn(),
  createNodeSpritesWebSocketFactory: vi.fn(),
  createSpritesWebSocketConnector: vi.fn(),
  reconcileTerminations: vi.fn(),
}));

vi.mock("../../../../src/db/transaction.js", () => ({
  withWorkerDatabaseTransaction: mocks.withWorkerDatabaseTransaction,
}));
vi.mock("../../../../src/sandbox/sprites/exec-process-adapter.js", () => ({
  createSpritesExecProcessAdapter: mocks.createSpritesExecProcessAdapter,
}));
vi.mock("../../../../src/sandbox/sprites/websocket-connector.js", () => ({
  createNodeSpritesWebSocketFactory: mocks.createNodeSpritesWebSocketFactory,
  createSpritesWebSocketConnector: mocks.createSpritesWebSocketConnector,
}));

import { POST } from "./route";

const configuredToken = "termination-worker-test-token-0123456789";
const spritesToken = "sprites-api-test-token";
const origin = "https://engineering-director.example";

function request(token?: string): Request {
  return new Request(`${origin}/api/internal/sprites-termination-reconcile`, {
    method: "POST",
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  });
}

describe("Sprites termination reconciliation endpoint", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.withWorkerDatabaseTransaction.mockImplementation(async (work) => work({}));
    vi.stubEnv("ED_SPRITES_TERMINATION_RECONCILER_ENABLED", "true");
    vi.stubEnv("ED_SPRITES_TERMINATION_RECONCILER_TOKEN", configuredToken);
    vi.stubEnv("SPRITES_API_TOKEN", spritesToken);
    mocks.createNodeSpritesWebSocketFactory.mockReturnValue("websocket-factory");
    mocks.createSpritesWebSocketConnector.mockReturnValue("connector");
    mocks.createSpritesExecProcessAdapter.mockReturnValue({
      reconcileTerminations: mocks.reconcileTerminations,
    });
    mocks.reconcileTerminations.mockResolvedValue({ attempted: 3, resolved: 2, deferred: 1 });
  });

  it("hides the route unless explicitly enabled", async () => {
    vi.stubEnv("ED_SPRITES_TERMINATION_RECONCILER_ENABLED", "false");
    const response = await POST(request(configuredToken));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.createSpritesExecProcessAdapter).not.toHaveBeenCalled();
  });

  it("hides the route from requests without the dedicated bearer token", async () => {
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.createSpritesExecProcessAdapter).not.toHaveBeenCalled();
  });

  it("fails closed when the provider token is absent", async () => {
    vi.stubEnv("SPRITES_API_TOKEN", "");
    const response = await POST(request(configuredToken));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.createSpritesExecProcessAdapter).not.toHaveBeenCalled();
  });

  it("runs one bounded reconciliation batch for an authorized operator", async () => {
    const response = await POST(request(configuredToken));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      attempted: 3,
      resolved: 2,
      deferred: 1,
    });
    expect(mocks.createSpritesWebSocketConnector).toHaveBeenCalledWith({
      token: spritesToken,
      webSocketFactory: "websocket-factory",
    });
    expect(mocks.withWorkerDatabaseTransaction).not.toHaveBeenCalled();
    const adapterOptions = mocks.createSpritesExecProcessAdapter.mock.calls[0]?.[0] as {
      withTransaction: (work: (client: object) => Promise<unknown>) => Promise<unknown>;
    };
    expect(adapterOptions).toEqual(expect.objectContaining({
      connector: "connector",
      withTransaction: expect.any(Function),
      workerId: expect.stringMatching(/^termination-reconciler-/),
    }));
    const databaseWork = vi.fn(async () => "worker-db-result");
    await expect(adapterOptions.withTransaction(databaseWork)).resolves.toBe("worker-db-result");
    expect(mocks.withWorkerDatabaseTransaction).toHaveBeenCalledWith(databaseWork);
    expect(mocks.reconcileTerminations).toHaveBeenCalledWith({ limit: 10 });
  });

  it("does not leak provider or database errors", async () => {
    mocks.reconcileTerminations.mockRejectedValue(new Error("sensitive provider response"));
    const response = await POST(request(configuredToken));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Termination reconciliation could not be completed.",
    });
  });
});
