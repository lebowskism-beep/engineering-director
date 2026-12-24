-- Disposable PostgreSQL proof for a signed, transaction-local tenant context.
-- This is deliberately isolated from the application's real schema and roles.
-- Run as the CI database owner/superuser in a fresh test database.
BEGIN;

CREATE ROLE isolation_proof_owner
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE isolation_proof_runtime
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

CREATE SCHEMA isolation_proof AUTHORIZATION CURRENT_USER;
CREATE SCHEMA isolation_proof_private AUTHORIZATION isolation_proof_owner;
CREATE EXTENSION pgcrypto WITH SCHEMA isolation_proof_private;

CREATE TABLE isolation_proof_private.context_keys (
  key_id text PRIMARY KEY,
  signing_key bytea NOT NULL
);
ALTER TABLE isolation_proof_private.context_keys OWNER TO isolation_proof_owner;
INSERT INTO isolation_proof_private.context_keys (key_id, signing_key)
VALUES ('active', convert_to('disposable-ci-only-signing-key', 'UTF8'));
GRANT SELECT ON isolation_proof_private.context_keys TO isolation_proof_owner;
GRANT USAGE ON SCHEMA isolation_proof TO isolation_proof_owner;
REVOKE ALL ON isolation_proof_private.context_keys FROM PUBLIC, isolation_proof_runtime;

CREATE TABLE isolation_proof.memberships (
  tenant_id uuid NOT NULL,
  user_subject text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'revoked')),
  PRIMARY KEY (tenant_id, user_subject)
);

CREATE TABLE isolation_proof.documents (
  id integer PRIMARY KEY,
  tenant_id uuid NOT NULL,
  body text NOT NULL
);

-- The row lock prevents a concurrent membership revocation from racing a
-- protected operation. PostgreSQL requires UPDATE privilege for SELECT FOR
-- SHARE, so grant it only on the status column to the non-login verifier owner.
-- The owner has no login and the runtime role cannot assume it.
GRANT SELECT ON isolation_proof.memberships TO isolation_proof_owner;
GRANT UPDATE (status) ON isolation_proof.memberships TO isolation_proof_owner;

INSERT INTO isolation_proof.memberships (tenant_id, user_subject, status) VALUES
  ('10000000-0000-4000-8000-000000000001', 'subject-a', 'active'),
  ('20000000-0000-4000-8000-000000000002', 'subject-b', 'active');

INSERT INTO isolation_proof.documents (id, tenant_id, body) VALUES
  (1, '10000000-0000-4000-8000-000000000001', 'tenant-a-secret'),
  (2, '20000000-0000-4000-8000-000000000002', 'tenant-b-secret');

-- The verifier must be able to perform its live membership check even when
-- the membership table itself is protected by forced RLS. Its non-login owner
-- receives a narrowly scoped policy; the runtime receives no membership policy.
ALTER TABLE isolation_proof.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE isolation_proof.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY verifier_membership_read ON isolation_proof.memberships
  FOR SELECT TO isolation_proof_owner USING (true);
CREATE POLICY verifier_membership_lock ON isolation_proof.memberships
  FOR UPDATE TO isolation_proof_owner USING (true) WITH CHECK (true);

