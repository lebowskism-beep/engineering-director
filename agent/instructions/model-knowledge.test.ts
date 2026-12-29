import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handler: null as ((ctx: any) => Promise<unknown>) | null,
  retrieveActive: vi.fn(),
  withTransaction: vi.fn(),
  resolveCaller: vi.fn(),
  defineInstructions: vi.fn((input: unknown) => input),
}));

vi.mock("eve", () => ({
  defineDynamic: (handler: (ctx: any) => Promise<unknown>) => {
    mocks.handler = handler;
    return handler;
  },
}));
vi.mock("eve/instructions", () => ({
  defineInstructions: mocks.defineInstructions,
}));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withTransaction,
}));
vi.mock("../../src/intelligence/model-knowledge-publication-store.js", () => ({
  createModelKnowledgePublicationStore: () => ({
    retrieveActive: mocks.retrieveActive,
  }),
}));
vi.mock("../../src/intelligence/workspace-memory-context.js", () => ({
  resolveWorkspaceMemoryCaller: mocks.resolveCaller,
}));

import dynamicInstructions from "./model-knowledge.js";

const caller = {
  userSubject: "academy-user",
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
};

const publication = {
  id: "30000000-0000-4000-8000-000000000003",
  tenantId: caller.tenantId,
  workspaceId: caller.workspaceId,
  targetModelId: "local/qwen3.5:9b",
  content: "Use the verified repository convention.",
  authorId: "academy-author",
  validatorId: "independent-reviewer",
  validation: "validated" as const,
  confidence: 0.95,
  verifiedAt: "2026-12-29T08:00:00.000Z",
  evidence: [{
    sourceId: "test:repository-convention",
    kind: "test_backed" as const,
    observedAt: "2026-12-29T07:55:00.000Z",
  }],
};

function context(modelId: string) {
  return {
    model: { id: modelId },
    session: { auth: { current: { subject: caller.userSubject } } },
  };
}

describe("request-time Academy model instructions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handler = null;
    mocks.resolveCaller.mockReturnValue(caller);
    mocks.withTransaction.mockImplementation(async (_scope, work) => work({ query: vi.fn() }));
    mocks.retrieveActive.mockResolvedValue([publication]);
  });

  it("retrieves and injects only knowledge for the model selected on this inference request", async () => {
    const result = await (dynamicInstructions as unknown as (ctx: unknown) => Promise<unknown>)(
      context("local/qwen3.5:9b"),
    );

    expect(mocks.resolveCaller).toHaveBeenCalled();
    expect(mocks.withTransaction).toHaveBeenCalledWith({
      userSubject: caller.userSubject,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
    }, expect.any(Function));
    expect(mocks.retrieveActive).toHaveBeenCalledWith({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      modelId: "local/qwen3.5:9b",
      limit: 100,
    });
    expect(result).toMatchObject({ role: "system" });
    expect(JSON.stringify(result)).toContain(publication.content);
  });

  it("rechecks publications on every request so a revocation affects the next inference", async () => {
    mocks.retrieveActive
      .mockResolvedValueOnce([publication])
      .mockResolvedValueOnce([]);

    const run = dynamicInstructions as unknown as (ctx: unknown) => Promise<unknown>;
    const first = await run(context("local/qwen3.5:9b"));
    const second = await run(context("local/qwen3.5:9b"));

    expect(JSON.stringify(first)).toContain(publication.content);
    expect(second).toBeNull();
    expect(mocks.retrieveActive).toHaveBeenCalledTimes(2);
  });

  it("does not inject knowledge when the selected model differs from the publication target", async () => {
    mocks.retrieveActive.mockResolvedValue([]);
    const result = await (dynamicInstructions as unknown as (ctx: unknown) => Promise<unknown>)(
      context("cloud/another-model"),
    );

    expect(mocks.retrieveActive).toHaveBeenCalledWith(expect.objectContaining({
      modelId: "cloud/another-model",
    }));
    expect(result).toBeNull();
  });

  it("fails closed when authenticated workspace context or model identity is missing", async () => {
    mocks.resolveCaller.mockReturnValue(null);
    const run = dynamicInstructions as unknown as (ctx: unknown) => Promise<unknown>;
    await expect(run(context("local/qwen3.5:9b"))).resolves.toBeNull();
    await expect(run({
      session: { auth: { current: { subject: caller.userSubject } } },
      model: {},
    })).resolves.toBeNull();
    expect(mocks.retrieveActive).not.toHaveBeenCalled();
  });
});
