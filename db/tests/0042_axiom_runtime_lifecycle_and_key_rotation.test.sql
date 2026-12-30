-- Exercise the complete runtime lifecycle, key overlap/retirement and message fencing.
BEGIN;

SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys(key_id, signing_key, key_status)
VALUES ('ci-axiom-lifecycle-test', decode(repeat('b8', 32), 'hex'), 'active');
RESET ROLE;

SET ROLE ed_table_owner;
INSERT INTO app.tenants(id, name)
VALUES ('14000000-0000-4000-8000-000000000042', 'Axiom lifecycle test');
INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status)
VALUES ('14000000-0000-4000-8000-000000000042', 'axiom-lifecycle-owner', 'owner', 'active');
INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url)
VALUES (
  '24000000-0000-4000-8000-000000000042',
  '14000000-0000-4000-8000-000000000042',
  'axiom-lifecycle-owner',
  'https://github.com/example/axiom-lifecycle-test'
);
RESET ROLE;

CREATE TEMP TABLE axiom_lifecycle_keys AS
SELECT
  E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE=\n-----END PUBLIC KEY-----\n'::text AS key1_pem,
  E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=\n-----END PUBLIC KEY-----\n'::text AS key2_pem,
  E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM=\n-----END PUBLIC KEY-----\n'::text AS key3_pem;
GRANT SELECT ON axiom_lifecycle_keys TO ed_runtime;

CREATE FUNCTION pg_temp.set_axiom_lifecycle_test_context(
  subject_value text,
  lifetime_seconds integer DEFAULT 180,
  corrupt_signature boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
AS $set_axiom_lifecycle_test_context$
DECLARE
  payload text;
  key_material bytea;
  issued_at bigint;
BEGIN
  SELECT signing_key INTO STRICT key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-axiom-lifecycle-test';
  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-axiom-lifecycle-test',
    'aud', 'engineering-director-db',
    'kind', 'tenant',
    'sub', subject_value,
    'tenant', '14000000-0000-4000-8000-000000000042',
    'workspace', '24000000-0000-4000-8000-000000000042',
    'purpose', NULL,
    'iat', issued_at::text,
    'exp', (issued_at + lifetime_seconds)::text,
    'nonce', gen_random_uuid()::text
  )::text;
  PERFORM set_config('app.context_payload', payload, true);
  PERFORM set_config(
    'app.context_signature',
    CASE WHEN corrupt_signature THEN repeat('0', 64)
      ELSE encode(app_private.hmac(convert_to(payload, 'UTF8'), key_material, 'sha256'), 'hex')
    END,
    true
  );
END;
$set_axiom_lifecycle_test_context$;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;

SET ROLE ed_runtime;
CREATE TEMP TABLE lifecycle_registration AS
SELECT *
FROM axiom_private.operator_create_pairing_challenge_idempotent(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  '34000000-0000-4000-8000-000000000042',
  'lifecycle-key-1',
  'Axiom Lifecycle Test',
  (SELECT key1_pem FROM axiom_lifecycle_keys),
  encode(pg_catalog.sha256(convert_to((SELECT key1_pem FROM axiom_lifecycle_keys), 'UTF8')), 'hex'),
  decode(repeat('11', 32), 'hex'),
  'ci', 'test', 'lifecycle-host'
);
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
SELECT * FROM axiom_private.operator_complete_pairing_challenge(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT challenge_id FROM lifecycle_registration)
);

DO $assert_initial_runtime_active$
BEGIN
  IF (SELECT runtime_status
      FROM axiom_private.operator_list_workspace_runtime_status(
        '14000000-0000-4000-8000-000000000042',
        '24000000-0000-4000-8000-000000000042'
      )
      WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)) <> 'active' THEN
    RAISE EXCEPTION 'Initial Axiom pairing did not activate runtime';
  END IF;
END;
$assert_initial_runtime_active$;

