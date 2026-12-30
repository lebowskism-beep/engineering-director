import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import {
  containsHighConfidenceSecret,
  isSensitiveWorkspacePath,
} from "../../src/sandbox/isolated-node-tests.js";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";
import { validateWorkspaceProvenance } from "../../src/sandbox/workspace-provenance.js";
import {
  createDraftPullRequestFromWorkspace,
  MAX_GITHUB_PUBLISH_BYTES,
  MAX_GITHUB_PUBLISH_FILES,
  type GitHubPublishFile,
} from "../../src/github/github-app.js";
import {
  getWorkspaceBaseline,
  getWorkspaceFileRecord,
  listRegisteredWorkspaceFiles,
} from "../lib/workspace-baselines.js";
import {
  getCallerWorkspaceDatabaseRevisionState,
  withWorkspaceSnapshotLock,
} from "../lib/workspace-operation.js";
import { isWorkspaceRevisionCurrent } from "../lib/workspace-revisions.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { createProjectMemoryStore } from "../../src/intelligence/project-memory-store.js";
import { createVerifiedDraftPullRequestMemory } from "../../src/intelligence/workspace-event-memory.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  workspaceRevision: z.number().int().nonnegative(),
  workspaceDatabaseRevision: z.number().int().nonnegative(),
  branchName: z.string().regex(/^autodev\/[a-z0-9][a-z0-9-]{5,60}$/),
  commitMessage: z.string().trim().min(1).max(200),
  pullRequestTitle: z.string().trim().min(1).max(200),
  pullRequestBody: z.string().max(10_000).default(""),
});

type PublishInput = z.infer<typeof inputSchema>;

function canonicalRepository(repository: string): string {
  return workspaceFilePath(repository, "README.md").repository;
}

function workspacePlan(repository: string): { paths: string[]; sourceCommit: string } {
  const paths = listRegisteredWorkspaceFiles(repository);
  if (paths.length < 1 || paths.length > MAX_GITHUB_PUBLISH_FILES) {
    throw new Error("The workspace must contain between 1 and " + MAX_GITHUB_PUBLISH_FILES + " registered files.");
  }
  if (paths.some(isSensitiveWorkspacePath)) {
    throw new Error("The workspace contains a sensitive path that cannot be published.");
  }
  const records = paths.map((path) => {
    const file = getWorkspaceFileRecord(repository, path);
    const baseline = getWorkspaceBaseline(repository, path);
    if (!file) throw new Error("A registered workspace file has no trusted tracking record.");
    if (file.hasBaseline && !baseline) {
      throw new Error("A baseline-backed workspace file is missing its trusted immutable source metadata.");
    }
    return {
      repository: file.repository,
      path: file.path,
      hasBaseline: file.hasBaseline,
      ...(baseline ? { baselineCommitSha: baseline.commitSha } : {}),
    };
  });
  const sourceCommit = records
    .map((record) => record.baselineCommitSha)
    .find((value): value is string => Boolean(value))?.toLowerCase();
  if (!sourceCommit) {
    throw new Error("At least one repository file must be staged from an immutable commit before new workspace files can be published.");
  }
  const provenanceError = validateWorkspaceProvenance(repository, sourceCommit, records);
  if (provenanceError) throw new Error(provenanceError);
  return { paths, sourceCommit };
}

function approvalPrompt(input: PublishInput): string {
  const repository = canonicalRepository(input.repository);
  const plan = workspacePlan(repository);
  const visiblePaths = plan.paths.slice(0, 40).map((path) => "- " + path);
  if (plan.paths.length > visiblePaths.length) {
    visiblePaths.push("- ...and " + (plan.paths.length - visiblePaths.length) + " more files");
  }
  return [
    "Publish the current AutoDev workspace for " + repository + " to GitHub?",
    "Source commit: " + plan.sourceCommit,
    "Session workspace revision: " + input.workspaceRevision,
    "Durable workspace revision: " + input.workspaceDatabaseRevision,
    "New branch: " + input.branchName,
    "Commit message: " + input.commitMessage,
    "Draft pull request title: " + input.pullRequestTitle,
    "",
    "Files to publish: " + plan.paths.length,
    ...visiblePaths,
    "",
    "AutoDev will create a repository-scoped GitHub App token, create a commit on the new autodev/* branch, and open a draft pull request against the repository default branch.",
    "The workspace must be based on a commit that is an ancestor of the current default branch.",
    "The server rejects sensitive paths and high-confidence credential patterns. Files are published as UTF-8 text.",
    "This action publishes source code to GitHub and triggers the repository's configured pull-request checks. It does not merge the pull request or call Vercel deployment APIs.",
    "A configured GitHub-to-Vercel integration may independently create a Preview deployment for the pull request.",
    "No paid model, sandbox, or infrastructure provider is used by this operation.",
  ].join("\n");
}

