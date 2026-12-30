-- Verify tenant/workspace lifecycle changes atomically revoke Axiom grants and fence inbox deliveries.
BEGIN;

DO $assert_lifecycle_trigger_boundary$
DECLARE
  trigger_count integer;
BEGIN
  SELECT count(*) INTO trigger_count
  FROM pg_trigger
  WHERE NOT tgisinternal
    AND tgname IN (
      'workspaces_axiom_mailbox_revoke_after_update',
      'workspaces_axiom_mailbox_revoke_after_delete',
      'tenants_axiom_mailbox_revoke_after_update',
      'tenants_axiom_mailbox_revoke_after_delete'
    );
  IF trigger_count <> 4 THEN
    RAISE EXCEPTION 'Expected all four Axiom lifecycle triggers, found %', trigger_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc AS procedure
    WHERE procedure.proname IN (
      'revoke_workspace_grant_mailbox_state',
      'revoke_axiom_grants_after_workspace_update',
      'revoke_axiom_grants_after_workspace_delete',
      'revoke_axiom_grants_after_tenant_update',
      'revoke_axiom_grants_after_tenant_delete'
    )
      AND (
        NOT procedure.prosecdef
        OR pg_get_userbyid(procedure.proowner) <> 'ed_axiom_mailbox_owner'
        OR NOT (procedure.proconfig @> ARRAY['search_path=pg_catalog, axiom_private, pg_temp'])
      )
  ) THEN
    RAISE EXCEPTION 'Axiom lifecycle SECURITY DEFINER ownership or search_path is unsafe';
  END IF;

  IF NOT has_function_privilege(
       'ed_table_owner',
       'axiom_private.revoke_axiom_grants_after_workspace_update()',
       'EXECUTE'
     )
     OR NOT has_function_privilege(
       'ed_table_owner',
       'axiom_private.revoke_axiom_grants_after_tenant_update()',
       'EXECUTE'
     )
     OR has_function_privilege(
       'ed_axiom_runtime',
       'axiom_private.revoke_axiom_grants_after_workspace_update()',
       'EXECUTE'
     )
     OR has_function_privilege(
       'ed_axiom_runtime',
       'axiom_private.revoke_workspace_grant_mailbox_state(uuid)',
       'EXECUTE'
     )
     OR has_table_privilege('ed_table_owner', 'axiom_private.workspace_grants', 'SELECT')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.workspaces', 'SELECT') THEN
    RAISE EXCEPTION 'Lifecycle trigger execution escaped its narrow table-owner boundary';
  END IF;
END;
$assert_lifecycle_trigger_boundary$;

INSERT INTO app.tenants(id, name, status) VALUES
  ('11000000-0000-4000-8000-000000000081', 'Axiom lifecycle workspace tenant', 'active'),
  ('11000000-0000-4000-8000-000000000082', 'Axiom lifecycle tenant tenant', 'active'),
  ('11000000-0000-4000-8000-000000000083', 'Axiom lifecycle unrelated tenant', 'active');
INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status) VALUES
  ('11000000-0000-4000-8000-000000000081', 'axiom-lifecycle-subject-81', 'owner', 'active'),
  ('11000000-0000-4000-8000-000000000082', 'axiom-lifecycle-subject-82', 'owner', 'active'),
  ('11000000-0000-4000-8000-000000000083', 'axiom-lifecycle-subject-83', 'owner', 'active');
INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url, status) VALUES
  ('22000000-0000-4000-8000-000000000081', '11000000-0000-4000-8000-000000000081', 'axiom-lifecycle-subject-81', 'https://example.invalid/workspace-81.git', 'active'),
  ('22000000-0000-4000-8000-000000000082', '11000000-0000-4000-8000-000000000082', 'axiom-lifecycle-subject-82', 'https://example.invalid/workspace-82.git', 'active'),
  ('22000000-0000-4000-8000-000000000083', '11000000-0000-4000-8000-000000000083', 'axiom-lifecycle-subject-83', 'https://example.invalid/workspace-83.git', 'active');

SET ROLE ed_axiom_mailbox_owner;
INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status) VALUES
  ('33000000-0000-4000-8000-000000000081', 'lifecycle-runtime-workspace', 'active'),
  ('33000000-0000-4000-8000-000000000082', 'lifecycle-runtime-tenant', 'active'),
  ('33000000-0000-4000-8000-000000000083', 'lifecycle-runtime-unrelated', 'active');
INSERT INTO axiom_private.workspace_grants(
  grant_id, runtime_id, tenant_id, workspace_id, capabilities,
  approved_by_subject, expires_at, status
) VALUES
  ('44000000-0000-4000-8000-000000000081', '33000000-0000-4000-8000-000000000081',
   '11000000-0000-4000-8000-000000000081', '22000000-0000-4000-8000-000000000081',
   ARRAY['message.receive'], 'lifecycle-test', clock_timestamp() + interval '1 day', 'active'),
  ('44000000-0000-4000-8000-000000000082', '33000000-0000-4000-8000-000000000082',
   '11000000-0000-4000-8000-000000000082', '22000000-0000-4000-8000-000000000082',
   ARRAY['message.receive'], 'lifecycle-test', clock_timestamp() + interval '1 day', 'active'),
  ('44000000-0000-4000-8000-000000000083', '33000000-0000-4000-8000-000000000083',
   '11000000-0000-4000-8000-000000000083', '22000000-0000-4000-8000-000000000083',
   ARRAY['message.receive'], 'lifecycle-test', clock_timestamp() + interval '1 day', 'active');