-- Create a workspace grant and two in-flight mailbox messages.
CREATE TEMP TABLE lifecycle_grant AS
SELECT *
FROM axiom_private.operator_create_workspace_grant(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration),
  ARRAY['message.send', 'message.receive'],
  clock_timestamp() + interval '1 hour'
);
RESET ROLE;
GRANT SELECT ON lifecycle_registration, lifecycle_grant TO ed_axiom_mailbox_owner;

SET ROLE ed_axiom_mailbox_owner;
DO $seed_inflight_mail$
DECLARE
  runtime_value uuid := (SELECT runtime_id FROM lifecycle_registration);
  grant_value uuid := (SELECT grant_id FROM lifecycle_grant);
  now_value timestamptz := clock_timestamp();
  payload_value jsonb := '{"kind":"lifecycle-test"}'::jsonb;
  payload_bytes_value bytea := convert_to(payload_value::text, 'UTF8');
  payload_hash text := encode(pg_catalog.sha256(payload_bytes_value), 'hex');
BEGIN
  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, status,
    expires_at, created_at, updated_at
  ) VALUES
  (
    '74000000-0000-4000-8000-000000000042', grant_value,
    '14000000-0000-4000-8000-000000000042', '24000000-0000-4000-8000-000000000042',
    'to_nova', runtime_value, NULL,
    '84000000-0000-4000-8000-000000000042',
    '94000000-0000-4000-8000-000000000042',
    1, payload_bytes_value, payload_value, payload_hash, 'pending',
    now_value + interval '1 hour', now_value, now_value
  ),
  (
    '74000000-0000-4000-8000-000000000043', grant_value,
    '14000000-0000-4000-8000-000000000042', '24000000-0000-4000-8000-000000000042',
    'to_axiom', NULL, runtime_value,
    '84000000-0000-4000-8000-000000000043',
    '94000000-0000-4000-8000-000000000043',
    1, payload_bytes_value, payload_value, payload_hash, 'claimed',
    now_value + interval '1 hour', now_value, now_value
  );

  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id,
    status, lease_token_sha256, fencing_generation, claimed_at, lease_expires_at, created_at
  ) VALUES
  (
    'a4000000-0000-4000-8000-000000000042',
    '74000000-0000-4000-8000-000000000042',
    'nova_service', NULL, grant_value,
    'pending', NULL, 0, NULL, NULL, now_value
  ),
  (
    'a4000000-0000-4000-8000-000000000043',
    '74000000-0000-4000-8000-000000000043',
    'axiom_runtime', runtime_value, grant_value,
    'leased', repeat('c', 64), 1, now_value, now_value + interval '1 minute', now_value
  );
END;
$seed_inflight_mail$;
RESET ROLE;

-- A new key challenge can be retrieved and completed while the runtime is active.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE rotation_challenge AS
SELECT *
FROM axiom_private.operator_create_key_rotation_challenge(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration),
  'lifecycle-key-2',
  (SELECT key2_pem FROM axiom_lifecycle_keys),
  encode(pg_catalog.sha256(convert_to((SELECT key2_pem FROM axiom_lifecycle_keys), 'UTF8')), 'hex'),
  decode(repeat('22', 32), 'hex')
);
CREATE TEMP TABLE rotation_lookup AS
SELECT *
FROM axiom_private.operator_get_pairing_challenge(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT challenge_id FROM rotation_challenge)
);
SELECT * FROM axiom_private.operator_complete_pairing_challenge(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT challenge_id FROM rotation_challenge)
);
GRANT SELECT ON rotation_lookup TO ed_axiom_mailbox_owner;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_key_rotation$
BEGIN
  IF (SELECT count(*) FROM rotation_lookup) <> 1
     OR (SELECT runtime_id FROM rotation_lookup) <> (SELECT runtime_id FROM lifecycle_registration)
     OR (SELECT key_id FROM rotation_lookup) <> 'lifecycle-key-2'
     OR (SELECT status FROM axiom_private.runtime_registry
         WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)) <> 'active'
     OR (SELECT count(*) FROM axiom_private.runtime_keys
         WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
           AND status = 'active') <> 2 THEN
    RAISE EXCEPTION 'Axiom key rotation did not preserve active runtime and overlap both keys';
  END IF;
