import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyToolFailure,
  logSafeToolFailure,
} from "./tool-failure.js";

describe("safe agent tool diagnostics", () => {
  afterEach(() => vi.restoreAllMocks());

  it("classifies tenant and workspace scope failures", () => {
    expect(classifyToolFailure("register_current_session", {
      name: "TenantCallerError",
      code: "tenant_scope_invalid",
    })).toBe("tenant_scope_invalid");
    expect(classifyToolFailure("register_current_session", {
      name: "TenantCallerError",
      code: "workspace_scope_missing",
    })).toBe("workspace_scope_missing");
  });

  it("classifies known session registry errors without exposing their messages", () => {
    const error = Object.assign(new Error("private identity detail"), {
      name: "AgentSessionRegistryError",
      code: "not_authorized",
    });
    expect(classifyToolFailure("register_current_session", error))
      .toBe("session_registry_not_authorized");
  });

  it("maps database SQLSTATE values to bounded categories", () => {
    expect(classifyToolFailure("register_current_session", { code: "08006" }))
      .toBe("database_connection_failure");
    expect(classifyToolFailure("register_current_session", { code: "57014" }))
      .toBe("database_query_timeout");
    expect(classifyToolFailure("register_current_session", { code: "55P03" }))
      .toBe("database_lock_timeout");
    expect(classifyToolFailure("register_current_session", { code: "23505" }))
      .toBe("database_constraint_violation");
    expect(classifyToolFailure("register_current_session", { code: "40001" }))
      .toBe("database_transaction_rollback");
    expect(classifyToolFailure("register_current_session", { code: "XX000" }))
      .toBe("database_query_failure");
  });

  it("classifies GitHub read errors by stable error code", () => {
    const error = (code: string) => Object.assign(new Error("upstream response body"), {
      name: "GitHubReadError",
      code,
    });
    expect(classifyToolFailure("inspect_repository", error("permission_denied")))
      .toBe("github_permission_denied");
    expect(classifyToolFailure("read_repository_file", error("not_found")))
      .toBe("github_not_found");
    expect(classifyToolFailure("list_repository_files", error("rate_limited")))
      .toBe("github_rate_limited");
    expect(classifyToolFailure("inspect_repository", error("upstream_failure")))
      .toBe("github_upstream_failure");
    expect(classifyToolFailure("read_repository_file", error("network_failure")))
      .toBe("github_network_failure");
  });

  it("uses generic categories for unknown failures", () => {
    expect(classifyToolFailure("register_current_session", new Error("secret")))
      .toBe("unexpected_failure");
    expect(classifyToolFailure("read_repository_file", new TypeError("secret")))
      .toBe("github_network_failure");
  });

  it("classifies repository target validation failures without logging user input", () => {
    expect(classifyToolFailure("validate_repository_target", new Error("private repository URL")))
      .toBe("repository_target_invalid");
  });

  it("logs only the tool name and safe diagnostic code", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logSafeToolFailure("register_current_session", "database_connection_failure");
    expect(spy).toHaveBeenCalledWith("[engineering-director] tool_failure", {
      tool: "register_current_session",
      code: "database_connection_failure",
    });
    expect(JSON.stringify(spy.mock.calls)).not.toContain("secret");
  });
});
