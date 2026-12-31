import { defineTool } from "eve/tools";
import { z } from "zod";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";

export default defineTool({
  description: "Validate and normalize a GitHub repository identifier before a future repository operation. This does not access GitHub.",
  inputSchema: z.object({ repository: z.string().min(1).max(500) }),
  execute({ repository }) { return parseRepositoryTarget(repository); },
});
