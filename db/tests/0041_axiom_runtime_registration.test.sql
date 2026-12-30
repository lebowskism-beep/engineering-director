-- Prove idempotent, owner-authorized pairing challenge creation through the operator API.
BEGIN;

SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys(key_id, signing_key, key_status)
VALUES ('ci-axiom-registration-test', decode(repeat('ef', 32), 'hex'), 'active');
RESET ROLE;

SET ROLE ed_table_owner;
INSERT INTO app.tenants(id, name)
VALUES ('14000000-0000-4000-8000-000000000041', 'Axiom registration test');
INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status)
VALUES
  ('14000000-0000-4000-8000-000000000041', 'axiom-registration-owner', 'owner', 'active'),
  ('14000000-0000-4000-8000-000000000041', 'axiom-registration-admin', 'admin', 'active'),
  ('14000000-0000-4000-8000-000000000041', 'axiom-registration-member', 'member', 'active');
INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url)
VALUES (
  '24000000-0000-4000-8000-000000000041',
  '14000000-0000-4000-8000-000000000041',
  'axiom-registration-owner',
  'https://github.com/example/axiom-registration-test'
);
RESET ROLE;

CREATE TEMP TABLE axiom_test_public_key AS
SELECT E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE=\n-----END PUBLIC KEY-----\n'::text AS public_key_pem,
       encode(pg_catalog.sha256(convert_to(
         E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE=\n-----END PUBLIC KEY-----\n',
         'UTF8'
       )), 'hex') AS fingerprint_sha256;
GRANT SELECT ON axiom_test_public_key TO ed_runtime;

