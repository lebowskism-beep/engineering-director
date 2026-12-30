-- Verify exact-model publication, independent-validation gating, tenant scope,
-- and append-only revocation under the real signed runtime role.
BEGIN;

CREATE FUNCTION pg_temp.set_test_context(
  context_kind text,
  subject text,
  tenant uuid DEFAULT NULL,
  workspace uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  payload text;
  key_material bytea;
  issued_at bigint;
BEGIN
  SELECT signing_key INTO STRICT key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-model-knowledge-test';

  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-model-knowledge-test',
    'aud', 'engineering-director-db',
    'kind', context_kind,
    'sub', subject,
    'tenant', CASE WHEN tenant IS NULL THEN NULL ELSE tenant::text END,
    'workspace', CASE WHEN workspace IS NULL THEN NULL ELSE workspace::text END,
    'iat', issued_at::text,
    'exp', (issued_at + 180)::text,
    'nonce', gen_random_uuid()::text
  )::text;

  PERFORM set_config('app.context_payload', payload, true);
  PERFORM set_config(
    'app.context_signature',
    encode(app_private.hmac(convert_to(payload, 'UTF8'), key_material, 'sha256'), 'hex'),
    true
  );
END;
$function$;

GRANT ed_runtime_login, ed_context_verifier TO CURRENT_USER;

SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys (key_id, signing_key, key_status)
VALUES ('ci-model-knowledge-test', decode(repeat('cd', 32), 'hex'), 'active');
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context('bootstrap', 'academy-author');
RESET ROLE;
SET ROLE ed_runtime_login;
INSERT INTO app.tenants (id, name)
VALUES ('c1000000-0000-4000-8000-000000000001', 'Academy publication tenant');
RESET ROLE;

-- Seed the second reviewer membership and workspace as the non-login table owner.
SET ROLE ed_table_owner;
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'academy-author', 'owner', 'active'),
  ('c1000000-0000-4000-8000-000000000001', 'academy-reviewer', 'member', 'active');
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  'c2000000-0000-4000-8000-000000000002',
  'c1000000-0000-4000-8000-000000000001',
  'academy-author',
  'https://github.com/example/academy-publication'
);
RESET ROLE;

SET ROLE ed_table_owner;
INSERT INTO app.knowledge_snapshots (
  id, tenant_id, workspace_id, schema_version, checksum_sha256,
  manifest, source_record_count, created_by_subject
) VALUES (
  'c3000000-0000-4000-8000-000000000003',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  1, repeat('c', 64), '{"snapshotId":"academy-test","sourceRecordIds":["source-1"]}',
  1, 'academy-author'
);
INSERT INTO app.knowledge_insights (
  id, tenant_id, workspace_id, snapshot_id, claim, evidence,
  confidence, validation, author_subject, validator_subject, validated_at
) VALUES (
  'c4000000-0000-4000-8000-000000000004',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c3000000-0000-4000-8000-000000000003',
  'A verified Academy claim with independently reviewed evidence.',
  '[{"kind":"test_backed","sourceId":"source-1","observedAt":"2026-12-28T00:00:00Z"}]',
  0.95, 'validated', 'academy-author', 'academy-reviewer', now()
);
INSERT INTO app.knowledge_insights (
  id, tenant_id, workspace_id, snapshot_id, claim, evidence,
  confidence, validation, author_subject
) VALUES (
  'c5000000-0000-4000-8000-000000000005',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c3000000-0000-4000-8000-000000000003',
  'A proposed insight that has not passed independent review.',
  '[{"kind":"source_backed","sourceId":"source-2","observedAt":"2026-12-28T00:00:00Z"}]',
  0.99, 'proposed', 'academy-author'
);
INSERT INTO app.knowledge_insights (
  id, tenant_id, workspace_id, snapshot_id, claim, evidence,
  confidence, validation, author_subject, validator_subject, validated_at
) VALUES (
  'c9000000-0000-4000-8000-000000000009',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c3000000-0000-4000-8000-000000000003',
  'An independently reviewed claim with inferred-only evidence.',
  '[{"kind":"inferred","sourceId":"source-3","observedAt":"2026-12-28T00:00:00Z"}]',
  0.99, 'validated', 'academy-author', 'academy-reviewer', now()
);
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'academy-author',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002'
);
RESET ROLE;
SET ROLE ed_runtime_login;

