import { createHash } from "node:crypto";
import { defineTool } from "eve/tools";
import { assertMeteredExecutionAllowed } from "../../src/security/spend-policy.js";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import {
  beginWorkspaceOperation,
  getCallerWorkspaceDatabaseRevisionState,
} from "../lib/workspace-operation.js";
import {
  getWorkspaceBaseline,
  getWorkspaceFileRecord,
  listRegisteredWorkspaceFiles,
} from "../lib/workspace-baselines.js";
import {
  getWorkspaceRevision,
  isWorkspaceRevisionCurrent,
} from "../lib/workspace-revisions.js";
import {
  containsHighConfidenceSecret,
  isSensitiveWorkspacePath,
} from "../../src/sandbox/isolated-node-tests.js";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";
import { validateWorkspaceProvenance } from "../../src/sandbox/workspace-provenance.js";
import type { SnapshotFileInput } from "../../src/sandbox/workspace-snapshot-archive.js";
import { requireBuildAuthorization } from "../lib/workspace-authorization.js";
import {
  OPENCODE_QWEN_TASK_BUDGET_TARGET_USD,
  OPENCODE_QWEN_MODEL_REFERENCE,
  OPENCODE_QWEN_CLI_VERSION,
  runOpenCodeQwenTask,
} from "../../src/sandbox/opencode-qwen-runtime.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  prompt: z.string().trim().min(1).max(32_000),
  workspaceRevision: z.number().int().nonnegative(),
  workspaceDatabaseRevision: z.number().int().nonnegative(),
});

type Input = z.infer<typeof inputSchema>;

function canonicalRepository(repository: string): string {
  return workspaceFilePath(repository, "README.md").repository;
}

function approvedPaths(repository: string): string[] {
  const paths = listRegisteredWorkspaceFiles(repository);
  if (paths.length < 1 || paths.length > 400) {
    throw new Error("The selected workspace must contain between 1 and 400 registered files.");
  }
  if (paths.some(isSensitiveWorkspacePath)) {
    throw new Error("The workspace contains a sensitive path. Remove it before starting OpenCode.");
  }
  return paths;
}

function assertFeatureGates(): void {
  assertMeteredExecutionAllowed("OpenCode/Qwen inference and Vercel Sandbox");
  if (process.env.VERCEL !== "1") {
    throw new Error("OpenCode with Qwen is available only in the configured hosted runtime.");
  }
  if (process.env.ED_OPENCODE_QWEN_ENABLED !== "true") {
    throw new Error("OpenCode with Qwen is disabled by the operator.");
  }
  if (process.env.ED_OPEN_WEIGHT_MODEL_ENABLED !== "true") {
    throw new Error("The hosted Qwen model route is disabled by the operator.");
  }
  if (process.env.ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED !== "true") {
    throw new Error("The provider-side Qwen spend cap has not been confirmed by the operator.");
  }
  const key = process.env.ED_OPEN_WEIGHT_OPENROUTER_API_KEY?.trim();
  if (!key || key.length > 512 || /[\r\n]/.test(key)) {
    throw new Error("The dedicated Qwen/OpenRouter credential is not configured.");
  }
}

function approvalPrompt(input: Input): string {
  const repository = canonicalRepository(input.repository);
  const paths = approvedPaths(repository);
  const shown = paths.slice(0, 25).map((path) => `- ${path}`);
  if (paths.length > shown.length) shown.push(`- ...and ${paths.length - shown.length} more files`);
  return [
    `Run OpenCode with ${OPENCODE_QWEN_MODEL_REFERENCE} against ${repository}?`,
    `Session workspace revision: ${input.workspaceRevision}`,
    `Durable workspace revision: ${input.workspaceDatabaseRevision}`,
    `Registered files transferred: ${paths.length}`,
    ...shown,
    "",
    "Task:",
    input.prompt,
    "",
    "Execution controls:",
    `- OpenCode CLI ${OPENCODE_QWEN_CLI_VERSION}, pinned Qwen model, 32k context, 4,096 output-token limit, and 8 agent steps.`,
    "- A fresh, non-persistent, one-vCPU Vercel Sandbox microVM is created for this task.",
    `- The application budget target is ${OPENCODE_QWEN_TASK_BUDGET_TARGET_USD.toFixed(2)}. This is not a hard application or provider spend cap; the operator must configure and confirm a provider-side hard cap separately.`,
    "- The VM receives only this repository's registered workspace files. Sensitive paths and high-confidence credential patterns are refused.",
    "- Bootstrap network access is removed before inference. During the task the VM can reach only OpenRouter; the dedicated credential is injected by the egress firewall and is not present inside the VM.",
    "- OpenCode cannot push, commit, change Git remotes, read/edit environment files, use web tools, or access external directories.",
    "- The task returns a bounded diff for review. It does not publish to GitHub, merge, deploy, or modify Production.",
    "- The non-persistent microVM is stopped after the task; its filesystem is discarded.",
    "",
    "This action uses metered hosted model inference and sandbox execution. Approve only if you want this task run now.",
  ].join("\n");
}