END;
$assert_key_rotation$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_duplicate_public_key_rejected$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_key_rotation_challenge(
      '14000000-0000-4000-8000-000000000042',
      '24000000-0000-4000-8000-000000000042',
      (SELECT runtime_id FROM lifecycle_registration),
      'lifecycle-key-1-reuse',
      (SELECT key1_pem FROM axiom_lifecycle_keys),
      encode(pg_catalog.sha256(convert_to((SELECT key1_pem FROM axiom_lifecycle_keys), 'UTF8')), 'hex'),
      decode(repeat('44', 32), 'hex')
    );
  EXCEPTION WHEN unique_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom runtime accepted a previously used public-key fingerprint under a new key ID';
  END IF;
END;
$assert_duplicate_public_key_rejected$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
SELECT * FROM axiom_private.operator_retire_runtime_key(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration),
  'lifecycle-key-1'
);
DO $assert_retirement_timestamp$
DECLARE retired_at_value timestamptz;
BEGIN
  SELECT key_row.retired_at INTO retired_at_value
  FROM axiom_private.operator_list_runtime_keys(
    '14000000-0000-4000-8000-000000000042',
    '24000000-0000-4000-8000-000000000042',
    (SELECT runtime_id FROM lifecycle_registration)
  ) AS key_row
  WHERE key_row.key_id = 'lifecycle-key-1';
  IF retired_at_value IS NULL THEN
    RAISE EXCEPTION 'Axiom key retirement did not persist its timestamp';
  END IF;
END;
$assert_retirement_timestamp$;

-- A pending rotation is fenced by pause; all grants and in-flight mail are cancelled.
CREATE TEMP TABLE pending_rotation AS
SELECT *
FROM axiom_private.operator_create_key_rotation_challenge(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration),
  'lifecycle-key-3',
  (SELECT key3_pem FROM axiom_lifecycle_keys),
  encode(pg_catalog.sha256(convert_to((SELECT key3_pem FROM axiom_lifecycle_keys), 'UTF8')), 'hex'),
  decode(repeat('33', 32), 'hex')
);
SELECT * FROM axiom_private.operator_pause_runtime(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration)
);
GRANT SELECT ON pending_rotation TO ed_axiom_mailbox_owner;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_pause_fencing$
BEGIN
  IF (SELECT status FROM axiom_private.runtime_registry
      WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)) <> 'paused'
     OR (SELECT status FROM axiom_private.workspace_grants
         WHERE grant_id = (SELECT grant_id FROM lifecycle_grant)) <> 'revoked'
     OR (SELECT status FROM axiom_private.runtime_keys
         WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
           AND key_id = 'lifecycle-key-3') <> 'revoked'
     OR (SELECT status FROM axiom_private.pairing_challenges
         WHERE challenge_id = (SELECT challenge_id FROM pending_rotation)) <> 'revoked'
     OR (SELECT count(*) FROM axiom_private.messages
         WHERE message_id IN (
           '74000000-0000-4000-8000-000000000042',
           '74000000-0000-4000-8000-000000000043'
         ) AND status = 'cancelled') <> 2
     OR (SELECT count(*) FROM axiom_private.deliveries
         WHERE delivery_id IN (
           'a4000000-0000-4000-8000-000000000042',
           'a4000000-0000-4000-8000-000000000043'
         ) AND status = 'cancelled' AND lease_token_sha256 IS NULL
           AND lease_expires_at IS NULL AND claimed_at IS NULL
           AND fencing_generation >= 1 AND completed_at IS NOT NULL) <> 2
     OR (SELECT fencing_generation FROM axiom_private.deliveries
         WHERE delivery_id = 'a4000000-0000-4000-8000-000000000043') <> 2 THEN
    RAISE EXCEPTION 'Axiom pause did not fence pending/leased messages, grants and key challenges';
  END IF;