CREATE FUNCTION isolation_proof_private.context_allows(target_tenant uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, isolation_proof_private
AS $function$
DECLARE
  payload_text text;
  signature_text text;
  context_claims jsonb;
  key_material bytea;
  expected_mac bytea;
  supplied_mac bytea;
  issued_at bigint;
  expires_at bigint;
  mismatch integer := 0;
  byte_index integer;
  active_member boolean := false;
BEGIN
  payload_text := nullif(current_setting('app.context_payload', true), '');
  signature_text := nullif(current_setting('app.context_signature', true), '');
  IF payload_text IS NULL OR signature_text IS NULL
     OR octet_length(payload_text) > 2048
     OR signature_text !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;

  SELECT signing_key INTO key_material
  FROM isolation_proof_private.context_keys
  WHERE key_id = 'active';
  IF key_material IS NULL THEN
    RETURN false;
  END IF;

  expected_mac := isolation_proof_private.hmac(
    convert_to(payload_text, 'UTF8'), key_material, 'sha256'
  );
  supplied_mac := decode(signature_text, 'hex');
  IF length(expected_mac) <> 32 OR length(supplied_mac) <> 32 THEN
    RETURN false;
  END IF;

  -- Compare all 32 bytes rather than returning at the first differing byte.
  FOR byte_index IN 0..31 LOOP
    mismatch := mismatch | (
      get_byte(expected_mac, byte_index) # get_byte(supplied_mac, byte_index)
    );
  END LOOP;
  IF mismatch <> 0 THEN
    RETURN false;
  END IF;

  context_claims := payload_text::jsonb;
  IF jsonb_typeof(context_claims) IS DISTINCT FROM 'object'
     OR context_claims->>'v' IS DISTINCT FROM '1'
     OR context_claims->>'aud' IS DISTINCT FROM 'engineering-director-db'
     OR context_claims->>'sub' IS NULL
     OR length(context_claims->>'sub') NOT BETWEEN 1 AND 255
     OR context_claims->>'tenant' IS NULL
     OR (context_claims->>'tenant')::uuid <> target_tenant THEN
    RETURN false;
  END IF;

  issued_at := (context_claims->>'iat')::bigint;
  expires_at := (context_claims->>'exp')::bigint;
  IF issued_at IS NULL OR expires_at IS NULL
     OR issued_at > extract(epoch FROM statement_timestamp())::bigint + 30
     OR expires_at <= extract(epoch FROM statement_timestamp())::bigint
     OR expires_at <= issued_at
     OR expires_at - issued_at > 300 THEN
    RETURN false;
  END IF;

  -- Membership is live-checked in the same statement/transaction as the
  -- protected row access. A valid signature does not preserve revoked access.
  SELECT membership.status = 'active' INTO active_member
  FROM isolation_proof.memberships AS membership
  WHERE membership.tenant_id = target_tenant
    AND membership.user_subject = context_claims->>'sub'
  FOR SHARE;

  RETURN COALESCE(active_member, false);
EXCEPTION WHEN OTHERS THEN
  -- Malformed claims and verifier errors fail closed.
  RETURN false;
END;
$function$;

ALTER FUNCTION isolation_proof_private.context_allows(uuid)
  OWNER TO isolation_proof_owner;
REVOKE ALL ON FUNCTION isolation_proof_private.context_allows(uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA isolation_proof TO isolation_proof_runtime;
GRANT USAGE ON SCHEMA isolation_proof_private TO isolation_proof_runtime;
GRANT EXECUTE ON FUNCTION isolation_proof_private.context_allows(uuid)
  TO isolation_proof_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON isolation_proof.documents
  TO isolation_proof_runtime;

ALTER TABLE isolation_proof.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE isolation_proof.documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_context_isolation ON isolation_proof.documents
  USING (isolation_proof_private.context_allows(tenant_id))
  WITH CHECK (isolation_proof_private.context_allows(tenant_id));

-- Assert the role split before exercising the policy as the runtime identity.
DO $assert_roles$
BEGIN
  IF (SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolcanlogin
      FROM pg_roles WHERE rolname = 'isolation_proof_runtime') THEN
    RAISE EXCEPTION 'runtime role has login, administrative, or RLS-bypass capability';
  END IF;
  IF (SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolcanlogin
      FROM pg_roles WHERE rolname = 'isolation_proof_owner') THEN
    RAISE EXCEPTION 'verifier owner has login, administrative, or RLS-bypass capability';
  END IF;
  IF pg_has_role('isolation_proof_runtime', 'isolation_proof_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'runtime can assume verifier-owner role';
  END IF;
  IF has_table_privilege('isolation_proof_runtime',
      'isolation_proof_private.context_keys', 'SELECT') THEN
    RAISE EXCEPTION 'runtime can read the signing key';
  END IF;
  IF has_schema_privilege('isolation_proof_runtime', 'isolation_proof_private', 'CREATE') THEN
    RAISE EXCEPTION 'runtime can create objects in the verifier schema';
  END IF;
  IF has_table_privilege('isolation_proof_runtime',
      'isolation_proof.documents', 'TRUNCATE') THEN
    RAISE EXCEPTION 'runtime can truncate protected data';
  END IF;
  IF has_table_privilege('isolation_proof_runtime',
      'isolation_proof.memberships', 'SELECT') THEN
    RAISE EXCEPTION 'runtime can directly read membership records';
  END IF;
  IF NOT has_table_privilege('isolation_proof_runtime',
      'isolation_proof.documents', 'SELECT') THEN
    RAISE EXCEPTION 'runtime test role lacks expected document read access';
  END IF;
END;
$assert_roles$;

-- Missing context grants no row visibility.
SET ROLE isolation_proof_runtime;
DO $assert_missing_context$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'missing context exposed protected rows';
  END IF;
END;
$assert_missing_context$;
RESET ROLE;

-- The test harness signs the exact payload as the trusted application would.
-- The runtime receives only the signed envelope, never the key.
-- Build a valid JSON payload with integer timestamps and sign its exact bytes.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'engineering-director-db',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001',
    'iat', extract(epoch FROM clock_timestamp())::bigint::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint + 180)::text
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);

SET ROLE isolation_proof_runtime;
DO $assert_valid_context$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 1
     OR (SELECT body FROM isolation_proof.documents WHERE id = 1) <> 'tenant-a-secret' THEN
    RAISE EXCEPTION 'valid tenant A context did not expose exactly tenant A data';
  END IF;
  IF EXISTS (SELECT 1 FROM isolation_proof.documents WHERE id = 2) THEN
    RAISE EXCEPTION 'tenant A context exposed tenant B data';
  END IF;
END;
$assert_valid_context$;
RESET ROLE;

-- Change the tenant claim but retain tenant A's signature. A caller-set GUC
-- must not become authority: the altered envelope is rejected.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'engineering-director-db',
    'sub', 'subject-b',
    'tenant', '20000000-0000-4000-8000-000000000002',
    'iat', extract(epoch FROM clock_timestamp())::bigint::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint + 180)::text
  )::text,
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_tampered_context$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'tampered context exposed protected rows';
  END IF;
  BEGIN
    INSERT INTO isolation_proof.documents (id, tenant_id, body)
    VALUES (3, '20000000-0000-4000-8000-000000000002', 'forged-write');
    RAISE EXCEPTION 'tampered context unexpectedly wrote tenant B data';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$assert_tampered_context$;
