import { defineState } from "eve/context";
import {
  resolveSelfRepairAuthorization,
  type SelfRepairGrant,
} from "../../src/intelligence/self-repair-authorization.js";

const activeSelfRepairGrant = defineState<(SelfRepairGrant & { targetPath: string }) | null>(
  "apprentice.self-repair-authorization",
  () => null,
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textFromContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .filter((part): part is Record<string, unknown> =>
      isRecord(part) && part.type === "text" && typeof part.text === "string"
    )
    .map((part) => part.text as string)
    .join("\n");
}

const SELF_REPAIR_ALLOWED_ROOTS = new Set([
  "agent", "app", "docs", "public", "scripts", "src", "tests", "__tests__",
]);

const SELF_REPAIR_BLOCKED_SEGMENTS = new Set([
  ".git", ".ssh", ".aws", ".azure", ".config", ".github", ".vercel",
  "credentials", "secrets", "certificates", "private", "migrations",
  "migration", "drizzle", "infra", "infrastructure", "terraform",
  "k8s", "deploy", "deployment",
]);

const SELF_REPAIR_BLOCKED_FILES = new Set([
  "package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
  "bun.lock", "bun.lockb", "pnpm-workspace.yaml", "vercel.json",
  "dockerfile", "docker-compose.yml", "docker-compose.yaml", ".npmrc",
  ".pypirc", ".netrc", ".git-credentials",
]);

function isAllowedRepairPath(path: string): boolean {
  if (!path || path.length > 500 || path.startsWith("/") || path.includes("\\") ||
      path.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    return false;
  }
  const segments = path.toLowerCase().split("/");
  const base = segments.at(-1) ?? "";
  if (!SELF_REPAIR_ALLOWED_ROOTS.has(segments[0] ?? "")) return false;
  if (segments.some((segment) => SELF_REPAIR_BLOCKED_SEGMENTS.has(segment))) return false;
  if (SELF_REPAIR_BLOCKED_FILES.has(base)) return false;
  // Block conventional secret-bearing filenames even when placed inside an
  // otherwise approved source directory. Keep this basename-specific so
  // ordinary references such as secret.test.ts remain editable.
  if (/^(?:credentials?|secrets?|private[-_.]?key|service[-_.]?account)(?:\.[^.]+)*$/.test(base)) {
    return false;
  }
  if (
    base === ".env" ||
    (base.startsWith(".env.") && ![".env.example", ".env.sample", ".env.template"].includes(base)) ||
    /\.(?:pem|key|p12|pfx|p8|jks|keystore|token)$/.test(base) ||
    /^(?:id_rsa|id_ed25519)$/.test(base)
  ) return false;
  return true;
}

/** Only the authenticated conversation's user-authored turns can authorize repair. */
export function requireSelfRepairAuthorization(input: {
  sessionId: string;
  messages: readonly unknown[];
  actorId: string;
  resourceScope: string;
  action: "modify_workspace_files";
  targetPath?: string;
}): SelfRepairGrant {
  const userTurns = input.messages
    .filter((message): message is Record<string, unknown> =>
      isRecord(message) && message.role === "user"
    )
    .map((message) => textFromContent(message.content).trim())
    .filter(Boolean);
  const report = userTurns.at(-1) ?? "";
  if (input.action === "modify_workspace_files" &&
      (!input.targetPath || !isAllowedRepairPath(input.targetPath))) {
    throw new Error("The requested repair path is outside the self-repair file policy.");
  }
  const result = resolveSelfRepairAuthorization({
    report,
    sessionId: input.sessionId,
    actorId: input.actorId,
    resourceScope: input.resourceScope,
    userTurnCount: userTurns.length,
  });
  const existing = activeSelfRepairGrant.get();
  if (
    existing &&
    existing.reportSummary === report.slice(0, 500) &&
    (
      existing.actorId !== input.actorId ||
      existing.sessionId !== input.sessionId ||
      existing.resourceScope !== input.resourceScope ||
      existing.targetPath !== input.targetPath
    )
  ) {
    throw new Error("The reported-defect repair grant is bound to a different actor, session, workspace, or file.");
  }
  if (
    result.allowed &&
    result.grant &&
    existing &&
    existing.taskId === result.grant.taskId &&
    existing.actorId === input.actorId &&
    existing.sessionId === input.sessionId &&
    existing.resourceScope === input.resourceScope
  ) {
    if (existing.expiresAt <= Date.now() || !existing.actions.includes(input.action)) {
      throw new Error("The reported-defect repair grant has expired or does not permit this action. A new defect report is required.");
    }
    return existing;
  }
  if (!result.allowed || !result.grant || !result.grant.actions.includes(input.action)) {
    activeSelfRepairGrant.update(() => null);
    throw new Error(
      "Self-repair requires a concrete current user report of a defect in Apprentice. " +
      "Ideas, hypotheticals, and general discussion do not authorize workspace changes.",
    );
  }
  const scopedGrant = { ...result.grant, targetPath: input.targetPath! };
  activeSelfRepairGrant.update(() => scopedGrant);
  return scopedGrant;
}

/** Revokes repair authority; it cannot create or widen a grant. */
export function completeSelfRepairAuthorization(): { status: "revoked" | "no_active_repair" } {
  const grant = activeSelfRepairGrant.get();
  activeSelfRepairGrant.update(() => null);
  return grant ? { status: "revoked" } : { status: "no_active_repair" };
}