END;
$assert_pause_fencing$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
SELECT * FROM axiom_private.operator_resume_runtime(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration)
);
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_resume_requires_reapproval$
BEGIN
  IF (SELECT status FROM axiom_private.runtime_registry
      WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)) <> 'active'
     OR (SELECT count(*) FROM axiom_private.workspace_grants
         WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
           AND status = 'active') <> 0 THEN
    RAISE EXCEPTION 'Axiom resume restored a revoked workspace grant without explicit reapproval';
  END IF;
END;
$assert_resume_requires_reapproval$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE replacement_grant AS
SELECT *
FROM axiom_private.operator_create_workspace_grant(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration),
  ARRAY['message.send'],
  clock_timestamp() + interval '1 hour'
);
SELECT * FROM axiom_private.operator_revoke_runtime(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM lifecycle_registration)
);
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_runtime_revocation$
BEGIN
  IF (SELECT status FROM axiom_private.runtime_registry
      WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)) <> 'revoked'
     OR EXISTS (
       SELECT 1 FROM axiom_private.runtime_keys
       WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
         AND status <> 'revoked'
     )
     OR EXISTS (
       SELECT 1 FROM axiom_private.workspace_grants
       WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
         AND status = 'active'
     )
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM lifecycle_registration)
           AND event_type IN (
             'runtime.paired', 'runtime.key_rotated', 'runtime.key_retired',
             'runtime.paused', 'runtime.resumed', 'runtime.revoked'
           )) <> 6 THEN
    RAISE EXCEPTION 'Axiom runtime revocation did not permanently fence keys and grants or preserve audit history';
  END IF;
END;
$assert_runtime_revocation$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_revoked_runtime_cannot_resume$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_resume_runtime(
      '14000000-0000-4000-8000-000000000042',
      '24000000-0000-4000-8000-000000000042',
      (SELECT runtime_id FROM lifecycle_registration)
    );
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Axiom runtime was resumed after irreversible revocation'; END IF;
END;
$assert_revoked_runtime_cannot_resume$;
RESET ROLE;

-- An owner/admin can clean up a runtime whose first pairing challenge was never completed.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_lifecycle_test_context('axiom-lifecycle-owner');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE unpaired_registration AS
SELECT *
FROM axiom_private.operator_create_pairing_challenge_idempotent(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  'b4000000-0000-4000-8000-000000000042',
  'unpaired-runtime-key',
  'Unpaired Axiom Runtime',
  (SELECT key3_pem FROM axiom_lifecycle_keys),
  encode(pg_catalog.sha256(convert_to((SELECT key3_pem FROM axiom_lifecycle_keys), 'UTF8')), 'hex'),
  decode(repeat('55', 32), 'hex'),
  'ci', 'test', 'unpaired-host'
);
SELECT * FROM axiom_private.operator_revoke_runtime(
  '14000000-0000-4000-8000-000000000042',
  '24000000-0000-4000-8000-000000000042',
  (SELECT runtime_id FROM unpaired_registration)
);
RESET ROLE;

DO $assert_unpaired_runtime_revoked$
BEGIN
  IF (SELECT status FROM axiom_private.runtime_registry
      WHERE runtime_id = (SELECT runtime_id FROM unpaired_registration)) <> 'revoked'
     OR (SELECT status FROM axiom_private.runtime_keys
         WHERE runtime_id = (SELECT runtime_id FROM unpaired_registration)
           AND key_id = 'unpaired-runtime-key') <> 'revoked'
     OR (SELECT status FROM axiom_private.pairing_challenges
         WHERE challenge_id = (SELECT challenge_id FROM unpaired_registration)) <> 'revoked' THEN
    RAISE EXCEPTION 'Axiom operator could not revoke an unpaired pending runtime';
  END IF;
END;
$assert_unpaired_runtime_revoked$;

ROLLBACK;
