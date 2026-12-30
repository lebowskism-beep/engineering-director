-- Verify external-agent grant RLS, scope binding, and one-way revocation.
BEGIN;
SET LOCAL ROLE ed_table_owner;

DO $test$
DECLARE
  tenant_id uuid := '11000000-0000-4000-8000-000000000001';
  workspace_id uuid := '22000000-0000-4000-8000-000000000002';
  grant_id uuid := '81000000-0000-4000-8000-000000000001';
  actor text := 'external-agent-grant-test-user';
BEGIN
  INSERT INTO app.tenants (id, name) VALUES (tenant_id, 'External agent grant test');
  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
  VALUES (tenant_id, actor, 'owner', 'active');
  INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
  VALUES (workspace_id, tenant_id, actor, 'https://github.com/example/external-agent-grant-test');

  INSERT INTO app.external_agent_grants (
    id, tenant_id, workspace_id, oauth_client_id, capabilities,
    granted_by_subject, expires_at
  ) VALUES (
    grant_id, tenant_id, workspace_id, 'verified-oauth-client',
    ARRAY['project.read', 'artifact.read'], actor, now() + interval '1 day'
  );

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'external_agent_grants'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'external-agent grants must use forced RLS';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.external_agent_grants', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.external_agent_grants', 'TRUNCATE')
     OR has_column_privilege('ed_runtime', 'app.external_agent_grants', 'oauth_client_id', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.external_agent_grants', 'capabilities', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', 'app.external_agent_grants', 'revoked_at', 'UPDATE') THEN
    RAISE EXCEPTION 'external-agent grant runtime privileges are too broad or incomplete';
  END IF;

  BEGIN
    UPDATE app.external_agent_grants
    SET oauth_client_id = 'attacker-client'
    WHERE id = grant_id;
    RAISE EXCEPTION 'grant identity mutation unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    INSERT INTO app.external_agent_grants (
      id, tenant_id, workspace_id, oauth_client_id, capabilities,
      granted_by_subject, expires_at
    ) VALUES (
      '82000000-0000-4000-8000-000000000002', tenant_id, workspace_id,
      'verified-oauth-client', ARRAY['project.read', 'project.read'],
      actor, now() + interval '1 day'
    );
    RAISE EXCEPTION 'duplicate capabilities unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE app.external_agent_grants SET revoked_at = now() WHERE id = grant_id;

  BEGIN
    UPDATE app.external_agent_grants SET revoked_at = now() WHERE id = grant_id;
    RAISE EXCEPTION 'second revocation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;

ROLLBACK;
