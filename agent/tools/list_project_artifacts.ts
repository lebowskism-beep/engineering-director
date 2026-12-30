import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { APPRENTICE_OAUTH_TOOL_SCOPES, requireOAuthToolScopesIfExternalClient } from "../../src/auth/oauth-tool-scopes.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { listProjectArtifacts } from "../../src/db/project-artifacts.js";
import { resolveAgentModelRoutingMode } from "../lib/direct-models.js";

export default defineTool({
  description: "List finalized deliverables for one durable project run in the currently authenticated workspace. Returns verified registry metadata, producer attribution, source revision, validation evidence and acceptance state, but never storage credentials, object keys, or artifact bytes. Use when discussing what Apprentice has actually produced or when preparing a handoff to Nova. Project-confidential records are available only through the configured local model route. Tenant, workspace and user identity come exclusively from the authenticated session.",
  inputSchema: z.object({
    orchestrationId: z.string().uuid(),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  async execute({ orchestrationId, limit }, ctx) {
    if (resolveAgentModelRoutingMode() !== "local") {
      return {
        available: false,
        reason: "project_confidential_requires_local_route",
        message: "Project artifact metadata is project-confidential and is available only through the configured local model route. No hosted or metered fallback was used.",
      };
    }
    const caller = requireWorkspaceCaller(ctx);
    requireOAuthToolScopesIfExternalClient(ctx, APPRENTICE_OAUTH_TOOL_SCOPES.artifactRead);
    const artifacts = await withAuthenticatedWorkspaceTransaction(
      {
        userSubject: caller.userSubject,
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
      },
      (client) => listProjectArtifacts(client, {
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        orchestrationId,
        limit,
      }),
    );
    return {
      available: true,
      scope: "current_authenticated_workspace",
      orchestrationId,
      count: artifacts.length,
      artifacts: artifacts.map((artifact) => ({
        artifactId: artifact.artifactId,
        artifactName: artifact.artifactName,
        version: artifact.version,
        filename: artifact.filename,
        mediaType: artifact.mediaType,
        byteSize: artifact.byteSize,
        sha256: artifact.sha256,
        sourceCommit: artifact.sourceCommit,
        sourceSnapshotSha256: artifact.sourceSnapshotSha256,
        producingLane: artifact.producingLane,
        validation: artifact.validation,
        acceptanceStatus: artifact.acceptanceStatus,
        acceptanceNote: artifact.acceptanceNote,
        acceptedBySubject: artifact.acceptedBySubject,
        acceptedAt: artifact.acceptedAt,
        createdAt: artifact.createdAt,
      })),
      instruction: "A registry entry proves that bytes were uploaded, read back and hash-verified before finalization. It does not by itself prove the artifact works. Distinguish user-uploaded files from worker-produced outputs, and distinguish pending acceptance from passed validation. Use the authenticated artifact download UI or approved retrieval path to inspect bytes; never invent test results from metadata.",
    };
  },
});
