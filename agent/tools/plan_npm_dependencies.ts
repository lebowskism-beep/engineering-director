import { defineTool } from "eve/tools";
import { z } from "zod";
import { createNpmInstallPlanFromCommit, defaultNpmInstallPlanDependencies } from "../../src/sandbox/npm-install-plan-service.js";
import { storeNpmInstallPlan } from "../lib/npm-dependency-state.js";

export default defineTool({
  description: "Create a read-only npm dependency installation plan from package.json and package-lock.json fetched directly from the same immutable GitHub commit. It validates the npm version pin, lockfile version, package count, registry origins, resolved URLs, and strong integrity metadata. It reports package names/versions and lifecycle-script flags but never downloads, extracts, installs, or executes packages. A ready plan is stored in session state and can be used by separate artifact-acquisition and installation tools, each of which requires fresh human approval.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  }),
  async execute({ repository, commitSha }) {
    const plan = await createNpmInstallPlanFromCommit(
      { repository, commitSha },
      defaultNpmInstallPlanDependencies,
    );
    storeNpmInstallPlan(plan);
    return plan;
  },
});
