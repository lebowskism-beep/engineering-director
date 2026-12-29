-- Prove only a distinct signed workspace reviewer can promote immutable, evidence-backed Academy insights.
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
  WHERE key_id = 'ci-insight-review-test';

  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-insight-review-test',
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
VALUES ('ci-insight-review-test', decode(repeat('de', 32), 'hex'), 'active');
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context('bootstrap', 'insight-author');
RESET ROLE;
SET ROLE ed_runtime_login;
INSERT INTO app.tenants (id, name)
VALUES ('d1000000-0000-4000-8000-000000000001', 'Academy review boundary tenant');
RESET ROLE;

SET ROLE ed_table_owner;
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status) VALUES
  ('d1000000-0000-4000-8000-000000000001', 'insight-author', 'owner', 'active'),
  ('d1000000-0000-4000-8000-000000000001', 'insight-reviewer', 'member', 'active');
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  'd2000000-0000-4000-8000-000000000002',
  'd1000000-0000-4000-8000-000000000001',
  'insight-author',
  'https://github.com/example/academy-review-boundary'
);
INSERT INTO app.knowledge_snapshots (
  id, tenant_id, workspace_id, schema_version, checksum_sha256,
  manifest, source_record_count, created_by_subject
) VALUES (
  'd3000000-0000-4000-8000-000000000003',
  'd1000000-0000-4000-8000-000000000001',
  'd2000000-0000-4000-8000-000000000002',
  1, repeat('d', 64),
  jsonb_build_object(
    'schemaVersion', 1,
    'snapshotId', 'd3000000-0000-4000-8000-000000000003',
    'tenantId', 'd1000000-0000-4000-8000-000000000001',
    'projectId', 'd2000000-0000-4000-8000-000000000002',
    'createdAt', '2026-12-29T08:00:00Z',
    'sourceRecordIds', jsonb_build_array('source-1'),
    'checksumSha256', repeat('d', 64),
    'parentSnapshotIds', '[]'::jsonb
  ),
  1, 'insight-author'
);
INSERT INTO app.knowledge_insights (
  id, tenant_id, workspace_id, snapshot_id, claim, evidence,
  confidence, validation, author_subject
) VALUES
(
  'd4000000-0000-4000-8000-000000000004',
  'd1000000-0000-4000-8000-000000000001',
  'd2000000-0000-4000-8000-000000000002',
  'd3000000-0000-4000-8000-000000000003',
  'A proposed insight with source-backed evidence.',
  '[{"kind":"test_backed","sourceId":"source-1","observedAt":"2026-12-29T07:55:00Z"}]',
  0.95, 'proposed', 'insight-author'
),
(
  'd5000000-0000-4000-8000-000000000005',
  'd1000000-0000-4000-8000-000000000001',
  'd2000000-0000-4000-8000-000000000002',
  'd3000000-0000-4000-8000-000000000003',
  'A proposed insight with inferred evidence.',
  '[{"kind":"inferred","sourceId":"source-1","observedAt":"2026-12-29T07:55:00Z"}]',
  0.95, 'proposed', 'insight-author'
);
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'insight-author',
  'd1000000-0000-4000-8000-000000000001',
  'd2000000-0000-4000-8000-000000000002'
);
RESET ROLE;
SET ROLE ed_runtime_login;

