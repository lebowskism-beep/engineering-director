export type TaskExecutionTarget = "provider" | "local_worker";

export type TaskStatus =
  | "queued"
  | "ready"
  | "running"
  | "waiting-for-approval"
  | "succeeded"
  | "failed"
  | "blocked"
  | "cancelled"
  | "timed-out";

export type SpecialistRole =
  | "architect"
  | "researcher"
  | "developer"
  | "refactoring-specialist"
  | "debugger"
  | "test-engineer"
  | "security-engineer"
  | "independent-reviewer"
  | "release-engineer";

export type RequiredCapability = "text" | "vision" | "tools" | "coding" | "long-context";
export type BillingClass = "free-only" | "paid-approved";
export type PrivacyClass = "public" | "project-confidential" | "sensitive";

export interface TaskModelPolicy {
  requiredCapabilities: RequiredCapability[];
  billingClass: BillingClass;
  privacyClass: PrivacyClass;
  maxLatencyMs?: number;
}

export interface ModelCandidate {
  provider: string;
  model: string;
  capabilities: RequiredCapability[];
  billing: "free" | "paid";
  privacyClasses: PrivacyClass[];
  estimatedLatencyMs?: number;
}

export interface OrchestrationTask {
  id: string;
  orchestrationId: string;
  tenantId: string;
  projectId: string;
  role: SpecialistRole;
  objective: string;
  acceptanceCriteria: string[];
  dependencies: string[];
  status: TaskStatus;
  attemptCount: number;
  maxAttempts: number;
  retryable: boolean;
  idempotencyKey: string;
  modelPolicy: TaskModelPolicy;
  /** Defaults to provider for backwards-compatible plans and persisted rows. */
  executionTarget?: TaskExecutionTarget;
  assignedModel?: { provider: string; model: string };
  lease?: { workerId: string; token: string; expiresAt: string };
}

export interface TaskGraph {
  tasks: OrchestrationTask[];
}

export function validateTaskGraph(graph: TaskGraph): string[] {
  const errors: string[] = [];
  const byId = new Map<string, OrchestrationTask>();
  for (const task of graph.tasks) {
    if (!task.id.trim()) errors.push("empty_task_id");
    if (byId.has(task.id)) errors.push(`duplicate_task_id:${task.id}`);
    byId.set(task.id, task);
    if (!task.objective.trim()) errors.push(`empty_objective:${task.id}`);
    if (!task.tenantId.trim() || !task.projectId.trim()) errors.push(`missing_scope:${task.id}`);
    if (!Number.isInteger(task.attemptCount) || task.attemptCount < 0) {
      errors.push(`invalid_attempt_count:${task.id}`);
    }
    if (!Number.isInteger(task.maxAttempts) || task.maxAttempts < 1) {
      errors.push(`invalid_max_attempts:${task.id}`);
    }
    if (task.attemptCount > task.maxAttempts) errors.push(`attempt_limit_exceeded:${task.id}`);
    if (new Set(task.dependencies).size !== task.dependencies.length) {
      errors.push(`duplicate_dependency:${task.id}`);
    }
    if (task.dependencies.includes(task.id)) errors.push(`self_dependency:${task.id}`);
    if (task.status === "running" && task.attemptCount === 0) {
      errors.push(`running_without_attempt:${task.id}`);
    }
    if (!task.idempotencyKey.trim()) errors.push(`missing_idempotency_key:${task.id}`);
    if (task.executionTarget !== undefined && task.executionTarget !== "provider" && task.executionTarget !== "local_worker") {
      errors.push(`invalid_execution_target:${task.id}`);
    }
  }
  for (const task of graph.tasks) {
    for (const dependencyId of task.dependencies) {
      if (!byId.has(dependencyId)) errors.push(`unknown_dependency:${task.id}:${dependencyId}`);
      else {
        const dependency = byId.get(dependencyId)!;
        if (dependency.tenantId !== task.tenantId || dependency.projectId !== task.projectId) {
          errors.push(`cross_scope_dependency:${task.id}:${dependencyId}`);
        }
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const task = byId.get(id);
    const hasCycle = task?.dependencies.some((dependencyId) =>
      byId.has(dependencyId) && visit(dependencyId),
    ) ?? false;
    visiting.delete(id);
    visited.add(id);
    return hasCycle;
  };
  for (const id of byId.keys()) {
    if (visit(id)) {
      errors.push("task_graph_cycle");
      break;
    }
  }
  return errors;
}

export function selectReadyTasks(graph: TaskGraph, maxConcurrent: number): OrchestrationTask[] {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) return [];
  if (validateTaskGraph(graph).length > 0) return [];
  const running = graph.tasks.filter((task) => task.status === "running").length;
  const availableSlots = Math.max(0, maxConcurrent - running);
  if (availableSlots === 0) return [];
  const byId = new Map<string, OrchestrationTask>(graph.tasks.map((task) => [task.id, task] as const));
  return graph.tasks
    .filter((task) =>
      task.status === "queued" &&
      (task.executionTarget ?? "provider") === "provider" &&
      task.dependencies.every((dependencyId) => byId.get(dependencyId)?.status === "succeeded"),
    )
    .slice(0, availableSlots)
    .map((task) => ({ ...task, status: "ready" }));
}

const ALLOWED_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  queued: ["ready", "cancelled", "blocked"],
  ready: ["running", "waiting-for-approval", "cancelled", "blocked"],
  running: ["succeeded", "failed", "waiting-for-approval", "cancelled", "timed-out"],
  "waiting-for-approval": ["ready", "cancelled", "blocked"],
  succeeded: [],
  failed: ["queued"],
  blocked: [],
  cancelled: [],
  "timed-out": ["queued"],
};

export function transitionTask(
  task: OrchestrationTask,
  nextStatus: TaskStatus,
): OrchestrationTask | null {
  if (!ALLOWED_TRANSITIONS[task.status].includes(nextStatus)) return null;
  if (nextStatus === "running") {
    if (task.attemptCount >= task.maxAttempts) return null;
    return { ...task, status: nextStatus, attemptCount: task.attemptCount + 1 };
  }
  return { ...task, status: nextStatus };
}

export function retryTask(task: OrchestrationTask): OrchestrationTask | null {
  if (!task.retryable || task.attemptCount >= task.maxAttempts) return null;
  if (task.status !== "failed" && task.status !== "timed-out") return null;
  return { ...task, status: "queued" };
}

export function taskAttemptIdempotencyKey(task: OrchestrationTask): string {
  return `${task.idempotencyKey}:attempt:${task.attemptCount}`;
}

export function isModelCompatibleWithPolicy(
  candidate: ModelCandidate,
  policy: TaskModelPolicy,
): boolean {
  if (policy.billingClass === "free-only" && candidate.billing !== "free") return false;
  if (!policy.privacyClass || !candidate.privacyClasses.includes(policy.privacyClass)) return false;
  if (!policy.requiredCapabilities.every((capability) => candidate.capabilities.includes(capability))) {
    return false;
  }
  if (policy.maxLatencyMs !== undefined) {
    if (!Number.isFinite(policy.maxLatencyMs) || policy.maxLatencyMs <= 0) return false;
    if (
      candidate.estimatedLatencyMs === undefined ||
      !Number.isFinite(candidate.estimatedLatencyMs) ||
      candidate.estimatedLatencyMs < 0 ||
      candidate.estimatedLatencyMs > policy.maxLatencyMs
    ) return false;
  }
  return true;
}
