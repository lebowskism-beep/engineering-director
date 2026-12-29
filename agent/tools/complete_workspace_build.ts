import { defineTool } from "eve/tools";
import { z } from "zod";
import { completeBuildAuthorization } from "../lib/workspace-authorization.js";

export default defineTool({
  description: "Revoke the current workspace build authorization after the requested artifact has been implemented and its acceptance criteria have been verified. This tool never creates or extends permission and does not certify the artifact by itself. Do not call it while work remains incomplete.",
  inputSchema: z.object({}),
  execute() {
    return completeBuildAuthorization();
  },
});