CREATE FUNCTION pg_temp.set_axiom_registration_test_context(
  subject_value text,
  lifetime_seconds integer DEFAULT 180,
  corrupt_signature boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
AS $set_axiom_registration_test_context$
DECLARE
  payload text;
  key_material bytea;
  issued_at bigint;
BEGIN
  SELECT signing_key INTO STRICT key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-axiom-registration-test';

  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-axiom-registration-test',
    'aud', 'engineering-director-db',
    'kind', 'tenant',
    'sub', subject_value,
    'tenant', '14000000-0000-4000-8000-000000000041',
    'workspace', '24000000-0000-4000-8000-000000000041',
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
$set_axiom_registration_test_context$;

DO $assert_operator_role_boundary$
BEGIN
  IF NOT has_function_privilege('ed_runtime',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege('ed_runtime',
       'axiom_private.operator_create_pairing_challenge(uuid,uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege('ed_runtime',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_axiom_login',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('ed_axiom_mailbox_owner',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_table_privilege('ed_runtime', 'axiom_private.runtime_registry', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.runtime_registry', 'INSERT')
     OR has_table_privilege('ed_runtime', 'axiom_private.pairing_challenges', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.operator_audit_events', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.operator_pairing_idempotency', 'SELECT') THEN
    RAISE EXCEPTION 'Axiom operator pairing function privileges exceed the narrow server-side boundary';
  END IF;
END;
$assert_operator_role_boundary$;

-- A signed owner context creates exactly one pending runtime, public key and challenge.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE registration_result AS
SELECT *
FROM axiom_private.operator_create_pairing_challenge_idempotent(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000041',
  'registration-key-1',
  'CI Axiom Runtime',
  (SELECT public_key_pem FROM axiom_test_public_key),
  (SELECT fingerprint_sha256 FROM axiom_test_public_key),
  decode(repeat('12', 32), 'hex'),
  'test-version', 'ci', 'test-instance'
);
DO $grant_registration_result_to_session$
BEGIN
  EXECUTE format('GRANT SELECT ON registration_result TO %I', session_user);
END;
$grant_registration_result_to_session$;
RESET ROLE;
DO $assert_registration_created$
BEGIN
  IF (SELECT count(*) FROM registration_result) <> 1
     OR (SELECT runtime_status FROM registration_result) <> 'pending'
     OR (SELECT key_status FROM registration_result) <> 'pending'
     OR (SELECT challenge_status FROM registration_result) <> 'pending'
     OR (SELECT approved_by_subject FROM registration_result) <> 'axiom-registration-owner'
     OR (SELECT tenant_id FROM registration_result) <> '14000000-0000-4000-8000-000000000041'
     OR (SELECT workspace_id FROM registration_result) <> '24000000-0000-4000-8000-000000000041'
     OR (SELECT challenge_bytes FROM registration_result) <> decode(repeat('12', 32), 'hex')
     OR (SELECT fingerprint_sha256 FROM registration_result) <> (SELECT fingerprint_sha256 FROM axiom_test_public_key)
     OR (SELECT expires_at FROM registration_result) <= clock_timestamp()
     OR (SELECT replayed FROM registration_result) THEN
    RAISE EXCEPTION 'Axiom pairing registration did not preserve the exact signed operator scope';
  END IF;
  IF (SELECT count(*) FROM axiom_private.operator_audit_events
      WHERE runtime_id = (SELECT runtime_id FROM registration_result)
        AND actor_subject = 'axiom-registration-owner') <> 1 THEN
    RAISE EXCEPTION 'Axiom pairing registration did not append its audit event';
  END IF;
END;
$assert_registration_created$;

SET ROLE ed_runtime;
CREATE TEMP TABLE runtime_status_result AS
SELECT *
FROM axiom_private.operator_list_workspace_runtime_status(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041'
);
DO $grant_runtime_status_result_to_session$
BEGIN
  EXECUTE format('GRANT SELECT ON runtime_status_result TO %I', session_user);
END;
$grant_runtime_status_result_to_session$;
RESET ROLE;
DO $assert_pending_runtime_visible$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM runtime_status_result
    WHERE runtime_id = (SELECT runtime_id FROM registration_result)
      AND runtime_status = 'pending'
      AND key_status = 'pending'
      AND challenge_status = 'pending'
      AND grant_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Pending Axiom runtime is missing from operator status';
  END IF;
END;
$assert_pending_runtime_visible$;

-- Same idempotency key and immutable request returns the original challenge,
-- even when a retry generates a new challenge buffer.
SET ROLE ed_runtime;
CREATE TEMP TABLE registration_replay AS
SELECT *
FROM axiom_private.operator_create_pairing_challenge_idempotent(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000041',
  'registration-key-1',
  'CI Axiom Runtime',
  (SELECT public_key_pem FROM axiom_test_public_key),
  (SELECT fingerprint_sha256 FROM axiom_test_public_key),
  decode(repeat('34', 32), 'hex'),
  'test-version', 'ci', 'test-instance'
);
DO $grant_registration_replay_to_session$
BEGIN
  EXECUTE format('GRANT SELECT ON registration_replay TO %I', session_user);
END;
$grant_registration_replay_to_session$;
RESET ROLE;
DO $assert_registration_replay$
BEGIN
  IF (SELECT runtime_id FROM registration_replay) <> (SELECT runtime_id FROM registration_result)
     OR (SELECT challenge_id FROM registration_replay) <> (SELECT challenge_id FROM registration_result)
     OR (SELECT challenge_bytes FROM registration_replay) <> (SELECT challenge_bytes FROM registration_result)
     OR NOT (SELECT replayed FROM registration_replay)
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)) <> 1 THEN
    RAISE EXCEPTION 'Axiom pairing idempotent replay duplicated runtime, challenge or audit effects';
  END IF;
END;
$assert_registration_replay$;

-- A reused key with changed immutable fields is rejected.
SET ROLE ed_runtime;
DO $assert_idempotency_conflict$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_pairing_challenge_idempotent(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000041',
      'registration-key-1',
      'Different Label',
      (SELECT public_key_pem FROM axiom_test_public_key),
      (SELECT fingerprint_sha256 FROM axiom_test_public_key),
      decode(repeat('56', 32), 'hex'),
      'test-version', 'ci', 'test-instance'
    );
  EXCEPTION WHEN unique_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom pairing idempotency key accepted changed registration fields';
  END IF;
END;
$assert_idempotency_conflict$;
RESET ROLE;

-- Members, wrong scope, expired and forged signed contexts cannot register.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-member');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_member_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_pairing_challenge_idempotent(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000042',
      'member-key',
      'Member Runtime',
      (SELECT public_key_pem FROM axiom_test_public_key),
      (SELECT fingerprint_sha256 FROM axiom_test_public_key),
      decode(repeat('78', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Workspace member created an Axiom runtime'; END IF;
END;
$assert_member_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_wrong_scope_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_pairing_challenge_idempotent(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000099',
      '34000000-0000-4000-8000-000000000043',
      'wrong-scope-key',
      'Wrong Scope Runtime',
      (SELECT public_key_pem FROM axiom_test_public_key),
      (SELECT fingerprint_sha256 FROM axiom_test_public_key),
      decode(repeat('9a', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Axiom registration accepted workspace outside signed context'; END IF;
END;
$assert_wrong_scope_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner', -1, false);
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_expired_context_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_pairing_challenge_idempotent(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000044',
      'expired-key',
      'Expired Context Runtime',
      (SELECT public_key_pem FROM axiom_test_public_key),
      (SELECT fingerprint_sha256 FROM axiom_test_public_key),
      decode(repeat('ab', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Axiom registration accepted expired signed context'; END IF;
END;
$assert_expired_context_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner', 180, true);
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_forged_context_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.operator_create_pairing_challenge_idempotent(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000045',
      'forged-key',
      'Forged Context Runtime',
      (SELECT public_key_pem FROM axiom_test_public_key),
      (SELECT fingerprint_sha256 FROM axiom_test_public_key),
      decode(repeat('bc', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Axiom registration accepted forged signed context'; END IF;
END;
$assert_forged_context_denied$;
RESET ROLE;

-- Active admins are allowed to create the pairing challenge.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-admin');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE admin_registration AS
SELECT *
FROM axiom_private.operator_create_pairing_challenge_idempotent(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000046',
  'admin-key',
  'CI Axiom Admin Runtime',
  (SELECT public_key_pem FROM axiom_test_public_key),
  (SELECT fingerprint_sha256 FROM axiom_test_public_key),
  decode(repeat('89', 32), 'hex')
);
DO $grant_admin_registration_to_session$
BEGIN
  EXECUTE format('GRANT SELECT ON admin_registration TO %I', session_user);
END;
$grant_admin_registration_to_session$;
RESET ROLE;
DO $assert_admin_registration$
BEGIN
  IF (SELECT approved_by_subject FROM admin_registration) <> 'axiom-registration-admin'
     OR (SELECT runtime_status FROM admin_registration) <> 'pending' THEN
    RAISE EXCEPTION 'Active workspace admin could not register an Axiom runtime';
  END IF;
END;
$assert_admin_registration$;

-- Pair the owner-created runtime, then prove grant idempotency, conflict,
-- revocation and replacement behavior under the signed operator context.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_workspace_grant_lifecycle$
DECLARE
  runtime_value uuid;
  challenge_value uuid;
  expiry_value timestamptz := clock_timestamp() + interval '1 hour';
  first_grant uuid;
  replayed_grant uuid;
  replacement_grant uuid;
  conflict_rejected boolean := false;
BEGIN
  SELECT runtime_id, challenge_id INTO STRICT runtime_value, challenge_value
  FROM registration_result;

  PERFORM * FROM axiom_private.operator_complete_pairing_challenge(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    challenge_value
  );

  SELECT grant_id INTO STRICT first_grant
  FROM axiom_private.operator_create_workspace_grant(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value,
    ARRAY['message.send'],
    expiry_value
  );

  SELECT grant_id INTO STRICT replayed_grant
  FROM axiom_private.operator_create_workspace_grant(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value,
    ARRAY['message.send'],
    expiry_value
  );
  IF replayed_grant <> first_grant THEN
    RAISE EXCEPTION 'Repeated identical Axiom grant approval created a duplicate grant';
  END IF;

  BEGIN
    PERFORM * FROM axiom_private.operator_create_workspace_grant(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      runtime_value,
      ARRAY['message.receive'],
      expiry_value
    );
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    conflict_rejected := true;
  END;
  IF NOT conflict_rejected THEN
    RAISE EXCEPTION 'Axiom grant changed capabilities while an active grant existed';
  END IF;

  PERFORM * FROM axiom_private.operator_revoke_workspace_grant(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    first_grant
  );

  SELECT grant_id INTO STRICT replacement_grant
  FROM axiom_private.operator_create_workspace_grant(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value,
    ARRAY['message.receive'],
    expiry_value
  );
  IF replacement_grant = first_grant THEN
    RAISE EXCEPTION 'Axiom grant replacement reused the revoked grant';
  END IF;
END;
$assert_workspace_grant_lifecycle$;
RESET ROLE;

DO $assert_workspace_grant_audit$
BEGIN
  IF (SELECT count(*) FROM axiom_private.operator_audit_events
      WHERE runtime_id = (SELECT runtime_id FROM registration_result)
        AND event_type = 'workspace_grant.created') <> 2
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND event_type = 'workspace_grant.revoked') <> 1
     OR (SELECT count(*) FROM axiom_private.workspace_grants
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND status = 'active') <> 1 THEN
    RAISE EXCEPTION 'Axiom grant replay/revoke/replacement audit or state is inconsistent';
  END IF;
END;
$assert_workspace_grant_audit$;

-- Rotate the Ed25519 key, retire the old key, and prove pause/resume/revoke
-- are global runtime operations fenced to the original pairing workspace.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_runtime_key_and_lifecycle$
DECLARE
  runtime_value uuid;
  rotation_challenge uuid;
  second_public_key text := E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=\n-----END PUBLIC KEY-----\n';
  second_fingerprint text;
  active_keys integer;
  lifecycle_status text;
BEGIN
  SELECT runtime_id INTO STRICT runtime_value FROM registration_result;
  second_fingerprint := encode(
    pg_catalog.sha256(convert_to(second_public_key, 'UTF8')), 'hex'
  );

  SELECT challenge_id INTO STRICT rotation_challenge
  FROM axiom_private.operator_create_key_rotation_challenge(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value,
    'axiom-key-2',
    second_public_key,
    second_fingerprint,
    decode(repeat('cd', 32), 'hex')
  );

  PERFORM * FROM axiom_private.operator_get_pairing_challenge(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    rotation_challenge
  );
  PERFORM * FROM axiom_private.operator_complete_pairing_challenge(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    rotation_challenge
  );

  PERFORM * FROM axiom_private.operator_retire_runtime_key(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value,
    'registration-key-1'
  );

  SELECT count(*) INTO active_keys
  FROM axiom_private.operator_list_runtime_keys(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value
  )
  WHERE status = 'active';
  IF active_keys <> 1 THEN
    RAISE EXCEPTION 'Axiom key rotation did not leave exactly one active key after retiring the old key';
  END IF;

  SELECT status INTO lifecycle_status
  FROM axiom_private.operator_pause_runtime(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value
  );
  IF lifecycle_status <> 'paused' THEN
    RAISE EXCEPTION 'Axiom runtime did not enter paused state';
  END IF;
  IF EXISTS (
    SELECT 1 FROM axiom_private.workspace_grants
    WHERE runtime_id = runtime_value AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Pausing Axiom left an active workspace grant';
  END IF;

  SELECT status INTO lifecycle_status
  FROM axiom_private.operator_resume_runtime(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value
  );
  IF lifecycle_status <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime did not resume to active state';
  END IF;
  IF EXISTS (
    SELECT 1 FROM axiom_private.workspace_grants
    WHERE runtime_id = runtime_value AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Resuming Axiom silently restored a revoked workspace grant';
  END IF;

  SELECT status INTO lifecycle_status
  FROM axiom_private.operator_revoke_runtime(
    '14000000-0000-4000-8000-000000000041',
    '24000000-0000-4000-8000-000000000041',
    runtime_value
  );
  IF lifecycle_status <> 'revoked' THEN
    RAISE EXCEPTION 'Axiom runtime did not enter revoked state';
  END IF;
  IF EXISTS (
    SELECT 1 FROM axiom_private.runtime_keys
    WHERE runtime_id = runtime_value AND status <> 'revoked'
  ) OR EXISTS (
    SELECT 1 FROM axiom_private.workspace_grants
    WHERE runtime_id = runtime_value AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Axiom runtime revocation left active keys or grants';
  END IF;
END;
$assert_runtime_key_and_lifecycle$;
RESET ROLE;

DO $assert_runtime_lifecycle_audit$
BEGIN
  IF (SELECT count(*) FROM axiom_private.operator_audit_events
      WHERE runtime_id = (SELECT runtime_id FROM registration_result)
        AND event_type = 'runtime.key_rotated') <> 1
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND event_type = 'runtime.key_retired') <> 1
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND event_type = 'runtime.paused') <> 1
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND event_type = 'runtime.resumed') <> 1
     OR (SELECT count(*) FROM axiom_private.operator_audit_events
         WHERE runtime_id = (SELECT runtime_id FROM registration_result)
           AND event_type = 'runtime.revoked') <> 1 THEN
    RAISE EXCEPTION 'Axiom key lifecycle audit trail is incomplete';
  END IF;
END;
$assert_runtime_lifecycle_audit$;

-- Audit records cannot be changed, even by the table-owning role.
SET ROLE ed_axiom_mailbox_owner;
DO $assert_operator_audit_immutable$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    UPDATE axiom_private.operator_audit_events
    SET details = '{}'::jsonb
    WHERE actor_subject = 'axiom-registration-owner';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Axiom operator audit event was mutable'; END IF;
END;
$assert_operator_audit_immutable$;
RESET ROLE;

ROLLBACK;
