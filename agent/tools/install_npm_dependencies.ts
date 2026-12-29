import { isVercelExecutionProviderEnabled } from "../../src/sandbox/execution-provider.js";
import { defineTool } from "eve/tools";
import { ALLOW_METERED_EXECUTION, assertMeteredExecutionAllowed, denyMeteredExecution } from "../../src/security/spend-policy.js";
import { z } from "zod";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";
import {
  installNpmDependenciesInIsolatedSandbox,
  type OfflineInstallReport,
} from "../../src/sandbox/npm-offline-install.js";
import {
  isSensitiveWorkspacePath,
  isNodeTestFile,
  MAX_ISOLATED_TEST_BYTES,
  MAX_ISOLATED_TEST_FILES,
} from "../../src/sandbox/isolated-node-tests.js";
import { validateWorkspaceText, workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { validateWorkspaceProvenance as validateWorkspaceCommitProvenance } from "../../src/sandbox/workspace-provenance.js";
import {
  getNpmDependencyBundle,
  getNpmInstallPlan,
} from "../lib/npm-dependency-state.js";
import {
  getWorkspaceBaseline,
  getWorkspaceFileRecord,
  listRegisteredWorkspaceFiles,
} from "../lib/workspace-baselines.js";
import { isWorkspaceRevisionCurrent } from "../lib/workspace-revisions.js";
import { withWorkspaceSnapshotLock } from "../lib/workspace-operation.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  planId: z.string().regex(/^[a-f0-9]{64}$/i),
  bundleId: z.string().min(1).max(256),
  workspaceRevision: z.number().int().nonnegative(),
  workspaceDatabaseRevision: z.number().int().nonnegative(),
});

type InstallInput = z.infer<typeof inputSchema>;

function findInstallContext(input: InstallInput) {
  const repository = parseRepositoryTarget(input.repository).canonical;
  const commitSha = input.commitSha.toLowerCase();
  const planId = input.planId.toLowerCase();
  const plan = getNpmInstallPlan(repository, commitSha, planId);
  const bundle = getNpmDependencyBundle(repository, commitSha, planId);
  if (
    !plan ||
    plan.status !== "ready" ||
    plan.lockfileVersion !== 3 ||
    !plan.requiresUserApproval ||
    plan.planId !== planId ||
    !bundle ||
    bundle.bundleId !== input.bundleId ||
    bundle.packageCount !== plan.packageCount ||
    bundle.npmCliVersion !== plan.packageManager?.split("@")[1]?.split("+")[0] ||
    !/^[a-f0-9]{64}$/.test(bundle.npmCliSha256)
  ) {
    return null;
  }
  return { repository, commitSha, planId, plan, bundle };
}

function validateRegisteredWorkspaceProvenance(
  repository: string,
  commitSha: string,
  paths: string[],
): string | undefined {
  const records = paths.map((path) => {
    const record = getWorkspaceFileRecord(repository, path);
    const baseline = getWorkspaceBaseline(repository, path);
    return {
      repository: record?.repository ?? "",
      path: record?.path ?? path,
      hasBaseline: record?.hasBaseline ?? false,
      ...(baseline ? { baselineCommitSha: baseline.commitSha } : {}),
    };
  });
  return validateWorkspaceCommitProvenance(repository, commitSha, records);
}