INSERT INTO axiom_private.messages(
  message_id, grant_id, tenant_id, workspace_id, direction,
  sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
  schema_version, payload_bytes, payload, payload_sha256, status, expires_at
) VALUES
  ('55000000-0000-4000-8000-000000000081', '44000000-0000-4000-8000-000000000081',
   '11000000-0000-4000-8000-000000000081', '22000000-0000-4000-8000-000000000081',
   'to_axiom', NULL, '33000000-0000-4000-8000-000000000081',
   '66000000-0000-4000-8000-000000000081', '77000000-0000-4000-8000-000000000081',
   1, convert_to('{}', 'UTF8'), '{}'::jsonb, repeat('a', 64), 'claimed',
   clock_timestamp() + interval '1 day'),
  ('55000000-0000-4000-8000-000000000082', '44000000-0000-4000-8000-000000000082',
   '11000000-0000-4000-8000-000000000082', '22000000-0000-4000-8000-000000000082',
   'to_axiom', NULL, '33000000-0000-4000-8000-000000000082',
   '66000000-0000-4000-8000-000000000082', '77000000-0000-4000-8000-000000000082',
   1, convert_to('{}', 'UTF8'), '{}'::jsonb, repeat('b', 64), 'pending',
   clock_timestamp() + interval '1 day'),
  ('55000000-0000-4000-8000-000000000083', '44000000-0000-4000-8000-000000000083',
   '11000000-0000-4000-8000-000000000083', '22000000-0000-4000-8000-000000000083',
   'to_axiom', NULL, '33000000-0000-4000-8000-000000000083',
   '66000000-0000-4000-8000-000000000083', '77000000-0000-4000-8000-000000000083',
   1, convert_to('{}', 'UTF8'), '{}'::jsonb, repeat('c', 64), 'pending',
   clock_timestamp() + interval '1 day');
INSERT INTO axiom_private.deliveries(
  delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id,
  status, lease_token_sha256, fencing_generation, claimed_at, lease_expires_at
) VALUES
  ('88000000-0000-4000-8000-000000000081', '55000000-0000-4000-8000-000000000081',
   'axiom_runtime', '33000000-0000-4000-8000-000000000081', '44000000-0000-4000-8000-000000000081',
   'leased', repeat('d', 64), 1, clock_timestamp(), clock_timestamp() + interval '30 seconds'),
  ('88000000-0000-4000-8000-000000000082', '55000000-0000-4000-8000-000000000082',
   'axiom_runtime', '33000000-0000-4000-8000-000000000082', '44000000-0000-4000-8000-000000000082',
   'pending', NULL, 0, NULL, NULL),
  ('88000000-0000-4000-8000-000000000083', '55000000-0000-4000-8000-000000000083',
   'axiom_runtime', '33000000-0000-4000-8000-000000000083', '44000000-0000-4000-8000-000000000083',
   'pending', NULL, 0, NULL, NULL);
RESET ROLE;

-- The actual application table owner performs the lifecycle changes. The
-- trigger functions cross into the Axiom schema only through their narrow,
-- SECURITY DEFINER revocation surface.
SET ROLE ed_table_owner;
UPDATE app.workspaces
SET status = 'quarantined'
WHERE tenant_id = '11000000-0000-4000-8000-000000000081'
  AND id = '22000000-0000-4000-8000-000000000081';
UPDATE app.tenants
SET status = 'suspended'
WHERE id = '11000000-0000-4000-8000-000000000082';
RESET ROLE;

DO $assert_lifecycle_revocation$
BEGIN
  IF (SELECT status FROM axiom_private.workspace_grants
      WHERE grant_id = '44000000-0000-4000-8000-000000000081') <> 'revoked'
     OR (SELECT status FROM axiom_private.messages
         WHERE message_id = '55000000-0000-4000-8000-000000000081') <> 'cancelled'
     OR (SELECT status FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') <> 'cancelled'
     OR (SELECT lease_token_sha256 FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') IS NOT NULL
     OR (SELECT lease_expires_at FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') IS NOT NULL
     OR (SELECT claimed_at FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') IS NOT NULL
     OR (SELECT fencing_generation FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') <> 2
     OR (SELECT fencing_generation FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000082') <> 1
     OR (SELECT completed_at FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') IS NULL THEN
    RAISE EXCEPTION 'Workspace quarantine did not atomically revoke and fence its Axiom delivery';
  END IF;

  IF (SELECT status FROM axiom_private.workspace_grants
      WHERE grant_id = '44000000-0000-4000-8000-000000000082') <> 'revoked'
     OR (SELECT status FROM axiom_private.messages
         WHERE message_id = '55000000-0000-4000-8000-000000000082') <> 'cancelled'
     OR (SELECT status FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000082') <> 'cancelled' THEN
    RAISE EXCEPTION 'Tenant suspension did not revoke its Axiom delivery';
  END IF;

  IF (SELECT status FROM axiom_private.workspace_grants
      WHERE grant_id = '44000000-0000-4000-8000-000000000083') <> 'active'
     OR (SELECT status FROM axiom_private.messages
         WHERE message_id = '55000000-0000-4000-8000-000000000083') <> 'pending'
     OR (SELECT status FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000083') <> 'pending' THEN
    RAISE EXCEPTION 'Lifecycle revocation crossed into an unrelated tenant/workspace';
  END IF;
END;
$assert_lifecycle_revocation$;

ROLLBACK;
