import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { resolveActiveTenantForUser } from "../web/tenant-context.js";
import { findWorkspaceAccess } from "./workspaces.js";
import {
  signDatabaseIdentityContext,
  type DatabaseIdentityContext,
} from "./signed-context.js";
import {
  setDatabaseTransactionIdentityContext,
  type DatabaseTransactionClient,
} from "./transaction.js";
import { createDatabaseWorkspaceTransactionRunner } from "./workspace-transaction.js";

const connectionString = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!connectionString);

integration("authenticated workspace transaction PostgreSQL integration", () => {
  const pool = new Pool({ connectionString, max: 2 });
  const tenantId = randomUUID();
  const workspaceId = randomUUID();
  const userSubject = `workspace-context-integration-${randomUUID()}`;
  const signingEnv = {
    DATABASE_CONTEXT_ACTIVE_KEY_ID: "integration",
    DATABASE_CONTEXT_SIGNING_KEYS: JSON.stringify({
      integration: Buffer.alloc(32, 7).toString("base64url"),
    }),
  };

  const signContext = (context: DatabaseIdentityContext) =>
    signDatabaseIdentityContext(context, { env: signingEnv });

  const runContextTransaction = async <T>(
    context: DatabaseIdentityContext,
    work: (client: DatabaseTransactionClient) => Promise<T>,
  ): Promise<T> => {
    const signed = signContext(context);
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await setDatabaseTransactionIdentityContext(
        client as unknown as DatabaseTransactionClient,
        context,
        () => signed,
      );
      const result = await work(client as unknown as DatabaseTransactionClient);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  const withWorkspace = createDatabaseWorkspaceTransactionRunner(
    runContextTransaction,
    findWorkspaceAccess,
    (client, context) => setDatabaseTransactionIdentityContext(client, context, signContext),
    resolveActiveTenantForUser,
  );

  beforeAll(async () => {
    await pool.query(
      "INSERT INTO app.tenants (id, name) VALUES ($1::uuid, $2)",
      [tenantId, "Workspace context integration"],
    );
    await pool.query(
      "INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES ($1::uuid, $2, 'member')",
      [tenantId, userSubject],
    );
    await pool.query(
      "INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES ($1::uuid, $2::uuid, $3, $4)",
      [workspaceId, tenantId, userSubject, "https://github.com/example/workspace-context-integration"],
    );
  });

  afterAll(async () => {
    try {
      await pool.query("DELETE FROM app.workspaces WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.tenant_memberships WHERE tenant_id = $1::uuid", [tenantId]);
      await pool.query("DELETE FROM app.tenants WHERE id = $1::uuid", [tenantId]);
    } finally {
      await pool.end();
    }
  });

  it("resolves membership and workspace access, promotes signed context, and reads within the same PostgreSQL transaction", async () => {
    const result = await withWorkspace(
      { userSubject, tenantId, workspaceId },
      async (client, access) => {
        const context = await client.query(
          "SELECT current_setting('app.context_payload', true) AS payload",
        );
        const claims = JSON.parse(
          String((context.rows[0] as { payload?: unknown } | undefined)?.payload ?? "{}"),
        ) as Record<string, unknown>;
        const visible = await client.query(
          "SELECT id::text AS id FROM app.workspaces WHERE tenant_id = $1::uuid AND id = $2::uuid",
          [tenantId, workspaceId],
        );
        return { access, claims, visible: visible.rows };
      },
    );

    expect(result.access).toMatchObject({
      tenantId,
      workspaceId,
      userSubject,
      role: "member",
      status: "active",
    });
    expect(result.claims).toMatchObject({
      kind: "tenant",
      sub: userSubject,
      tenant: tenantId,
      workspace: workspaceId,
      aud: "engineering-director-db",
    });
    expect(result.visible).toEqual([{ id: workspaceId }]);
  });

  it("does not promote or run protected work when the selected tenant is not a live membership", async () => {
    const missingSubject = `unmembered-subject-${randomUUID()}`;
    const protectedWork = async () => {
      throw new Error("protected work must not execute");
    };
    await expect(withWorkspace(
      { userSubject: missingSubject, tenantId, workspaceId },
      protectedWork,
    )).rejects.toMatchObject({ code: "tenant_not_found" });
  });
});
