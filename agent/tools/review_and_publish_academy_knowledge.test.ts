import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tool: null as any,
  caller: {
    userSubject: "independent-reviewer",
    tenantId: "10000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000002",
  },
  transaction: vi.fn(),
  reviewAndPublish: vi.fn(),
}));

vi.mock("eve/tools", () => ({
  defineTool: (tool: unknown) => {
    mocks.tool = tool;
    return tool;
  },
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceCaller: () => mocks.caller,
}));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.transaction,
}));
vi.mock("../../src/intelligence/model-knowledge-publication-store.js", () => ({
  createModelKnowledgePublicationStore: () => ({
    reviewAndPublish: mocks.reviewAndPublish,
  }),
}));

import reviewTool from "./review_and_publish_academy_knowledge.js";

const input = {
  insightId: "30000000-0000-4000-8000-000000000003",
  expectedClaim: "The repository requires all workspace writes to be tenant scoped.",
  targetModelId: "local/qwen3.5:9b",
};

describe("approval-gated Academy review tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (_scope, work) => work({ query: vi.fn() }));
    mocks.reviewAndPublish.mockResolvedValue({
      publicationId: "40000000-0000-4000-8000-000000000004",
      insightId: input.insightId,
      modelId: input.targetModelId,
      verifiedAt: "2026-12-29T08:00:00.000Z",
    });
  });

  it("requires explicit user approval and shows the exact claim and target model", () => {
    const tool = reviewTool as any;
    expect(tool.approval.request({ toolInput: input })).toBe("user-approval");
    const prompt = tool.approval.prompt({ input });
    expect(prompt).toContain(input.expectedClaim);
    expect(prompt).toContain(input.targetModelId);
    expect(prompt).toContain("source evidence");
  });

  it("denies malformed requests before approval", () => {
    const tool = reviewTool as any;
    expect(tool.approval.request({ toolInput: { ...input, targetModelId: "" } })).toMatchObject({
      type: "denied",
    });
  });

  it("passes the exact approved claim and authenticated workspace identity to atomic review", async () => {
    const tool = reviewTool as any;
    const result = await tool.execute(input, { session: { id: "session-1" } });
    expect(mocks.transaction).toHaveBeenCalledWith({
      userSubject: mocks.caller.userSubject,
      tenantId: mocks.caller.tenantId,
      workspaceId: mocks.caller.workspaceId,
    }, expect.any(Function));
    expect(mocks.reviewAndPublish).toHaveBeenCalledWith({
      tenantId: mocks.caller.tenantId,
      workspaceId: mocks.caller.workspaceId,
      userSubject: mocks.caller.userSubject,
      insightId: input.insightId,
      modelId: input.targetModelId,
      expectedClaim: input.expectedClaim,
    });
    expect(result).toMatchObject({
      status: "independently_reviewed_and_published",
      reviewerSubject: mocks.caller.userSubject,
      modelWeightsChanged: false,
    });
  });
});
