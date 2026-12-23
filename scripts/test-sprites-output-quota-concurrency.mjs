import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "@neondatabase/serverless";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is required.");

const MAX_TENANT_OUTPUT_BYTES = 256 * 1024 * 1024;
const pool = new Pool({
  connectionString,
  max: 2,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 1_000,
  allowExitOnIdle: true,
});

const tenantId = randomUUID();
const userSubject = `sprites-quota-race-${randomUUID()}`;
const workspaceId = randomUUID();
const sessionId = randomUUID();
const eveSessionId = `sprites-quota-race-${randomUUID()}`;
const processIds = [randomUUID(), randomUUID()];
const providerProcessIds = [randomUUID(), randomUUID()];
let tenantCreated = false;
let clientA;
let clientB;
let transactionA = false;
let transactionB = false;

const insertChunk = `
  INSERT INTO app.sprites_exec_output_chunks (
    tenant_id, eve_session_id, provider_process_id,
    chunk_sequence, start_offset, end_offset, channel, chunk_bytes
  ) VALUES ($1, $2, $3, 0, 0, 1, 'stdout', $4)
`;

try {
  await pool.query(
    "INSERT INTO app.tenants (id, name) VALUES ($1, $2)",
    [tenantId, "Sprites output quota concurrency test"],
  );
  tenantCreated = true;

  await pool.query(
    "INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES ($1, $2, 'owner')",
    [tenantId, userSubject],
  );
  await pool.query(
    "INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES ($1, $2, $3, $4)",
    [workspaceId, tenantId, userSubject, "https://github.com/example/sprites-quota-race"],
  );
  await pool.query(
    `INSERT INTO app.agent_sessions (
      id, tenant_id, workspace_id, eve_session_id, created_by_subject, tenant_principal_id
    ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [sessionId, tenantId, workspaceId, eveSessionId, userSubject, `${tenantId}:${userSubject}`],
  );

  for (let index = 0; index < 2; index += 1) {
    const unique = randomUUID().replaceAll("-", "");
    await pool.query(
      `INSERT INTO app.sprites_exec_processes (
        id, tenant_id, eve_session_id, provider_process_id,
        sprite_id, sprite_name, external_group_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        processIds[index],
        tenantId,
        eveSessionId,
        providerProcessIds[index],
        `sprite-${unique}`,
        `ed-${unique}`,
        `engineering-director:quota-race:${unique}`,
      ],
    );
  }

  await pool.query(
    "INSERT INTO app.sprites_exec_output_usage (tenant_id, bytes_used) VALUES ($1, $2)",
    [tenantId, MAX_TENANT_OUTPUT_BYTES - 1],
  );

  clientA = await pool.connect();
  clientB = await pool.connect();
  await clientA.query("BEGIN");
  transactionA = true;
  await clientB.query("BEGIN");
  transactionB = true;

  // Hold the tenant usage-row lock with one uncommitted byte reservation.
  await clientA.query(insertChunk, [tenantId, eveSessionId, providerProcessIds[0], Buffer.from("A")]);

  // A second connection attempts another byte while the first reservation is uncommitted.
  const secondAttempt = clientB.query(
    insertChunk,
    [tenantId, eveSessionId, providerProcessIds[1], Buffer.from("B")],
  ).then(
    () => ({ ok: true, error: null }),
    (error) => ({ ok: false, error }),
  );

  await new Promise((resolve) => setTimeout(resolve, 50));
  await clientA.query("COMMIT");
  transactionA = false;

  const outcome = await secondAttempt;
  assert.equal(outcome.ok, false, "concurrent tenant output reservation must not exceed the cap");
  assert.equal(outcome.error?.code, "23514");
  assert.equal(outcome.error?.constraint, "sprites_exec_output_tenant_quota");

  await clientB.query("ROLLBACK");
  transactionB = false;

  const usage = await pool.query(
    "SELECT bytes_used FROM app.sprites_exec_output_usage WHERE tenant_id = $1",
    [tenantId],
  );
  assert.equal(Number(usage.rows[0]?.bytes_used), MAX_TENANT_OUTPUT_BYTES);

  const chunks = await pool.query(
    "SELECT count(*)::integer AS count FROM app.sprites_exec_output_chunks WHERE tenant_id = $1",
    [tenantId],
  );
  assert.equal(chunks.rows[0]?.count, 1);

  process.stdout.write("Concurrent tenant output quota reservation passed.\n");
} catch (error) {
  if (transactionA && clientA) await clientA.query("ROLLBACK").catch(() => undefined);
  if (transactionB && clientB) await clientB.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  clientA?.release();
  clientB?.release();

  if (tenantCreated) {
    await pool.query("DELETE FROM app.sprites_exec_output_chunks WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.sprites_exec_output_usage WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.sprites_exec_processes WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.agent_sessions WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.workspaces WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.tenant_memberships WHERE tenant_id = $1", [tenantId]);
    await pool.query("DELETE FROM app.tenants WHERE id = $1", [tenantId]);
  }
  await pool.end();
}
