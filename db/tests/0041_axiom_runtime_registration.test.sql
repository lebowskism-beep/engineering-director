-- Prove the first human operator mutation uses the signed owner/admin scope and is idempotent.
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

DO $assert_runtime_role_boundary$
BEGIN
  IF NOT has_schema_privilege('ed_runtime', 'axiom_private', 'USAGE')
     OR has_table_privilege('ed_runtime', 'axiom_private.runtime_registry', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.runtime_registry', 'INSERT')
     OR has_table_privilege('ed_runtime', 'axiom_private.pairing_challenges', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.operator_audit_events', 'SELECT')
     OR NOT has_function_privilege('ed_runtime',
       'axiom_private.register_runtime_with_pairing_challenge(uuid,uuid,uuid,text,text,text,text,text,bytea)', 'EXECUTE')
     OR has_function_privilege('ed_runtime',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('ed_axiom_mailbox_owner',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_axiom_login',
       'axiom_private.register_runtime_with_pairing_challenge(uuid,uuid,uuid,text,text,text,text,text,bytea)', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'axiom_private.register_runtime_with_pairing_challenge(uuid,uuid,uuid,text,text,text,text,text,bytea)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Axiom operator registration function privileges exceed the narrow server-side boundary';
  END IF;
END;
$assert_runtime_role_boundary$;

-- A signed owner context can create a pending runtime and one bound challenge.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE registration_result AS
SELECT *
FROM axiom_private.register_runtime_with_pairing_challenge(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000041',
  'CI Axiom Runtime',
  'test-version',
  'ci',
  'test-instance',
  'registration-key-1',
  decode(repeat('12', 32), 'hex')
);
RESET ROLE;
DO $assert_registration_created$
DECLARE
  result_row record;
BEGIN
  SELECT * INTO STRICT result_row FROM registration_result;
  IF result_row.runtime_id IS NULL
     OR result_row.challenge_id IS NULL
     OR result_row.tenant_id <> '14000000-0000-4000-8000-000000000041'
     OR result_row.workspace_id <> '24000000-0000-4000-8000-000000000041'
     OR result_row.approved_by_subject <> 'axiom-registration-owner'
     OR result_row.challenge_bytes <> decode(repeat('12', 32), 'hex')
     OR result_row.expires_at <= clock_timestamp()
     OR result_row.expires_at > clock_timestamp() + interval '5 minutes'
     OR result_row.runtime_status <> 'pending'
     OR result_row.challenge_status <> 'pending'
     OR result_row.replayed THEN
    RAISE EXCEPTION 'Axiom runtime registration did not return its exact operator-bound challenge';
  END IF;
  IF (SELECT status FROM axiom_private.runtime_registry WHERE runtime_id = result_row.runtime_id) <> 'pending' THEN
    RAISE EXCEPTION 'New Axiom runtime did not start in pending state';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges
    WHERE challenge_id = result_row.challenge_id
      AND runtime_id = result_row.runtime_id
      AND tenant_id = result_row.tenant_id
      AND workspace_id = result_row.workspace_id
      AND approved_by_subject = result_row.approved_by_subject
      AND key_id = 'registration-key-1'
      AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Pairing challenge is not bound to the exact runtime/operator/workspace/key';
  END IF;
  IF (SELECT count(*) FROM axiom_private.operator_audit_events
      WHERE runtime_id = result_row.runtime_id
        AND actor_subject = 'axiom-registration-owner'
        AND tenant_id = result_row.tenant_id
        AND workspace_id = result_row.workspace_id) <> 2 THEN
    RAISE EXCEPTION 'Runtime registration did not append both operator audit events';
  END IF;
END;
$assert_registration_created$;

-- Repeating the same scoped idempotency key returns the original runtime and
-- challenge even if the application generated a fresh random challenge buffer.
SET ROLE ed_runtime;
CREATE TEMP TABLE registration_replay AS
SELECT *
FROM axiom_private.register_runtime_with_pairing_challenge(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000041',
  'CI Axiom Runtime',
  'test-version',
  'ci',
  'test-instance',
  'registration-key-1',
  decode(repeat('34', 32), 'hex')
);
RESET ROLE;
DO $assert_registration_replay$
BEGIN
  IF (SELECT count(*) FROM registration_replay) <> 1
     OR (SELECT runtime_id FROM registration_replay) <> (SELECT runtime_id FROM registration_result)
     OR (SELECT challenge_id FROM registration_replay) <> (SELECT challenge_id FROM registration_result)
     OR (SELECT challenge_bytes FROM registration_replay) <> (SELECT challenge_bytes FROM registration_result)
     OR (SELECT runtime_status FROM registration_replay) <> 'pending'
     OR (SELECT challenge_status FROM registration_replay) <> 'pending'
     OR NOT (SELECT replayed FROM registration_replay)
     OR (SELECT count(*) FROM axiom_private.operator_audit_events) <> 2 THEN
    RAISE EXCEPTION 'Axiom registration replay created duplicate runtime/challenge/audit effects';
  END IF;
END;
$assert_registration_replay$;

-- Operator audit is append-only even for its table owner.
SET ROLE ed_axiom_mailbox_owner;
DO $assert_operator_audit_immutable$
DECLARE
  event_value uuid;
  rejected boolean := false;
BEGIN
  SELECT event_id INTO STRICT event_value
  FROM axiom_private.operator_audit_events
  LIMIT 1;
  BEGIN
    UPDATE axiom_private.operator_audit_events
    SET details = '{}'::jsonb
    WHERE event_id = event_value;
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom operator audit event was mutable';
  END IF;
END;
$assert_operator_audit_immutable$;
RESET ROLE;

-- Reusing the same key with different immutable fields is a conflict.
SET ROLE ed_runtime;
DO $assert_idempotency_conflict$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000041',
      'Different Label',
      'test-version',
      'ci',
      'test-instance',
      'registration-key-1',
      decode(repeat('56', 32), 'hex')
    );
  EXCEPTION WHEN unique_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom registration idempotency key accepted changed request fields';
  END IF;
END;
$assert_idempotency_conflict$;
RESET ROLE;

-- A member can authenticate normally but cannot create an Axiom runtime.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-member');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_member_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000042',
      'Member Runtime',
      NULL, NULL, NULL,
      'member-key',
      decode(repeat('78', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Workspace member created an Axiom runtime';
  END IF;
END;
$assert_member_denied$;
RESET ROLE;

-- Active admins receive the same narrow operator capability as owners.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-admin');
RESET ROLE;
SET ROLE ed_runtime;
CREATE TEMP TABLE admin_registration AS
SELECT *
FROM axiom_private.register_runtime_with_pairing_challenge(
  '14000000-0000-4000-8000-000000000041',
  '24000000-0000-4000-8000-000000000041',
  '34000000-0000-4000-8000-000000000043',
  'CI Axiom Admin Runtime',
  NULL, NULL, NULL,
  'admin-key',
  decode(repeat('89', 32), 'hex')
);
RESET ROLE;
DO $assert_admin_registration$
BEGIN
  IF (SELECT approved_by_subject FROM admin_registration) <> 'axiom-registration-admin'
     OR (SELECT runtime_status FROM admin_registration) <> 'pending' THEN
    RAISE EXCEPTION 'Active workspace admin could not register an Axiom runtime';
  END IF;
END;
$assert_admin_registration$;

-- Caller-supplied scope cannot override the signed workspace context.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_wrong_workspace_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000099',
      '34000000-0000-4000-8000-000000000044',
      'Wrong Workspace Runtime',
      NULL, NULL, NULL,
      'wrong-scope-key',
      decode(repeat('9a', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom registration accepted caller-supplied workspace outside the signed context';
  END IF;
END;
$assert_wrong_workspace_denied$;
RESET ROLE;

-- Expired and forged signed contexts fail closed inside the database function.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner', -1, false);
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_expired_context_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000045',
      'Expired Context Runtime',
      NULL, NULL, NULL,
      'expired-context-key',
      decode(repeat('ab', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom registration accepted an expired signed context';
  END IF;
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
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000046',
      'Forged Context Runtime',
      NULL, NULL, NULL,
      'forged-context-key',
      decode(repeat('bc', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom registration accepted a forged signed context';
  END IF;
END;
$assert_forged_context_denied$;
-- A currently active owner loses operator authority when membership is revoked.
SET ROLE ed_table_owner;
UPDATE app.tenant_memberships
SET status = 'revoked'
WHERE tenant_id = '14000000-0000-4000-8000-000000000041'
  AND user_subject = 'axiom-registration-owner';
RESET ROLE;
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_registration_test_context('axiom-registration-owner');
RESET ROLE;
SET ROLE ed_runtime;
DO $assert_revoked_membership_denied$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM axiom_private.register_runtime_with_pairing_challenge(
      '14000000-0000-4000-8000-000000000041',
      '24000000-0000-4000-8000-000000000041',
      '34000000-0000-4000-8000-000000000047',
      'Revoked Membership Runtime',
      NULL, NULL, NULL,
      'revoked-membership-key',
      decode(repeat('cd', 32), 'hex')
    );
  EXCEPTION WHEN insufficient_privilege THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Axiom registration accepted a revoked workspace membership';
  END IF;
END;
$assert_revoked_membership_denied$;
RESET ROLE;

ROLLBACK;