function approvalPrompt(input: InstallInput): string {
  const context = findInstallContext(input);
  if (!context) {
    return "Approve offline npm installation? The matching dependency plan or verified bundle is unavailable; this call should be denied.";
  }
  const { repository, commitSha, plan, bundle } = context;
  const workspacePaths = listRegisteredWorkspaceFiles(repository);
  const packageLines = plan.packages.map((item) =>
    `- ${item.name}@${item.version}${item.hasInstallScript ? " (install script disabled)" : ""}`,
  );
  const workspacePathLines = workspacePaths.slice(0, 30).map((path) => `- ${path}`);
  if (workspacePaths.length > workspacePathLines.length) {
    workspacePathLines.push(`- ...and ${workspacePaths.length - workspacePathLines.length} more registered files`);
  }
  return [
    `Approve installing and testing the staged project ${repository}@${commitSha}?`,
    `Approved session workspace revision: ${input.workspaceRevision}`,
    `Approved durable workspace revision: ${input.workspaceDatabaseRevision}`,
    `Dependency plan: ${plan.planId}`,
    `Verified bundle: ${bundle.bundleId}`,
    `Packages: ${bundle.packageCount}`,
    `Registered workspace files to transfer: ${workspacePaths.length}`,
    ...workspacePathLines,
    "",
    "Packages:",
    ...packageLines,
    "",
    `Bundle size: ${bundle.compressedBytes} compressed bytes; ${bundle.expandedBytes} expanded bytes`,
    `Package manager: ${plan.packageManager}`,
    `Verified npm CLI: ${bundle.npmCliVersion} (SHA-256 ${bundle.npmCliSha256})`,
    `Node engine: ${plan.nodeEngine ?? "not specified"}`,
    `Dependency packages declaring install scripts: ${plan.installScriptPackageCount}`,
    `Root lifecycle scripts to skip: ${plan.rootLifecycleScripts.join(", ") || "none"}`,
    "",
    "This copies only the selected repository's registered working files into a fresh disposable microVM.",
    "This uses the optional metered Vercel Sandbox provider; charges may apply. It is disabled unless the operator explicitly sets ENGINEERING_DIRECTOR_EXECUTION_PROVIDER=vercel.",
    `It extracts the approved npm@${bundle.npmCliVersion} CLI archive, verifies its exact version, runs npm ci offline with all lifecycle scripts disabled, then runs only node --test.`,
    "Project test code will execute as untrusted code inside the microVM with deny-all network access and no credentials.",
    "No arbitrary shell command, npm run script, or general build command will run.",
  ].join("\n");
}

function blockedReport(
  input: InstallInput,
  repository: string,
  reason: string,
): OfflineInstallReport {
  return {
    status: "blocked",
    repository,
    commitSha: input.commitSha.toLowerCase(),
    planId: input.planId.toLowerCase(),
    bundleId: input.bundleId,
    packageCount: 0,
    installScriptPackageCount: 0,
    rootLifecycleScriptsSkipped: [],
    warnings: [],
    filesTransferred: 0,
    bytesTransferred: 0,
    nodeVersion: null,
    npmVersion: null,
    installExitCode: null,
    testExitCode: null,
    installStdout: "",
    installStderr: "",
    testStdout: "",
    testStderr: "",
    installOutputTruncated: false,
    testOutputTruncated: false,
    durationMs: 0,
    reason,
  };
}

