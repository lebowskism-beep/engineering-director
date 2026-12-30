export type DiagnosticToolName = "register_current_session" | "validate_repository_target" | "inspect_repository" | "list_repository_files" | "read_repository_file";

export type SafeToolFailureCode =
  | "tenant_scope_invalid"
  | "workspace_scope_missing"
  | "session_registry_invalid_input"
  | "session_registry_not_authorized"
  | "session_registry_workspace_not_found"
  | "session_registry_workspace_unavailable"
  | "session_registry_session_conflict"
  | "session_registry_storage_invariant"
  | "database_connection_failure"
  | "database_query_timeout"
  | "database_lock_timeout"
  | "database_constraint_violation"
  | "database_transaction_rollback"
  | "database_query_failure"
  | "github_permission_denied"
  | "github_not_found"
  | "github_rate_limited"
  | "github_upstream_failure"
  | "github_network_failure"
  | "github_response_failure"
  | "repository_target_invalid"
  | "unexpected_failure";

interface CodedFailure {
  name?: unknown;
  code?: unknown;
}

function asCodedFailure(error: unknown): CodedFailure {
  if (!error || typeof error !== "object") return {};
  return error as CodedFailure;
}

/**
 * Maps tool failures to a small, non-sensitive diagnostic vocabulary.
 * Never serialize the original error: database messages and upstream bodies
 * can contain identifiers or implementation details.
 */
export function classifyToolFailure(
  tool: DiagnosticToolName,
  error: unknown,
): SafeToolFailureCode {
  const failure = asCodedFailure(error);

  if (tool === "register_current_session") {
    if (failure.name === "TenantCallerError") {
      if (failure.code === "tenant_scope_invalid") return "tenant_scope_invalid";
      if (failure.code === "workspace_scope_missing") return "workspace_scope_missing";
    }

    if (
      failure.name === "AgentSessionRegistryError" &&
      typeof failure.code === "string" &&
      [
        "invalid_input",
        "not_authorized",
        "workspace_not_found",
        "workspace_unavailable",
        "session_conflict",
        "storage_invariant",
      ].includes(failure.code)
    ) {
      return `session_registry_${failure.code}` as SafeToolFailureCode;
    }

    if (typeof failure.code === "string" && /^[0-9A-Z]{5}$/.test(failure.code)) {
      if (failure.code.startsWith("08")) return "database_connection_failure";
      if (failure.code === "57014") return "database_query_timeout";
      if (failure.code === "55P03") return "database_lock_timeout";
      if (failure.code.startsWith("23")) return "database_constraint_violation";
      if (failure.code.startsWith("40")) return "database_transaction_rollback";
      return "database_query_failure";
    }
  }

  if (tool === "validate_repository_target") {
    return error instanceof Error ? "repository_target_invalid" : "unexpected_failure";
  }

  if (tool === "read_repository_file" && failure.name === "TenantCallerError") {
    if (failure.code === "tenant_scope_invalid") return "tenant_scope_invalid";
    if (failure.code === "workspace_scope_missing") return "workspace_scope_missing";
  }

  if (tool === "inspect_repository" || tool === "list_repository_files" || tool === "read_repository_file") {
    if (failure.name === "GitHubReadError") {
      if (failure.code === "permission_denied") return "github_permission_denied";
      if (failure.code === "not_found") return "github_not_found";
      if (failure.code === "rate_limited") return "github_rate_limited";
      if (failure.code === "upstream_failure") return "github_upstream_failure";
      if (failure.code === "network_failure") return "github_network_failure";
      return "github_response_failure";
    }
    if (error instanceof TypeError) return "github_network_failure";
  }

  return "unexpected_failure";
}

/** Emit only an allowlisted tool name and diagnostic code. */
export function logSafeToolFailure(
  tool: DiagnosticToolName,
  code: SafeToolFailureCode,
): void {
  console.error("[engineering-director] tool_failure", { tool, code });
}
