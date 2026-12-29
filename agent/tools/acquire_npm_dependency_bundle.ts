import { isVercelExecutionProviderEnabled } from "../../src/sandbox/execution-provider.js";
import { defineTool } from "eve/tools";
import { ALLOW_METERED_EXECUTION, assertMeteredExecutionAllowed, denyMeteredExecution } from "../../src/security/spend-policy.js";
import { z } from "zod";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";
import {
  acquireNpmDependencyBundle,
} from "../../src/sandbox/npm-dependency-bundle.js";
import {
  createVercelNpmDependencyBundleDependencies,
} from "../../src/sandbox/vercel-npm-bundle-transaction.js";
import {
  getNpmInstallPlan,
  storeNpmDependencyBundle,
} from "../lib/npm-dependency-state.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  planId: z.string().regex(/^[a-f0-9]{64}$/i),
});

type AcquisitionInput = z.infer<typeof inputSchema>;

function findPlan(input: AcquisitionInput) {
  const repository = parseRepositoryTarget(input.repository).canonical;
  return getNpmInstallPlan(
    repository,
    input.commitSha.toLowerCase(),
    input.planId.toLowerCase(),
  );
}

function approvalPrompt(input: AcquisitionInput): string {
  const plan = findPlan(input);
  if (!plan || plan.status !== "ready") {
    return "Approve npm dependency acquisition? The stored immutable plan could not be found; this call should be denied.";
  }

  const packageLines = plan.packages.map((item) =>
    `- ${item.name}@${item.version}${item.hasInstallScript ? " (declares an install script; scripts will not run)" : ""}`,
  );

  return [
    `Approve downloading and verifying ${plan.packageCount} npm packages for ${plan.repository}@${plan.commitSha}?`,
    `Package manager: ${plan.packageManager}`,
    `The exact npm CLI archive is acquired and pinned into the same immutable bundle.`,
    `Node engine: ${plan.nodeEngine ?? "not specified"}`,
    `Plan ID: ${plan.planId}`,
    "",
    "Packages:",
    ...packageLines,
    "",
    "This action downloads package archives through the trusted fixed-registry broker, verifies their integrity, preflights them in a deny-network microVM, and creates a temporary Vercel snapshot.",
    "This uses the optional metered Vercel Sandbox provider; charges may apply. It is disabled unless the operator explicitly sets ENGINEERING_DIRECTOR_EXECUTION_PROVIDER=vercel.",
    "Maximum bundle budget: 200 MiB compressed and 500 MiB expanded.",
    "No package installation, lifecycle scripts, or project code will run during this action.",
    "Vercel snapshots are temporary storage, not permanent backups.",
  ].join("\n");
}

export default defineTool({
  description: "Acquire and verify every npm package in a previously reviewed immutable npm dependency plan. This action always requires human approval and an explicitly enabled, potentially metered Vercel Sandbox provider. It downloads from the fixed public npm registry through trusted server-side code, verifies SRI against the bytes, preflights archives inside a deny-network Vercel microVM, and stores a temporary snapshot. It does not install packages or execute project code.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      if (!ALLOW_METERED_EXECUTION) return denyMeteredExecution("Vercel Sandbox npm dependency acquisition");
      if (process.env.VERCEL !== "1" || !isVercelExecutionProviderEnabled()) {
        return { type: "denied", reason: "This approved workflow requires the explicitly enabled metered Vercel Sandbox provider in the hosted runtime." };
      }
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) {
        return { type: "denied", reason: "The npm acquisition request is invalid." };
      }
      try {
        const plan = findPlan(parsed.data);
        if (
          !plan ||
          plan.status !== "ready" ||
          !plan.requiresUserApproval ||
          plan.planId !== parsed.data.planId.toLowerCase()
        ) {
          return {
            type: "denied",
            reason: "No matching ready immutable npm plan exists in this session. Create and review a new plan first.",
          };
        }
        return "user-approval";
      } catch {
        return { type: "denied", reason: "The repository target or stored npm plan is invalid." };
      }
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute({
    assertMeteredExecutionAllowed("Vercel Sandbox npm dependency acquisition"); repository, commitSha, planId }, ctx) {
    if (process.env.VERCEL !== "1" || !isVercelExecutionProviderEnabled()) {
      throw new Error("npm dependency acquisition requires the explicitly enabled metered Vercel Sandbox provider in the hosted runtime.");
    }
    const canonicalRepository = parseRepositoryTarget(repository).canonical;
    const normalizedCommit = commitSha.toLowerCase();
    const normalizedPlanId = planId.toLowerCase();
    const plan = getNpmInstallPlan(canonicalRepository, normalizedCommit, normalizedPlanId);
    if (
      !plan ||
      plan.status !== "ready" ||
      !plan.requiresUserApproval ||
      plan.planId !== normalizedPlanId
    ) {
      throw new Error("The approved npm dependency plan is no longer available or no longer matches this request.");
    }

    const result = await acquireNpmDependencyBundle(
      {
        repository: canonicalRepository,
        commitSha: normalizedCommit,
        planId: normalizedPlanId,
      },
      createVercelNpmDependencyBundleDependencies(),
      { signal: ctx.abortSignal },
    );

    if (result.status === "acquired") {
      storeNpmDependencyBundle({
        repository: result.repository,
        commitSha: result.commitSha,
        planId: result.planId,
        bundleId: result.bundleId,
        packageCount: result.packageCount,
        compressedBytes: result.compressedBytes,
        expandedBytes: result.expandedBytes,
        npmCliVersion: result.npmCli.version,
        npmCliSha256: result.npmCli.sha256,
      });
    }
    return result;
  },
});
