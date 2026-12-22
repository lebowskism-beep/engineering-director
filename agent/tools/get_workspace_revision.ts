import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";
import { getWorkspaceRevision } from "../lib/workspace-revisions.js";
import { getCallerWorkspaceDatabaseRevisionState } from "../lib/workspace-operation.js";

export default defineTool({
  description: "Read both the session-local revision and the durable tenant-scoped workspace revision. Pass both exact values to approval-gated test/install tools; the durable revision detects changes made from other sessions.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
  }),
  async execute({ repository }, ctx) {
    const canonicalRepository = requireWorkspaceRepository(ctx, repository).repositoryUrl;
    const state = getWorkspaceRevision(canonicalRepository);
    const databaseState = await getCallerWorkspaceDatabaseRevisionState(ctx, canonicalRepository);
    return {
      repository: canonicalRepository,
      revision: state.revision,
      databaseRevision: databaseState.revision,
      stable: state.activeMutations === 0,
      durableStable: databaseState.stable,
      activeOperationLeaseValid: databaseState.leaseValid,
      activeMutations: state.activeMutations,
    };
  },
});
