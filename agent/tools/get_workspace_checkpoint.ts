import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { requireExternalAgentGrantIfNeeded } from "../../src/auth/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import {
  getLatestCommittedWorkspaceSnapshot,
  WorkspaceSnapshotError,
} from "../../src/db/workspace-snapshots.js";
import { getCallerWorkspaceDatabaseRevisionState } from "../lib/workspace-operation.js";
import { getWorkspaceRevision } from "../lib/workspace-revisions.js";

export default defineTool({
  description: "Read the latest committed durable checkpoint for the selected workspace. Returns its snapshot ID, source revision, repository, size, and integrity hashes so the agent can explain or request an approved restore. It does not download or modify files.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const caller = requireWorkspaceCaller(ctx);
    const repositoryState = await getCallerWorkspaceDatabaseRevisionState(ctx);
    if (!repositoryState.stable || repositoryState.leaseValid !== null) {
      throw new Error("A workspace operation is active. Wait until it finishes before inspecting checkpoints.");
    }
    const localState = getWorkspaceRevision(repositoryState.repository);
    try {
      const latest = await withAuthenticatedWorkspaceTransaction(
        { userSubject: caller.userSubject, tenantId: caller.tenantId, workspaceId: caller.workspaceId },
        async (client) => {
          await requireExternalAgentGrantIfNeeded(ctx, caller, client, "project.read");
          return getLatestCommittedWorkspaceSnapshot(client, {
          tenantId: caller.tenantId,
          workspaceId: caller.workspaceId,
          userSubject: caller.userSubject,
          });
        },
      );
      if (latest.repository !== repositoryState.repository) {
        throw new Error("The latest checkpoint does not match the selected workspace repository.");
      }
      return {
        hasCheckpoint: true,
        repository: latest.repository,
        snapshotId: latest.snapshot.id,
        checkpointRevision: latest.snapshot.workspaceRevision,
        workspaceDatabaseRevision: latest.currentWorkspaceRevision,
        sourceCommit: latest.snapshot.sourceCommit,
        fileCount: latest.snapshot.fileCount,
        byteCount: latest.snapshot.byteCount,
        archiveSha256: latest.snapshot.archiveSha256,
        manifestSha256: latest.snapshot.manifestSha256,
        status: latest.snapshot.status,
        sessionWorkspaceRevision: localState.revision,
      };
    } catch (error) {
      if (error instanceof WorkspaceSnapshotError && error.code === "snapshot_not_found") {
        return {
          hasCheckpoint: false,
          repository: repositoryState.repository,
          workspaceDatabaseRevision: repositoryState.revision,
          sourceCommit: repositoryState.repositoryCommit,
          sessionWorkspaceRevision: localState.revision,
        };
      }
      throw error;
    }
  },
});