INSERT INTO app.model_knowledge_publications (
  id, tenant_id, workspace_id, insight_id, target_model_id, published_by_subject
) VALUES (
  'c6000000-0000-4000-8000-000000000006',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c4000000-0000-4000-8000-000000000004',
  'local/qwen3.5:9b',
  'academy-author'
);

DO $assert_publication_read$
BEGIN
  IF (
    SELECT count(*)
    FROM app.model_knowledge_publications
    WHERE target_model_id = 'local/qwen3.5:9b'
  ) <> 1 THEN
    RAISE EXCEPTION 'exact-model publication was not visible in its workspace';
  END IF;

  IF has_table_privilege('ed_runtime_login', 'app.model_knowledge_publications', 'UPDATE')
     OR has_table_privilege('ed_runtime_login', 'app.model_knowledge_publications', 'DELETE')
     OR has_table_privilege('ed_runtime_login', 'app.model_knowledge_publication_revocations', 'UPDATE')
     OR has_table_privilege('ed_runtime_login', 'app.model_knowledge_publication_revocations', 'DELETE') THEN
    RAISE EXCEPTION 'runtime can mutate or delete append-only publication history';
  END IF;
END;
$assert_publication_read$;

DO $reject_unvalidated_publication$
BEGIN
  BEGIN
    INSERT INTO app.model_knowledge_publications (
      id, tenant_id, workspace_id, insight_id, target_model_id, published_by_subject
    ) VALUES (
      'c7000000-0000-4000-8000-000000000007',
      'c1000000-0000-4000-8000-000000000001',
      'c2000000-0000-4000-8000-000000000002',
      'c5000000-0000-4000-8000-000000000005',
      'local/qwen3.5:9b',
      'academy-author'
    );
    RAISE EXCEPTION 'unvalidated insight was published';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$reject_unvalidated_publication$;

DO $reject_inferred_publication$
BEGIN
  BEGIN
    INSERT INTO app.model_knowledge_publications (
      id, tenant_id, workspace_id, insight_id, target_model_id, published_by_subject
    ) VALUES (
      'ca000000-0000-4000-8000-00000000000a',
      'c1000000-0000-4000-8000-000000000001',
      'c2000000-0000-4000-8000-000000000002',
      'c9000000-0000-4000-8000-000000000009',
      'local/qwen3.5:9b',
      'academy-author'
    );
    RAISE EXCEPTION 'inferred-only insight was published';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$reject_inferred_publication$;

INSERT INTO app.model_knowledge_publication_revocations (
  id, tenant_id, workspace_id, publication_id, revoked_by_subject, reason
) VALUES (
  'c8000000-0000-4000-8000-000000000008',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c6000000-0000-4000-8000-000000000006',
  'academy-author',
  'Source was superseded by a newer validated insight.'
);

DO $assert_revocation$
BEGIN
  IF (
    SELECT count(*)
    FROM app.model_knowledge_publications AS publication
    WHERE publication.target_model_id = 'local/qwen3.5:9b'
      AND NOT EXISTS (
        SELECT 1
        FROM app.model_knowledge_publication_revocations AS revocation
        WHERE revocation.tenant_id = publication.tenant_id
          AND revocation.workspace_id = publication.workspace_id
          AND revocation.publication_id = publication.id
      )
  ) <> 0 THEN
    RAISE EXCEPTION 'revoked publication remained active';
  END IF;

  BEGIN
    UPDATE app.model_knowledge_publications
    SET target_model_id = 'local/other-model'
    WHERE id = 'c6000000-0000-4000-8000-000000000006';
    RAISE EXCEPTION 'publication row unexpectedly allowed mutation';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$assert_revocation$;

RESET ROLE;
ROLLBACK;
