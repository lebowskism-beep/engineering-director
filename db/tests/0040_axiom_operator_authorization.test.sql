-- Prove the Axiom operator helper trusts only a live signed owner/admin workspace context.
BEGIN;

DO $assert_operator_helper_privileges$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc AS procedure
    JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    JOIN pg_roles AS owner_role ON owner_role.oid = procedure.proowner
    WHERE namespace.nspname = 'app_private'
      AND procedure.proname = 'require_axiom_workspace_operator'
      AND procedure.pronargs = 0
      AND procedure.prosecdef
      AND owner_role.rolname = 'ed_context_verifier'
      AND procedure.proconfig @> ARRAY['search_path=pg_catalog, app_private, pg_temp']
  ) THEN
    RAISE EXCEPTION 'Axiom operator verifier is not a pinned SECURITY DEFINER function owned by ed_context_verifier';
  END IF;

  IF NOT has_function_privilege('ed_axiom_mailbox_owner',
       'app_private.require_axiom_workspace_operator()', 'EXECUTE')
     OR has_function_privilege('ed_runtime_login',
       'app_private.require_axiom_workspace_operator()', 'EXECUTE')
     OR has_function_privilege('ed_axiom_login',
       'app_private.require_axiom_workspace_operator()', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'app_private.require_axiom_workspace_operator()', 'EXECUTE')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.tenant_memberships', 'SELECT')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.tenants', 'SELECT')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.workspaces', 'SELECT')
     OR has_schema_privilege('ed_axiom_mailbox_owner', 'app', 'USAGE') THEN
    RAISE EXCEPTION 'Axiom operator verifier helper widened direct application or machine privileges';
  END IF;

  IF NOT has_schema_privilege('ed_axiom_mailbox_owner', 'app_private', 'USAGE') THEN
    RAISE EXCEPTION 'Axiom mailbox owner cannot resolve the single authorized context verifier helper';
  END IF;
END;
$assert_operator_helper_privileges$;

SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys(key_id, signing_key, key_status)
VALUES ('ci-axiom-operator-test', decode(repeat('cd', 32), 'hex'), 'active');
RESET ROLE;

SET ROLE ed_table_owner;
INSERT INTO app.tenants(id, name)
VALUES ('14000000-0000-4000-8000-000000000040', 'Axiom operator authorization test');
INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status)
VALUES
  ('14000000-0000-4000-8000-000000000040', 'axiom-operator-owner', 'owner', 'active'),
  ('14000000-0000-4000-8000-000000000040', 'axiom-operator-admin', 'admin', 'active'),
  ('14000000-0000-4000-8000-000000000040', 'axiom-operator-member', 'member', 'active'),
  ('14000000-0000-4000-8000-000000000040', 'axiom-operator-viewer', 'viewer', 'active');
INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url)
VALUES (
  '24000000-0000-4000-8000-000000000040',
  '14000000-0000-4000-8000-000000000040',
  'axiom-operator-owner',
  'https://github.com/example/axiom-operator-test'
);
RESET ROLE;

CREATE FUNCTION pg_temp.set_axiom_operator_test_context(
  subject_value text,
  tenant_value uuid DEFAULT '14000000-0000-4000-8000-000000000040',
  workspace_value uuid DEFAULT '24000000-0000-4000-8000-000000000040',
  lifetime_seconds integer DEFAULT 180,
  corrupt_signature boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
AS $set_axiom_operator_test_context$
DECLARE
  payload text;
  key_material bytea;
  issued_at bigint;
BEGIN
  SELECT signing_key INTO STRICT key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-axiom-operator-test';

  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-axiom-operator-test',
    'aud', 'engineering-director-db',
    'kind', 'tenant',
    'sub', subject_value,
    'tenant', CASE WHEN tenant_value IS NULL THEN NULL ELSE tenant_value::text END,
    'workspace', CASE WHEN workspace_value IS NULL THEN NULL ELSE workspace_value::text END,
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
$set_axiom_operator_test_context$;

-- The verified subject and role are derived from the signed database context.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-owner');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_owner$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS DISTINCT FROM jsonb_build_object(
    'subject', 'axiom-operator-owner',
    'tenantId', '14000000-0000-4000-8000-000000000040',
    'workspaceId', '24000000-0000-4000-8000-000000000040'
  ) THEN
    RAISE EXCEPTION 'Active workspace owner was not accepted';
  END IF;
END;
$assert_owner$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-admin');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_admin$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS DISTINCT FROM jsonb_build_object(
    'subject', 'axiom-operator-admin',
    'tenantId', '14000000-0000-4000-8000-000000000040',
    'workspaceId', '24000000-0000-4000-8000-000000000040'
  ) THEN
    RAISE EXCEPTION 'Active workspace admin was not accepted';
  END IF;
END;
$assert_admin$;
RESET ROLE;

-- Members, viewers, stale membership, wrong workspace/tenant, and invalid
-- signatures/expiry must fail closed.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-member');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_member_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Workspace member was incorrectly accepted as operator';
  END IF;
END;
$assert_member_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-viewer');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_viewer_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Workspace viewer was incorrectly accepted as operator';
  END IF;
END;
$assert_viewer_denied$;
RESET ROLE;

SET ROLE ed_table_owner;
UPDATE app.tenant_memberships
SET status = 'revoked'
WHERE tenant_id = '14000000-0000-4000-8000-000000000040'
  AND user_subject = 'axiom-operator-admin';
RESET ROLE;
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-admin');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_revoked_membership_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Revoked workspace membership was incorrectly accepted';
  END IF;
END;
$assert_revoked_membership_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context(
  'axiom-operator-owner',
  '14000000-0000-4000-8000-000000000099'
);
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_wrong_tenant_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Wrong tenant context was incorrectly accepted';
  END IF;
END;
$assert_wrong_tenant_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context(
  'axiom-operator-owner',
  '14000000-0000-4000-8000-000000000040',
  '24000000-0000-4000-8000-000000000099'
);
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_wrong_workspace_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Wrong workspace context was incorrectly accepted';
  END IF;
END;
$assert_wrong_workspace_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context(
  'axiom-operator-owner',
  '14000000-0000-4000-8000-000000000040',
  '24000000-0000-4000-8000-000000000040',
  -1
);
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_expired_context_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Expired signed context was incorrectly accepted';
  END IF;
END;
$assert_expired_context_denied$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context(
  'axiom-operator-owner',
  '14000000-0000-4000-8000-000000000040',
  '24000000-0000-4000-8000-000000000040',
  180,
  true
);
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_forged_context_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Forged signed context was incorrectly accepted';
  END IF;
END;
$assert_forged_context_denied$;
RESET ROLE;

SET ROLE ed_table_owner;
UPDATE app.workspaces
SET status = 'archived'
WHERE tenant_id = '14000000-0000-4000-8000-000000000040'
  AND id = '24000000-0000-4000-8000-000000000040';
RESET ROLE;
SET ROLE ed_context_verifier;
SELECT pg_temp.set_axiom_operator_test_context('axiom-operator-owner');
RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_archived_workspace_denied$
BEGIN
  IF app_private.require_axiom_workspace_operator() IS NOT NULL THEN
    RAISE EXCEPTION 'Archived workspace was incorrectly accepted as operator';
  END IF;
END;
$assert_archived_workspace_denied$;
RESET ROLE;

ROLLBACK;
