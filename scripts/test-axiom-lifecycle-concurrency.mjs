import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is required for Axiom lifecycle concurrency tests.");

const pool = new Pool({ connectionString, max: 4 });
const fixtures = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isSqlState(error, code) {
  return typeof error === "object" && error !== null && "code" in error &&
    error.code === code;
}

async function seedFixture(label) {
  const client = await pool.connect();
  const ids = {
    tenant: randomUUID(),
    workspace: randomUUID(),
    runtime: randomUUID(),
    grant: randomUUID(),
    message: randomUUID(),
    delivery: randomUUID(),
    correlation: randomUUID(),
    idempotency: randomUUID(),
  };
  const { publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString().trimEnd();
  const payload = Buffer.from("{}", "utf8");
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO app.tenants(id, name, status) VALUES ($1, $2, 'active')",
      [ids.tenant, `Axiom concurrency ${label}`],
    );
    const subject = `axiom-concurrency-${label}-${randomUUID()}`;
    await client.query(
      "INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status) VALUES ($1, $2, 'owner', 'active')",
      [ids.tenant, subject],
    );
    await client.query(
      "INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url, status) VALUES ($1, $2, $3, $4, 'active')",
      [ids.workspace, ids.tenant, subject, `https://example.invalid/${label}.git`],
    );
    await client.query(
      "INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status) VALUES ($1, $2, 'active')",
      [ids.runtime, `axiom-concurrency-${label}`],
    );
    await client.query(
      "INSERT INTO axiom_private.runtime_keys(runtime_id, key_id, public_key_pem, fingerprint_sha256, status) VALUES ($1, 'concurrency-key', $2, $3, 'active')",
      [ids.runtime, publicKeyPem, createHash("sha256").update(publicKeyPem).digest("hex")],
    );
    await client.query(
      "INSERT INTO axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id, capabilities, approved_by_subject, expires_at, status) VALUES ($1, $2, $3, $4, ARRAY['message.receive'], $5, clock_timestamp() + interval '1 day', 'active')",
      [ids.grant, ids.runtime, ids.tenant, ids.workspace, subject],
    );
    await client.query(
      "INSERT INTO axiom_private.messages(message_id, grant_id, tenant_id, workspace_id, direction, sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key, schema_version, payload_bytes, payload, payload_sha256, expires_at) VALUES ($1, $2, $3, $4, 'to_axiom', NULL, $5, $6, $7, 1, $8, '{}'::jsonb, $9, clock_timestamp() + interval '1 day')",
      [ids.message, ids.grant, ids.tenant, ids.workspace, ids.runtime, ids.correlation, ids.idempotency, payload, payloadHash],
    );
    await client.query(
      "INSERT INTO axiom_private.deliveries(delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id) VALUES ($1, $2, 'axiom_runtime', $3, $4)",
      [ids.delivery, ids.message, ids.runtime, ids.grant],
    );
    await client.query("COMMIT");
    fixtures.push(ids);
    return ids;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function cleanupFixtures() {
  for (const ids of fixtures.reverse()) {
    await pool.query("DELETE FROM axiom_private.request_nonces WHERE runtime_id = $1", [ids.runtime]);
    await pool.query("DELETE FROM axiom_private.deliveries WHERE grant_id = $1", [ids.grant]);
    await pool.query("DELETE FROM axiom_private.messages WHERE grant_id = $1", [ids.grant]);
    await pool.query("DELETE FROM axiom_private.workspace_grants WHERE grant_id = $1", [ids.grant]);
    await pool.query("DELETE FROM axiom_private.runtime_keys WHERE runtime_id = $1", [ids.runtime]);
    await pool.query("DELETE FROM axiom_private.runtime_registry WHERE runtime_id = $1", [ids.runtime]);
    await pool.query("DELETE FROM app.workspaces WHERE tenant_id = $1 AND id = $2", [ids.tenant, ids.workspace]);
    await pool.query("DELETE FROM app.tenant_memberships WHERE tenant_id = $1", [ids.tenant]);
    await pool.query("DELETE FROM app.tenants WHERE id = $1", [ids.tenant]);
  }
}

async function claim(client, ids, suffix) {
  await client.query("SET LOCAL ROLE ed_axiom_runtime");
  const result = await client.query(
    "SELECT * FROM axiom_private.claim_next_for_axiom($1, 'concurrency-key', $2, $3, $4, $5, 60)",
    [ids.runtime, randomUUID(), Buffer.from(suffix.repeat(24)).toString("base64url"), "a".repeat(64), ids.grant],
  );
  return result.rows[0];
}

async function suspendWorkspace(client, ids) {
  await client.query("SET LOCAL ROLE ed_table_owner");
  await client.query(
    "UPDATE app.workspaces SET status = 'quarantined' WHERE tenant_id = $1 AND id = $2",
    [ids.tenant, ids.workspace],
  );
}

async function assertCancelled(ids) {
  const result = await pool.query(
    "SELECT grant_row.status AS grant_status, message.status AS message_status, delivery.status AS delivery_status, delivery.lease_token_sha256, delivery.lease_expires_at FROM axiom_private.workspace_grants grant_row JOIN axiom_private.messages message ON message.grant_id = grant_row.grant_id JOIN axiom_private.deliveries delivery ON delivery.message_id = message.message_id WHERE grant_row.grant_id = $1",
    [ids.grant],
  );
  const row = result.rows[0];
  if (!row || row.grant_status !== "revoked" || row.message_status !== "cancelled" ||
      row.delivery_status !== "cancelled" || row.lease_token_sha256 !== null ||
      row.lease_expires_at !== null) {
    throw new Error("Workspace suspension did not atomically fence the concurrent Axiom inbox delivery.");
  }
}

async function assertClaimRejected(ids) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '5000ms'");
    await client.query("SET LOCAL statement_timeout = '10000ms'");
    await client.query("SET LOCAL ROLE ed_axiom_runtime");
    await client.query(
      "SELECT * FROM axiom_private.claim_next_for_axiom($1, 'concurrency-key', $2, $3, $4, $5, 60)",
      [ids.runtime, randomUUID(), randomUUID().replaceAll("-", "") + "abcd", "b".repeat(64), ids.grant],
    );
    await client.query("ROLLBACK");
    throw new Error("Axiom claim unexpectedly succeeded after workspace suspension.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (!isSqlState(error, "42501")) throw error;
  } finally {
    client.release();
  }
}