export default defineTool({
  description: "Install dependencies from a previously verified npm bundle and run the project's fixed Node test suite. This action always requires human approval. It reads only files registered in the selected repository's Eve session workspace, transfers no original baselines or sibling workspaces, restores a verified bundle snapshot into a fresh deny-network microVM, checks every dependency artifact and the exact npm CLI archive, extracts that pinned npm version in isolation, verifies the Node/npm versions, runs npm ci --offline --ignore-scripts through the extracted CLI, then runs node --test. Project test code is untrusted and executes only inside the disposable microVM.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      if (!ALLOW_METERED_EXECUTION) return denyMeteredExecution("Vercel Sandbox npm dependency installation");
      if (process.env.VERCEL !== "1" || !isVercelExecutionProviderEnabled()) {
        return { type: "denied", reason: "This approved workflow requires the explicitly enabled metered Vercel Sandbox provider in the hosted runtime." };
      }
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) {
        return { type: "denied", reason: "The offline npm install request is invalid." };
      }
      try {
        const context = findInstallContext(parsed.data);
        if (!context) {
          return {
            type: "denied",
            reason: "No matching source-bound npm plan and verified bundle exist in this session. Acquire a bundle first.",
          };
        }
        if (!isWorkspaceRevisionCurrent(context.repository, parsed.data.workspaceRevision)) {
          return { type: "denied", reason: "The workspace revision is stale or a workspace mutation is in progress. Read the current revision and request approval again." };
        }
        const paths = listRegisteredWorkspaceFiles(context.repository);
        const provenanceError = validateRegisteredWorkspaceProvenance(
          context.repository,
          context.commitSha,
          paths,
        );
        if (
          provenanceError ||
          paths.length > MAX_ISOLATED_TEST_FILES ||
          paths.some(isSensitiveWorkspacePath) ||
          paths.some((path) => path.split("/").some((segment) =>
            segment.toLowerCase() === "node_modules" || segment.toLowerCase() === ".npmrc"
          )) ||
          !paths.includes("package.json") ||
          !paths.includes("package-lock.json") ||
          !paths.some(isNodeTestFile)
        ) {
          return {
            type: "denied",
            reason: provenanceError ?? "The registered workspace is missing required package/test files or contains too many files, sensitive paths, or pre-existing node_modules content.",
          };
        }
        return "user-approval";
      } catch {
        return { type: "denied", reason: "The repository target or stored dependency bundle is invalid." };
      }
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute({
    assertMeteredExecutionAllowed("Vercel Sandbox npm dependency installation"); repository, commitSha, planId, bundleId, workspaceRevision, workspaceDatabaseRevision }, ctx) {
    if (process.env.VERCEL !== "1" || !isVercelExecutionProviderEnabled()) {
      throw new Error("Dependency-enabled isolated execution requires the explicitly enabled metered Vercel Sandbox provider in the hosted runtime.");
    }

    const request = { repository, commitSha, planId, bundleId, workspaceRevision, workspaceDatabaseRevision };
    const context = findInstallContext(request);
    if (!context) {
      throw new Error("The approved dependency plan or bundle no longer matches this request.");
    }
    if (!isWorkspaceRevisionCurrent(context.repository, workspaceRevision)) {
      return blockedReport(request, context.repository, "The approved session workspace revision is stale or a workspace mutation is in progress. Request fresh approval.");
    }

    let files: Array<{ path: string; content: string }>;
    try {
      files = await withWorkspaceSnapshotLock(
        ctx,
        workspaceDatabaseRevision,
        async () => {
          const paths = listRegisteredWorkspaceFiles(context.repository);
          const provenanceError = validateRegisteredWorkspaceProvenance(
            context.repository,
            context.commitSha,
            paths,
          );
          if (provenanceError) throw new Error(provenanceError);
          if (paths.length > MAX_ISOLATED_TEST_FILES) {
            throw new Error("The workspace exceeds the 400-file isolated transfer limit.");
          }
          if (paths.some(isSensitiveWorkspacePath)) {
            throw new Error("The workspace contains a credential-bearing path; isolated execution is blocked before file contents are read.");
          }
          if (paths.some((path) =>
            path.split("/").some((segment) => segment.toLowerCase() === "node_modules")
          )) {
            throw new Error("Pre-existing node_modules content is not accepted; dependencies must come only from the verified bundle.");
          }

          const parentSandbox = await ctx.getSandbox();
          const snapshot: Array<{ path: string; content: string }> = [];
          let totalBytes = 0;
          for (const path of paths) {
            const target = workspaceFilePath(context.repository, path);
            const content = await parentSandbox.readTextFile({ path: target.path });
            if (content === null) {
              throw new Error("A registered workspace file is missing; refusing to execute an incomplete project snapshot.");
            }
            totalBytes += validateWorkspaceText(content);
            if (totalBytes > MAX_ISOLATED_TEST_BYTES) {
              throw new Error("The workspace exceeds the 20 MB isolated transfer limit.");
            }
            snapshot.push({ path, content });
          }

          if (!isWorkspaceRevisionCurrent(context.repository, workspaceRevision)) {
            throw new Error("The session workspace changed while its approved snapshot was being collected. No installation or tests were executed.");
          }
          return snapshot;
        },
      );
    } catch (error) {
      return blockedReport(
        request,
        context.repository,
        error instanceof Error ? error.message : "The approved workspace snapshot could not be collected safely.",
      );
    }

    return installNpmDependenciesInIsolatedSandbox({
      repository: context.repository,
      commitSha: context.commitSha,
      planId: context.planId,
      bundleId: context.bundle.bundleId,
      files,
      signal: ctx.abortSignal,
    });
  },
});