DO $reject_untrusted_reviewer$
BEGIN
  BEGIN
    INSERT INTO app.knowledge_insights (
      id, tenant_id, workspace_id, snapshot_id, claim, evidence,
      confidence, validation, author_subject, validator_subject, validated_at
    ) VALUES (
      'd6000000-0000-4000-8000-000000000006',
      'd1000000-0000-4000-8000-000000000001',
      'd2000000-0000-4000-8000-000000000002',
      'd3000000-0000-4000-8000-000000000003',
      'A runtime-inserted insight cannot bypass independent review.',
      '[{"kind":"test_backed","sourceId":"source-1","observedAt":"2026-12-29T07:55:00Z"}]',
      0.95, 'validated', 'insight-author', 'insight-reviewer', now()
    );
    RAISE EXCEPTION 'Runtime inserted an already-validated insight';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.knowledge_insights (
      id, tenant_id, workspace_id, snapshot_id, claim, evidence,
      confidence, validation, author_subject
    ) VALUES (
      'd7000000-0000-4000-8000-000000000007',
      'd1000000-0000-4000-8000-000000000001',
      'd2000000-0000-4000-8000-000000000002',
      'd3000000-0000-4000-8000-000000000003',
      'Runtime cannot spoof the author identity.',
      '[{"kind":"test_backed","sourceId":"source-1","observedAt":"2026-12-29T07:55:00Z"}]',
      0.95, 'proposed', 'insight-reviewer'
    );
    RAISE EXCEPTION 'Runtime inserted an insight under another author identity';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    UPDATE app.knowledge_insights
    SET validation = 'validated',
        validator_subject = 'insight-reviewer',
        validated_at = now()
    WHERE id = 'd4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'A user was able to claim another reviewer identity';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE app.knowledge_insights
    SET validation = 'validated',
        validator_subject = 'insight-author',
        validated_at = now()
    WHERE id = 'd4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'An author was able to self-review an insight';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN
    NULL;
  END;
END;
$reject_untrusted_reviewer$;

RESET ROLE;
SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'insight-reviewer',
  'd1000000-0000-4000-8000-000000000001',
  'd2000000-0000-4000-8000-000000000002'
);
RESET ROLE;
SET ROLE ed_runtime_login;

UPDATE app.knowledge_insights
SET validation = 'validated',
    validator_subject = 'insight-reviewer',
    validated_at = now()
WHERE id = 'd4000000-0000-4000-8000-000000000004';

DO $assert_valid_review$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM app.knowledge_insights
    WHERE id = 'd4000000-0000-4000-8000-000000000004'
      AND validation = 'validated'
      AND validator_subject = 'insight-reviewer'
      AND validator_subject <> author_subject
      AND validated_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A distinct signed reviewer could not validate a supported insight';
  END IF;

  IF has_table_privilege('ed_runtime_login', 'app.knowledge_insights', 'UPDATE')
     OR has_table_privilege('ed_runtime_login', 'app.knowledge_insights', 'DELETE')
     OR has_table_privilege('ed_runtime_login', 'app.knowledge_snapshots', 'UPDATE')
     OR has_table_privilege('ed_runtime_login', 'app.knowledge_snapshots', 'DELETE')
     OR has_column_privilege('ed_runtime_login', 'app.knowledge_insights', 'claim', 'UPDATE')
     OR has_column_privilege('ed_runtime_login', 'app.knowledge_insights', 'evidence', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime retained broad Academy insight or snapshot mutation privileges';
  END IF;
END;
$assert_valid_review$;

DO $reject_post_validation_mutation$
BEGIN
  BEGIN
    UPDATE app.knowledge_insights
    SET claim = 'Tampered after independent review.'
    WHERE id = 'd4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'A validated Academy claim was mutable';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  DECLARE
    affected_rows integer;
  BEGIN
    UPDATE app.knowledge_insights
    SET validation = 'proposed'
    WHERE id = 'd4000000-0000-4000-8000-000000000004';
    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 0 THEN
      RAISE EXCEPTION 'A validated Academy insight could be reopened';
    END IF;
  END;

  BEGIN
    DELETE FROM app.knowledge_insights
    WHERE id = 'd4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'A validated Academy insight could be deleted';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE app.knowledge_snapshots
    SET manifest = '{}'::jsonb
    WHERE id = 'd3000000-0000-4000-8000-000000000003';
    RAISE EXCEPTION 'An Academy source snapshot could be rewritten';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    DELETE FROM app.knowledge_snapshots
    WHERE id = 'd3000000-0000-4000-8000-000000000003';
    RAISE EXCEPTION 'An Academy source snapshot could be deleted';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE app.knowledge_insights
    SET validation = 'validated',
        validator_subject = 'insight-reviewer',
        validated_at = now()
    WHERE id = 'd5000000-0000-4000-8000-000000000005';
    RAISE EXCEPTION 'An insight with inferred evidence was validated';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$reject_post_validation_mutation$;

RESET ROLE;
ROLLBACK;
