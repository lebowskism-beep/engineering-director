import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is required.");

const tenantId = "91000000-0000-4000-8000-000000000009";
const userSubject = "sprites-quota-race-user-0009";
const workspaceId = "92000000-0000-4000-8000-000000000009";
const sessionId = "93000000-0000-4000-8000-000000000009";
const eveSessionId = "sprites-quota-race-session-0009";
const providerProcessA = "95000000-0000-4000-8000-000000000009";
const providerProcessB = "95000000-0000-4000-8000-000000000010";
const maxTenantBytes = 256 * 1024 * 1024;

function runPsql(sql, tuplesOnly = false) {
  return new Promise((resolve, reject) => {
    const args = [connectionString, "-v", "ON_ERROR_STOP=1"];
    if (tuplesOnly) args.push("-At");
    args.push("-c", sql);
    const child = spawn("psql", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const cleanupSql = `
  DELETE FROM app.sprites_exec_output_chunks WHERE tenant_id = '${tenantId}';
  DELETE FROM app.sprites_exec_output_usage WHERE tenant_id = '${tenantId}';
  DELETE FROM app.sprites_exec_processes WHERE tenant_id = '${tenantId}';
  DELETE FROM app.agent_sessions WHERE tenant_id = '${tenantId}';
  DELETE FROM app.workspaces WHERE tenant_id = '${tenantId}';
  DELETE FROM app.tenant_memberships WHERE tenant_id = '${tenantId}';
  DELETE FROM app.tenants WHERE id = '${tenantId}';
`;

try {
  const initialCleanup = await runPsql(cleanupSql);
  assert.equal(initialCleanup.code, 0, initialCleanup.stderr);

  const setup = await runPsql(`
    INSERT INTO app.tenants (id, name)
    VALUES ('${tenantId}', 'Sprites output quota concurrency test');

    INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
    VALUES ('${tenantId}', '${userSubject}', 'owner');

    INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
    VALUES (
      '${workspaceId}', '${tenantId}', '${userSubject}',
      'https://github.com/example/sprites-quota-race'
    );

    INSERT INTO app.agent_sessions (
      id, tenant_id, workspace_id, eve_session_id, created_by_subject, tenant_principal_id
    ) VALUES (
      '${sessionId}', '${tenantId}', '${workspaceId}', '${eveSessionId}',
      '${userSubject}', '${tenantId}:${userSubject}'
    );

    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id
    ) VALUES
      (
        '94000000-0000-4000-8000-000000000009',
        '${tenantId}', '${eveSessionId}', '${providerProcessA}',
        'sprite-quota-race-a', 'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'engineering-director:quota-race:a'
      ),
      (
        '94000000-0000-4000-8000-000000000010',
        '${tenantId}', '${eveSessionId}', '${providerProcessB}',
        'sprite-quota-race-b', 'ed-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        'engineering-director:quota-race:b'
      );

    INSERT INTO app.sprites_exec_output_usage (tenant_id, bytes_used)
    VALUES ('${tenantId}', ${maxTenantBytes - 1});
  `);
  assert.equal(setup.code, 0, setup.stderr);

  const sqlA = `
    BEGIN;
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '${tenantId}', '${eveSessionId}', '${providerProcessA}',
      0, 0, 1, 'stdout', decode('41', 'hex')
    );
    SELECT pg_sleep(0.25);
    COMMIT;
  `;
  const sqlB = `
    BEGIN;
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '${tenantId}', '${eveSessionId}', '${providerProcessB}',
      0, 0, 1, 'stdout', decode('42', 'hex')
    );
    SELECT pg_sleep(0.25);
    COMMIT;
  `;

  const [resultA, resultB] = await Promise.all([runPsql(sqlA), runPsql(sqlB)]);
  const outcomes = [resultA, resultB];
  const successful = outcomes.filter((result) => result.code === 0);
  const rejected = outcomes.filter((result) => result.code !== 0);
  assert.equal(successful.length, 1, "exactly one concurrent output reservation must succeed");
  assert.equal(rejected.length, 1, "exactly one concurrent output reservation must be rejected");
  assert.match(rejected[0].stderr, /Tenant Sprites output quota exceeded/);

  const usage = await runPsql(
    `SELECT bytes_used FROM app.sprites_exec_output_usage WHERE tenant_id = '${tenantId}'`,
    true,
  );
  assert.equal(usage.code, 0, usage.stderr);
  assert.equal(usage.stdout.trim(), String(maxTenantBytes));

  const chunkCount = await runPsql(
    `SELECT count(*) FROM app.sprites_exec_output_chunks WHERE tenant_id = '${tenantId}'`,
    true,
  );
  assert.equal(chunkCount.code, 0, chunkCount.stderr);
  assert.equal(chunkCount.stdout.trim(), "1");

  process.stdout.write("Concurrent tenant output quota reservation passed.\n");
} finally {
  const cleanup = await runPsql(cleanupSql);
  if (cleanup.code !== 0) {
    process.stderr.write(cleanup.stderr);
    process.exitCode = 1;
  }
}
