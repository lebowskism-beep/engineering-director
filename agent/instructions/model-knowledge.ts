import { defineDynamic } from "eve";
import { defineInstructions } from "eve/instructions";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { assembleVerifiedModelKnowledgeContext } from "../../src/intelligence/model-knowledge-context.js";
import { createModelKnowledgePublicationStore } from "../../src/intelligence/model-knowledge-publication-store.js";
import { resolveWorkspaceMemoryCaller } from "../../src/intelligence/workspace-memory-context.js";

/**
 * Request-time Academy context injection. The selected ctx.model.id is the
 * actual model for this inference call, not a user preference or model guess.
 * Retrieval deliberately is not memoized: revocations must affect the next call.
 */
export default defineDynamic(async (ctx) => {
  const caller = resolveWorkspaceMemoryCaller(ctx.session.auth.current);
  const modelId = ctx.model?.id;
  if (!caller || typeof modelId !== "string" || modelId.length === 0) return null;

  try {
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
    const publications = await store.retrieveActive({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      modelId,
      limit: 100,
    });
    const context = assembleVerifiedModelKnowledgeContext(publications, {
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      modelId,
    });
    return context.content
      ? defineInstructions({ content: context.content, role: "system" })
      : null;
  } catch {
    // Academy context is an optional augmentation. Missing data or a retrieval
    // outage fails closed to ordinary inference without blocking conversation.
    return null;
  }
});