export default defineTool({
  availableInSubagents: false,
  description: "After explicit user approval, run a bounded coding task using OpenCode CLI with hosted Qwen inside a disposable Vercel Sandbox microVM. The tool transfers only registered files from the caller's authenticated tenant workspace, checks immutable commit provenance and secret paths, restricts model egress to brokered OpenRouter, and returns a bounded diff. It does not apply the diff to the session workspace or write to GitHub.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) return { type: "denied", reason: "The OpenCode task input is invalid." };
      try {
        assertFeatureGates();
        const repository = canonicalRepository(parsed.data.repository);
        if (!isWorkspaceRevisionCurrent(repository, parsed.data.workspaceRevision)) {
          return { type: "denied", reason: "The session workspace changed. Read its current revision and request approval again." };
        }
        approvedPaths(repository);
        return "user-approval";
      } catch (error) {
        return {
          type: "denied",
          reason: error instanceof Error ? error.message : "The OpenCode task is not ready.",
        };
      }
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute(input, ctx) {
    assertFeatureGates();
    const caller = requireWorkspaceCaller(ctx);
    requireBuildAuthorization(ctx.session.id, ctx.messages, `${caller.tenantId}:${caller.userSubject}`, `workspace:${caller.workspaceId}`, "modify_workspace_files");
    if (caller.tenantRole === "viewer") {
      throw new Error("An active workspace member with write access is required to run a coding task.");
    }

    const repository = canonicalRepository(input.repository);
    const sessionRevision = getWorkspaceRevision(repository);
    if (
      sessionRevision.revision !== input.workspaceRevision ||
      sessionRevision.activeMutations !== 0 ||
      !isWorkspaceRevisionCurrent(repository, input.workspaceRevision)
    ) {
      throw new Error("The approved session workspace revision is stale or currently changing. Read a fresh revision and request approval again.");
    }

    const databaseState = await getCallerWorkspaceDatabaseRevisionState(ctx);
    if (
      databaseState.repository !== repository ||
      !databaseState.stable ||
      databaseState.revision !== input.workspaceDatabaseRevision ||
      databaseState.leaseValid !== null
    ) {
      throw new Error("The approved durable workspace revision is stale, busy, or no longer authorized.");
    }

    const paths = approvedPaths(repository);
    const baselineCommits = new Set(
      paths
        .map((path) => getWorkspaceBaseline(repository, path)?.commitSha.toLowerCase())
        .filter((value): value is string => Boolean(value)),
    );
    if (baselineCommits.size > 1) {
      throw new Error("The selected workspace contains files from different immutable source commits.");
    }
    const sourceCommit = [...baselineCommits][0] ?? databaseState.repositoryCommit;
    if (!sourceCommit || !/^[a-f0-9]{40}$/i.test(sourceCommit)) {
      throw new Error("Stage at least one repository file from an immutable 40-character commit SHA before running OpenCode.");
    }

    const provenance = paths.map((path) => {
      const file = getWorkspaceFileRecord(repository, path);
      const baseline = getWorkspaceBaseline(repository, path);
      if (!file || (file.hasBaseline && !baseline)) {
        throw new Error("A registered workspace file is missing trusted baseline metadata.");
      }
      return {
        repository: file.repository,
        path: file.path,
        hasBaseline: file.hasBaseline,
        ...(baseline ? { baselineCommitSha: baseline.commitSha } : {}),
      };
    });
    const provenanceError = validateWorkspaceProvenance(repository, sourceCommit, provenance);
    if (provenanceError) throw new Error(provenanceError);

    const operation = await beginWorkspaceOperation(
      ctx as typeof ctx & { callId: string },
      "workspace_snapshot",
      {
        repository,
        promptHash: createHash("sha256").update(input.prompt, "utf8").digest("hex"),
        workspaceRevision: input.workspaceRevision,
        workspaceDatabaseRevision: input.workspaceDatabaseRevision,
        sourceCommit,
      },
    );
    if (operation.status === "replay") {
      return {
        ...operation.result,
        replayed: true,
        note: "This tool call already completed. The original diff was returned in the earlier assistant response.",
      };
    }

    const leaseRenewalController = new AbortController();
    let leaseRenewalError: unknown;
    const signal = ctx.abortSignal
      ? AbortSignal.any([ctx.abortSignal, leaseRenewalController.signal])
      : leaseRenewalController.signal;
    let renewalInFlight: Promise<void> | null = null;
    const leaseRenewalTimer = setInterval(() => {
      if (renewalInFlight) return;
      renewalInFlight = operation.renewBeforeWrite().catch((error: unknown) => {
        leaseRenewalError = error;
        leaseRenewalController.abort(error);
      }).finally(() => {
        renewalInFlight = null;
      });
    }, 60_000);

    try {
      const sandbox = await ctx.getSandbox();
      const files: SnapshotFileInput[] = [];
      let totalBytes = 0;
      for (let index = 0; index < paths.length; index += 1) {
        if (index % 20 === 0) await operation.renewBeforeWrite();
        const path = paths[index]!;
        const target = workspaceFilePath(repository, path);
        const content = await sandbox.readTextFile({ path: target.path });
        if (content === null) {
          throw new Error("A registered workspace file is missing. OpenCode was not started.");
        }
        totalBytes += validateWorkspaceText(content);
        if (totalBytes > 20_000_000) {
          throw new Error("The selected workspace exceeds the 20 MB transfer limit.");
        }
        if (containsHighConfidenceSecret(content)) {
          throw new Error("A workspace file contains a high-confidence credential pattern. Remove it before running OpenCode.");
        }
        const file = getWorkspaceFileRecord(repository, path);
        const baseline = getWorkspaceBaseline(repository, path);
        if (!file || (file.hasBaseline && !baseline)) {
          throw new Error("Workspace provenance changed while collecting the OpenCode task snapshot.");
        }
        files.push({
          path,
          content,
          ...(baseline ? {
            baseline: {
              commitSha: baseline.commitSha,
              sha256: baseline.sha256,
              sizeBytes: baseline.sizeBytes,
            },
          } : {}),
        });
      }

      if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
        throw new Error("The session workspace changed while the OpenCode task snapshot was collected.");
      }
      const result = await runOpenCodeQwenTask({
        repository,
        sourceCommit,
        workspaceRevision: input.workspaceRevision,
        files,
        prompt: input.prompt,
        signal,
      });
      if (renewalInFlight) await renewalInFlight;
      clearInterval(leaseRenewalTimer);
      if (leaseRenewalError) {
        throw new Error("The durable workspace operation lease could not be renewed during OpenCode execution.", { cause: leaseRenewalError });
      }
      await operation.renewBeforeWrite();
      const resultRef = {
        status: "completed",
        engine: result.engine,
        provider: result.provider,
        model: result.model,
        sourceCommit: result.sourceCommit,
        workspaceRevision: input.workspaceRevision,
        exitCode: result.exitCode,
        usage: result.usage,
        budgetTargetExceeded: result.usage.estimatedCostUsd > OPENCODE_QWEN_TASK_BUDGET_TARGET_USD,
        changed: result.diff.length > 0,
        diffSha256: createHash("sha256").update(result.diff, "utf8").digest("hex"),
      };
      await operation.complete(resultRef);
      return {
        ...result,
        workspaceRevision: input.workspaceRevision,
        workspaceDatabaseRevision: input.workspaceDatabaseRevision,
        filesTransferred: files.length,
        budgetTargetExceeded: result.usage.estimatedCostUsd > OPENCODE_QWEN_TASK_BUDGET_TARGET_USD,
        note: "The diff is not applied to the session workspace. Review it, then use the workspace file tools to apply approved changes and run the required validation.",
      };
    } catch (error) {
      try {
        await operation.fail("opencode_qwen_task_failed");
      } catch {
        // Preserve the original execution error; the lease reconciler owns any lost-operation recovery.
      }
      throw error;
    } finally {
      clearInterval(leaseRenewalTimer);
    }
  },
});