RESET ROLE;

-- A correctly signed envelope with the wrong audience must still be rejected.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'different-service',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001',
    'iat', extract(epoch FROM clock_timestamp())::bigint::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint + 180)::text
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_wrong_audience$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'wrong-audience signed context exposed protected rows';
  END IF;
END;
$assert_wrong_audience$;
RESET ROLE;

-- A correctly signed but expired envelope must be rejected.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'engineering-director-db',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001',
    'iat', (extract(epoch FROM clock_timestamp())::bigint - 600)::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint - 300)::text
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_expired_context$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'expired signed context exposed protected rows';
  END IF;
END;
$assert_expired_context$;
RESET ROLE;

-- Required claims must be present even when the incomplete envelope has a
-- valid MAC. Missing JSON fields otherwise yield SQL NULL in boolean checks.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001',
    'iat', extract(epoch FROM clock_timestamp())::bigint::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint + 180)::text
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_missing_audience$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'signed context without audience exposed protected rows';
  END IF;
END;
$assert_missing_audience$;
RESET ROLE;

SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'engineering-director-db',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001'
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_missing_timestamps$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'signed context without timestamps exposed protected rows';
  END IF;
END;
$assert_missing_timestamps$;
RESET ROLE;

-- Malformed JSON with a valid MAC must fail closed rather than escaping the
-- verifier's exception boundary.
SELECT set_config('app.context_payload', '{', true);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
SET ROLE isolation_proof_runtime;
DO $assert_malformed_context$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'malformed signed context exposed protected rows';
  END IF;
END;
$assert_malformed_context$;
RESET ROLE;

-- Restore a valid tenant A signature, revoke membership, and prove that the
-- same still-unexpired envelope no longer grants access.
SELECT set_config(
  'app.context_payload',
  json_build_object(
    'v', '1',
    'aud', 'engineering-director-db',
    'sub', 'subject-a',
    'tenant', '10000000-0000-4000-8000-000000000001',
    'iat', extract(epoch FROM clock_timestamp())::bigint::text,
    'exp', (extract(epoch FROM clock_timestamp())::bigint + 180)::text
  )::text,
  true
);
SELECT set_config(
  'app.context_signature',
  encode(
    isolation_proof_private.hmac(
      convert_to(current_setting('app.context_payload'), 'UTF8'),
      convert_to('disposable-ci-only-signing-key', 'UTF8'),
      'sha256'
    ),
    'hex'
  ),
  true
);
UPDATE isolation_proof.memberships
SET status = 'revoked'
WHERE tenant_id = '10000000-0000-4000-8000-000000000001'
  AND user_subject = 'subject-a';

SET ROLE isolation_proof_runtime;
DO $assert_revoked_membership$
BEGIN
  IF (SELECT count(*) FROM isolation_proof.documents) <> 0 THEN
    RAISE EXCEPTION 'revoked membership retained tenant access';
  END IF;
END;
$assert_revoked_membership$;
RESET ROLE;

ROLLBACK;