async function testClaimWinsThenSuspensionFences() {
  const ids = await seedFixture("claim-wins");
  const claimer = await pool.connect();
  const suspender = await pool.connect();
  let updatePromise;
  try {
    await claimer.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await claimer.query("SET LOCAL lock_timeout = '5000ms'");
    await claimer.query("SET LOCAL statement_timeout = '10000ms'");
    const claimed = await claim(claimer, ids, "A");
    if (!claimed || Number(claimed.fencing_generation) !== 1) {
      throw new Error("Axiom failed to claim the fixture before suspension.");
    }

    await suspender.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await suspender.query("SET LOCAL lock_timeout = '5000ms'");
    await suspender.query("SET LOCAL statement_timeout = '10000ms'");
    updatePromise = suspendWorkspace(suspender, ids);
    let settled = false;
    updatePromise.then(() => { settled = true; }, () => { settled = true; });
    await delay(100);
    if (settled) throw new Error("Workspace suspension did not wait for the in-flight grant-bound claim.");

    await claimer.query("COMMIT");
    await updatePromise;
    await suspender.query("COMMIT");
    await assertCancelled(ids);
  } catch (error) {
    await claimer.query("ROLLBACK").catch(() => undefined);
    await suspender.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    claimer.release();
    suspender.release();
  }
}

async function testSuspensionWinsThenClaimDenied() {
  const ids = await seedFixture("suspension-wins");
  const suspender = await pool.connect();
  const claimer = await pool.connect();
  let claimPromise;
  try {
    await suspender.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await suspender.query("SET LOCAL lock_timeout = '5000ms'");
    await suspender.query("SET LOCAL statement_timeout = '10000ms'");
    await suspendWorkspace(suspender, ids);

    await claimer.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await claimer.query("SET LOCAL lock_timeout = '5000ms'");
    await claimer.query("SET LOCAL statement_timeout = '10000ms'");
    claimPromise = claim(claimer, ids, "B");
    let settled = false;
    claimPromise.then(() => { settled = true; }, () => { settled = true; });
    await delay(100);
    if (settled) throw new Error("Axiom claim did not wait for the in-flight workspace revocation.");

    await suspender.query("COMMIT");
    let denied = false;
    try {
      await claimPromise;
    } catch (error) {
      denied = isSqlState(error, "42501");
      if (!denied) throw error;
    }
    if (!denied) throw new Error("Axiom claim was not denied after workspace suspension committed.");
    await claimer.query("ROLLBACK");
    await assertCancelled(ids);
  } catch (error) {
    await suspender.query("ROLLBACK").catch(() => undefined);
    await claimer.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    suspender.release();
    claimer.release();
  }
}

try {
  await testClaimWinsThenSuspensionFences();
  await testSuspensionWinsThenClaimDenied();
  process.stdout.write("Axiom lifecycle concurrency tests passed.\n");
} finally {
  try {
    await cleanupFixtures();
  } finally {
    await pool.end();
  }
}
