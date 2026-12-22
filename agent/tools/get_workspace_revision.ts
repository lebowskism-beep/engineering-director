import { defineTool } from "eve/tools";
import { z } from "zod";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { getWorkspaceRevision } from "../lib/workspace-revisions.js";

export default defineTool({
  description: "Read the current trusted revision of one repository's session workspace. Pass this exact revision to an approval-gated test or install tool. A revision is unstable while a workspace write or staging operation is in progress.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
  }),
  execute({ repository }) {
    const canonicalRepository = workspaceFilePath(repository, "README.md").repository;
    const state = getWorkspaceRevision(canonicalRepository);
    return {
      repository: canonicalRepository,
      revision: state.revision,
      stable: state.activeMutations === 0,
      activeMutations: state.activeMutations,
    };
  },
});