export default defineTool({
  description: "After explicit human approval, publish the registered files in the current authenticated workspace to a new autodev/* GitHub branch and open a draft pull request. Uses a repository-scoped GitHub App installation token with contents:write and pull_requests:write. It validates tenant/workspace access, immutable source provenance, workspace revisions, file paths, sensitive paths, and high-confidence secrets. It never merges or directly deploys.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      if (process.env.VERCEL !== "1") {
        return { type: "denied", reason: "GitHub publishing is available only in the hosted AutoDev runtime." };
      }
      if (!process.env.GITHUB_APP_ID?.trim() || !process.env.GITHUB_APP_PRIVATE_KEY?.trim()) {
        return { type: "denied", reason: "GitHub App publishing is not configured. Set the server-only GitHub App ID and private key after installing the App on the repository." };
      }
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) return { type: "denied", reason: "The GitHub publishing request is invalid." };
      if (containsHighConfidenceSecret([
        parsed.data.commitMessage,
        parsed.data.pullRequestTitle,
        parsed.data.pullRequestBody,
      ].join("\n"))) {
        return { type: "denied", reason: "The pull request metadata contains a high-confidence credential pattern." };
      }
      try {
        const repository = canonicalRepository(parsed.data.repository);
        if (!isWorkspaceRevisionCurrent(repository, parsed.data.workspaceRevision)) {
          return { type: "denied", reason: "The session workspace revision is stale or a mutation is in progress. Read the current revision and request approval again." };
        }
        workspacePlan(repository);
        return "user-approval";
      } catch (error) {
        return {
          type: "denied",
          reason: error instanceof Error ? error.message : "The workspace is not ready for publishing.",
        };
      }
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute(input, ctx) {
    if (process.env.VERCEL !== "1") {
      throw new Error("GitHub publishing is available only in the hosted AutoDev runtime.");
    }
    if (containsHighConfidenceSecret([
      input.commitMessage,
      input.pullRequestTitle,
      input.pullRequestBody,
    ].join("\n"))) {
      throw new Error("The pull request metadata contains a high-confidence credential pattern.");
    }
    const repository = canonicalRepository(input.repository);
    const caller = requireWorkspaceCaller(ctx);
    if (caller.tenantRole === "viewer") {
      throw new Error("An active workspace member with write access is required to publish source code.");
    }
    if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
      throw new Error("The approved session workspace revision is stale. Read the current revision and request fresh approval.");
    }
    const databaseState = await getCallerWorkspaceDatabaseRevisionState(ctx);
    if (
      repository !== databaseState.repository ||
      !databaseState.stable ||
      databaseState.revision !== input.workspaceDatabaseRevision ||
      databaseState.leaseValid !== null
    ) {
      throw new Error("The selected workspace changed or has an active operation. Read the current revision and request fresh approval.");
    }

    const snapshot = await withWorkspaceSnapshotLock(
      ctx,
      input.workspaceDatabaseRevision,
      async () => {
        if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
          throw new Error("The session workspace changed after approval. Request fresh approval.");
        }
        const plan = workspacePlan(repository);
        const sandbox = await ctx.getSandbox();
        const files: GitHubPublishFile[] = [];
        let totalBytes = 0;
        for (const path of plan.paths) {
          const target = workspaceFilePath(repository, path);
          const content = await sandbox.readTextFile({ path: target.path });
          if (content === null) {
            throw new Error("A registered workspace file is missing. Nothing was published.");
          }
          totalBytes += validateWorkspaceText(content);
          if (totalBytes > MAX_GITHUB_PUBLISH_BYTES) {
            throw new Error("The workspace exceeds the 10 MB GitHub publishing limit.");
          }
          if (isSensitiveWorkspacePath(path) || containsHighConfidenceSecret(content)) {
            throw new Error("The workspace contains a sensitive path or high-confidence credential pattern. Nothing was published.");
          }
          files.push({ path, content });
        }
        if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
          throw new Error("The session workspace changed while the publish snapshot was collected. Nothing was published.");
        }
        return { sourceCommit: plan.sourceCommit, files, totalBytes };
      },
    );

    if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
      throw new Error("The session workspace changed after snapshot collection. Nothing was published.");
    }
    const result = await createDraftPullRequestFromWorkspace({
      repository,
      baseCommitSha: snapshot.sourceCommit,
      branchName: input.branchName,
      commitMessage: input.commitMessage,
      pullRequestTitle: input.pullRequestTitle,
      pullRequestBody: input.pullRequestBody,
      files: snapshot.files,
    });

    let memoryCapture: "saved" | "failed" = "failed";
    try {
      const memory = createVerifiedDraftPullRequestMemory({
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        repository,
        sourceCommitSha: snapshot.sourceCommit,
        result,
      });
      const store = createProjectMemoryStore((work) =>
        withAuthenticatedWorkspaceTransaction(
          {
            userSubject: caller.userSubject,
            tenantId: caller.tenantId,
            workspaceId: caller.workspaceId,
          },
          (client) => work(client),
        ),
      );
      await store.append({
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        record: memory,
      });
      memoryCapture = "saved";
    } catch {
      // Publishing already succeeded. A memory-store outage must not misreport
      // or roll back the GitHub result; surface the capture failure explicitly.
    }

    return {
      status: "published" as const,
      ...result,
      memoryCapture,
      workspaceRevision: input.workspaceRevision,
      workspaceDatabaseRevision: input.workspaceDatabaseRevision,
      message: "The draft pull request is open. AutoDev has not merged it or deployed it.",
    };
  },
});
