import { describe, expect, it, vi } from "vitest";
import {
  AgentSessionRegistryError,
  findRegisteredAgentSession,
  registerAgentSession,
} from "./agent-sessions.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const sessionDbId = "30000000-0000-4000-8000-000000000003";
const userSubject = "neon-user-subject-123";
const eveSessionId = "eve-session-abc";
const tenantPrincipalId = `${tenantId}:${userSubject}`;
const input = {
  tenantId,
  workspaceId,
  userSubject,
  eveSessionId,
  tenantPrincipalId,
};

function createClient(
  responses: Array<{ rows?: unknown[]; rowCount?: number | null }>,
  failOnQueryIncludes?: string,
) {
  const queue = [...responses];
  let insertedSessionId: unknown;
  const query = vi.fn(async (queryText: string, values?: unknown[]) => {
    if (failOnQueryIncludes && queryText.includes(failOnQueryIncludes)) {
      throw new Error("audit write failed");
    }
    if (queryText.includes("INSERT INTO app.agent_sessions")) {
      insertedSessionId = values?.[0];
    }
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected query: ${queryText}`);
    const rows = (next.rows ?? []).map((row) => {
      if (
        typeof row === "object" &&
        row !== null &&
        "id" in row &&
        row.id === "__INSERTED_SESSION_ID__"
      ) {
        return { ...row, id: insertedSessionId };
      }
      return row;
    });
    return { rows, rowCount: next.rowCount ?? 0 };
  });
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

function ownerMembership() {
  return { rows: [{ tenantId, userSubject, role: "owner" }], rowCount: 1 };
}

function activeWorkspace() {
  return { rows: [{ status: "active" }], rowCount: 1 };
}

function activeSessionRow() {
  return {
    rows: [{
      id: "__INSERTED_SESSION_ID__",
      workspaceId,
      createdBySubject: userSubject,
      tenantPrincipalId,
      status: "active",
    }],
    rowCount: 1,
  };
}

describe("findRegisteredAgentSession", () => {
  it("resolves only the active session owned by the verified tenant user", async () => {
    const { query, asClient } = createClient([{ rows: [{ id: sessionDbId }], rowCount: 1 }]);
    await expect(findRegisteredAgentSession(asClient, {
      tenantId, workspaceId, userSubject, eveSessionId,
    })).resolves.toEqual({ id: sessionDbId });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("created_by_subject = $4"),
      [tenantId, workspaceId, eveSessionId, userSubject],
    );
  });

  it("returns null for an unregistered or inactive session", async () => {
    const { asClient } = createClient([{ rows: [], rowCount: 0 }]);
    await expect(findRegisteredAgentSession(asClient, {
      tenantId, workspaceId, userSubject, eveSessionId,
    })).resolves.toBeNull();
  });

  it("rejects malformed identity before database access", async () => {
    const { query, asClient } = createClient([]);
    await expect(findRegisteredAgentSession(asClient, {
      tenantId, workspaceId, userSubject: "", eveSessionId,
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(query).not.toHaveBeenCalled();
  });
});

describe("tenant-scoped Eve session registry", () => {
  it("registers a session to the verified user's active workspace", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      activeWorkspace(),
      { rows: [{ id: "__INSERTED_SESSION_ID__" }], rowCount: 1 },
      activeSessionRow(),
      { rows: [], rowCount: 1 },
    ]);

    const result = await registerAgentSession(asClient, input);
    expect(result).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      tenantId,
      workspaceId,
      eveSessionId,
      userSubject,
      tenantPrincipalId,
      status: "active",
      created: true,
    });
    expect(query).toHaveBeenCalledTimes(5);
    expect(query.mock.calls[0]?.[0]).toContain("FOR SHARE OF membership, tenant");
    expect(query.mock.calls[1]?.[0]).toContain("FOR SHARE");
    expect(query.mock.calls[2]?.[0]).toContain("ON CONFLICT (tenant_id, eve_session_id) DO NOTHING");
    expect(query.mock.calls[4]?.[0]).toContain("'session.registered'");
    expect(query.mock.calls[4]?.[0]).toContain("jsonb_build_object('eveSessionId', $5::text)");
  });

  it("returns the same mapping on a replay without writing a second audit event", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      activeWorkspace(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          id: sessionDbId,
          workspaceId,
          createdBySubject: userSubject,
          tenantPrincipalId,
          status: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(registerAgentSession(asClient, input)).resolves.toEqual({
      id: sessionDbId,
      tenantId,
      workspaceId,
      eveSessionId,
      userSubject,
      tenantPrincipalId,
      status: "active",
      created: false,
    });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("rejects an Eve session already bound to another workspace or user", async () => {
    const { asClient } = createClient([
      ownerMembership(),
      activeWorkspace(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          id: sessionDbId,
          workspaceId: "40000000-0000-4000-8000-000000000004",
          createdBySubject: userSubject,
          tenantPrincipalId,
          status: "active",
        }],
        rowCount: 1,
      },
    ]);

    await expect(registerAgentSession(asClient, input)).rejects.toMatchObject({
      code: "session_conflict",
    });
  });

  it("requires an active tenant membership and active workspace", async () => {
    const noMembership = createClient([{ rows: [], rowCount: 0 }]);
    await expect(registerAgentSession(noMembership.asClient, input)).rejects.toMatchObject({
      code: "not_authorized",
    });
    expect(noMembership.query).toHaveBeenCalledOnce();

    const noWorkspace = createClient([ownerMembership(), { rows: [], rowCount: 0 }]);
    await expect(registerAgentSession(noWorkspace.asClient, input)).rejects.toMatchObject({
      code: "workspace_not_found",
    });

    const quarantined = createClient([
      ownerMembership(),
      { rows: [{ status: "quarantined" }], rowCount: 1 },
    ]);
    await expect(registerAgentSession(quarantined.asClient, input)).rejects.toMatchObject({
      code: "workspace_unavailable",
    });
  });

  it("rejects a principal that does not match the verified tenant user", async () => {
    const { query, asClient } = createClient([]);
    await expect(
      registerAgentSession(asClient, {
        ...input,
        tenantPrincipalId: `${tenantId}:different-user`,
      }),
    ).rejects.toMatchObject({ code: "not_authorized" });
    expect(query).not.toHaveBeenCalled();
  });

  it("does not reactivate a closed or revoked session", async () => {
    const { asClient } = createClient([
      ownerMembership(),
      activeWorkspace(),
      { rows: [], rowCount: 0 },
      {
        rows: [{
          id: sessionDbId,
          workspaceId,
          createdBySubject: userSubject,
          tenantPrincipalId,
          status: "closed",
        }],
        rowCount: 1,
      },
    ]);

    await expect(registerAgentSession(asClient, input)).rejects.toMatchObject({
      code: "session_conflict",
    });
  });

  it("does not report registration success when the audit write fails", async () => {
    const { query, asClient } = createClient([
      ownerMembership(),
      activeWorkspace(),
      { rows: [{ id: "__INSERTED_SESSION_ID__" }], rowCount: 1 },
      activeSessionRow(),
    ], "session.registered");

    await expect(registerAgentSession(asClient, input)).rejects.toThrow("audit write failed");
    expect(query).toHaveBeenCalledTimes(5);
  });
});
