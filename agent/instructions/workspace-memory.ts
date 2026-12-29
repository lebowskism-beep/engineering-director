import { defineDynamic } from "eve";
import { defineInstructions } from "eve/instructions";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { createProjectMemoryStore } from "../../src/intelligence/project-memory-store.js";
import { rankProjectMemory } from "../../src/intelligence/project-memory-search.js";
import {
  formatWorkspaceMemoryContext,
  resolveConversationContext,
  selectWorkspaceMemoryContextRecords,
  resolveWorkspaceMemoryCaller,
  type WorkspaceMemoryContextRecord,
} from "../../src/intelligence/workspace-memory-context.js";

export default defineDynamic(async (ctx) => {
  if (!ctx.turn) return null;

  const caller = resolveWorkspaceMemoryCaller(ctx.session.auth.current);
  if (!caller) return null;

  const conversation = resolveConversationContext(await ctx.messages());
  if (!conversation) return null;

  try {
    const memories = await ctx.memo(
      ["workspace-memory", ctx.turn.id, caller.principalId, caller.workspaceId],
      async () => {
        const store = createProjectMemoryStore((work) =>
          withAuthenticatedWorkspaceTransaction(
            {
              userSubject: caller.userSubject,
              tenantId: caller.tenantId,
              workspaceId: caller.workspaceId,
            },
            (client) => work(client),
          ),
        );
        const records = await store.retrieve({
          tenantId: caller.tenantId,
          workspaceId: caller.workspaceId,
          userSubject: caller.userSubject,
          allowedSensitivity: ["public", "project_confidential"],
          limit: 100,
        });
        return rankProjectMemory(records, conversation.retrievalQuery, 6).map(({ record, score }) => ({
          id: record.id,
          kind: record.kind,
          evidenceKind: record.evidenceKind,
          observedAt: record.observedAt,
          source: record.sourceId,
          ...(record.sourceRevision ? { sourceRevision: record.sourceRevision } : {}),
          relevance: Number(score.toFixed(3)),
          content: record.content.slice(0, 1_800),
        } satisfies WorkspaceMemoryContextRecord));
      },
    );

    const boundedMemories = selectWorkspaceMemoryContextRecords(memories, { maxRecords: 6, maxCharacters: 8_000, maxRecordCharacters: 1_200 });
    const content = formatWorkspaceMemoryContext(boundedMemories, conversation);
    return content ? defineInstructions({ content, role: "system" }) : null;
  } catch {
    // Memory is an optional aid. A retrieval outage must not block conversation.
    // The model still receives the native conversation history from Eve.
    return null;
  }
});
