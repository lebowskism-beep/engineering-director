import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { createModelKnowledgePublicationStore } from "../../src/intelligence/model-knowledge-publication-store.js";

const inputSchema = z.object({
  insightId: z.string().uuid(),
  expectedClaim: z.string().trim().min(1).max(16_000),
  targetModelId: z.string().trim().min(1).max(200),
});

type Input = z.infer<typeof inputSchema>;

function approvalPrompt(input: Input): string {
  return [
    "Independently review and publish this Academy insight to the exact model below?",
    "",
    "Persisted insight ID: " + input.insightId,
    "Exact claim to be reviewed:",
    input.expectedClaim,
    "",
    "Target model ID: " + input.targetModelId,
    "",
    "If approved, this action records your authenticated identity as the independent reviewer and publishes the claim only if:",
    "- you are an active, non-viewer member of this workspace;",
    "- you are not the original insight author;",
    "- the persisted claim exactly matches the claim shown above;",
    "- the source snapshot identity and checksum match;",
    "- evidence references and timestamps validate;",
    "- confidence and evidence meet Academy promotion rules.",
    "",
    "This does not train model weights. It makes the validated claim eligible for request-time context injection into this exact model.",
    "Approve only after inspecting the underlying source evidence. This action is not reversible by editing the publication; revocation is a separate append-only operation.",
  ].join("\n");
}

export default defineTool({
  description: "Independently review a proposed Academy insight and publish it to one exact model. Requires explicit user approval of the exact claim and model. The authenticated reviewer must differ from the original author; database validation rechecks the persisted claim, source snapshot, checksum, evidence, timestamps, confidence, and workspace scope atomically. Use only after the reviewer has inspected the source evidence. Does not update model weights.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) return { type: "denied", reason: "The Academy review request is invalid." };
      return "user-approval";
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute(input, ctx) {
    const caller = requireWorkspaceCaller(ctx);
    const store = createModelKnowledgePublicationStore((work) =>
      withAuthenticatedWorkspaceTransaction(
        {
          userSubject: caller.userSubject,
          tenantId: caller.tenantId,
          workspaceId: caller.workspaceId,
        },
        (client) => work(client),
      ),
    );
    const result = await store.reviewAndPublish({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      insightId: input.insightId,
      modelId: input.targetModelId,
      expectedClaim: input.expectedClaim,
    });
    return {
      status: "independently_reviewed_and_published",
      ...result,
      reviewerSubject: caller.userSubject,
      scope: "current_authenticated_workspace",
      modelWeightsChanged: false,
      nextInference: "The publication is eligible for request-time injection only when this exact model ID is selected; the next request rechecks active publication and revocation state.",
    };
  },
});
