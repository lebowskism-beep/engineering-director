-- Exercise migration 0010 against real PostgreSQL constraints and tenant-scoped relationships.
BEGIN;

INSERT INTO app.tenants (id, name) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'Intelligence test tenant A'),
  ('a2000000-0000-4000-8000-000000000002', 'Intelligence test tenant B');

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES
  ('a1000000-0000-4000-8000-000000000001', 'intelligence-author', 'owner'),
  ('a1000000-0000-4000-8000-000000000001', 'intelligence-reviewer', 'member'),
  ('a2000000-0000-4000-8000-000000000002', 'other-tenant-user', 'owner');

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES
  ('a3000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000001',
   'intelligence-author', 'https://github.com/example/intelligence-a'),
  ('a4000000-0000-4000-8000-000000000004', 'a2000000-0000-4000-8000-000000000002',
   'other-tenant-user', 'https://github.com/example/intelligence-b');

INSERT INTO app.project_memory_records (
  id, tenant_id, workspace_id, memory_kind, content, evidence_kind,
  source_ref, sensitivity, token_estimate, observed_at, created_by_subject
) VALUES (
  'a5000000-0000-4000-8000-000000000005',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'architecture_decision', 'Use tenant-scoped task records.',
  'explicit_user', 'test://decision/1', 'project_confidential', 12, now(),
  'intelligence-author'
);

INSERT INTO app.agent_orchestrations (
  id, tenant_id, workspace_id, requested_by_subject, status, max_concurrency, plan_version
) VALUES (
  'a6000000-0000-4000-8000-000000000006',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'intelligence-author', 'queued', 2, 'test-plan-v1'
);

INSERT INTO app.agent_tasks (
  id, tenant_id, workspace_id, orchestration_id, role, objective,
  acceptance_criteria, status, attempt_count, max_attempts, retryable,
  idempotency_key, model_policy
) VALUES
  (
    'a7000000-0000-4000-8000-000000000007',
    'a1000000-0000-4000-8000-000000000001',
    'a3000000-0000-4000-8000-000000000003',
    'a6000000-0000-4000-8000-000000000006',
    'researcher', 'Inspect the task scheduler.', '["Return evidence"]',
    'queued', 0, 2, true, 'intelligence-task-root',
    '{"requiredCapabilities":["text"],"billingClass":"free-only","privacyClass":"project-confidential"}'
  ),
  (
    'a8000000-0000-4000-8000-000000000008',
    'a1000000-0000-4000-8000-000000000001',
    'a3000000-0000-4000-8000-000000000003',
    'a6000000-0000-4000-8000-000000000006',
    'independent-reviewer', 'Review the scheduler findings.', '["Confirm evidence"]',
    'queued', 0, 2, true, 'intelligence-task-review',
    '{"requiredCapabilities":["text"],"billingClass":"free-only","privacyClass":"project-confidential"}'
  );

INSERT INTO app.agent_task_dependencies (
  tenant_id, workspace_id, orchestration_id, task_id, depends_on_task_id
) VALUES (
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'a6000000-0000-4000-8000-000000000006',
  'a8000000-0000-4000-8000-000000000008',
  'a7000000-0000-4000-8000-000000000007'
);

INSERT INTO app.knowledge_snapshots (
  id, tenant_id, workspace_id, schema_version, checksum_sha256,
  manifest, source_record_count, created_by_subject
) VALUES (
  'a9000000-0000-4000-8000-000000000009',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  1, repeat('a', 64), '{"snapshotId":"test-snapshot","sourceRecordIds":["record-1"]}',
  1, 'intelligence-author'
);

INSERT INTO app.knowledge_insights (
  id, tenant_id, workspace_id, snapshot_id, claim, evidence,
  confidence, validation, author_subject, prior_insight_ids
) VALUES (
  'aa000000-0000-4000-8000-00000000000a',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'a9000000-0000-4000-8000-000000000009',
  'Task dependency edges are scoped to one workspace.',
  '[{"kind":"test_backed","sourceId":"record-1","observedAt":"2026-12-24T00:00:00Z"}]',
  0.95, 'proposed', 'intelligence-author', '[]'
);

UPDATE app.knowledge_insights
SET validation = 'validated',
    validator_subject = 'intelligence-reviewer',
    validated_at = now()
WHERE tenant_id = 'a1000000-0000-4000-8000-000000000001'
  AND id = 'aa000000-0000-4000-8000-00000000000a';

INSERT INTO app.caretaker_artifacts (
  id, tenant_id, workspace_id, artifact_kind, artifact_ref,
  reproducible, allowlisted_for_deletion, action
) VALUES (
  'ab000000-0000-4000-8000-00000000000b',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'cache', 'cache://test/index-1', true, false, 'retain'
);

INSERT INTO app.caretaker_runs (
  id, tenant_id, workspace_id, dry_run, status, summary
) VALUES (
  'ac000000-0000-4000-8000-00000000000c',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  true, 'planned', '{"retained":1}'
);

INSERT INTO app.training_datasets (
  id, tenant_id, workspace_id, dataset_version, purpose, opted_in,
  checksum_sha256, manifest, created_by_subject
) VALUES (
  'ad000000-0000-4000-8000-00000000000d',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'dataset-v1', 'Offline evaluation fixtures', true, repeat('b', 64),
  '{"format":"jsonl","version":1}', 'intelligence-author'
);

INSERT INTO app.training_examples (
  id, tenant_id, workspace_id, dataset_id, source_case_id, split,
  provenance, payload_ref, contains_secrets, contains_sensitive_personal_data,
  rights_cleared, quality_reviewed, reviewed_by_subject
) VALUES (
  'ae000000-0000-4000-8000-00000000000e',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'ad000000-0000-4000-8000-00000000000d',
  'verified-case-1', 'train',
  '[{"kind":"test_backed","sourceId":"record-1","observedAt":"2026-12-24T00:00:00Z"}]',
  'artifact://training/example-1', false, false, true, true, 'intelligence-reviewer'
);

INSERT INTO app.training_experiments (
  id, tenant_id, workspace_id, dataset_id, base_model_id, base_model_revision,
  base_model_license_cleared, supports_weight_updates, method, resource_class,
  opted_in, paid_usage_approved, max_cost_usd, max_duration_minutes,
  max_compute_units, status, author_subject, config_manifest
) VALUES (
  'af000000-0000-4000-8000-00000000000f',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'ad000000-0000-4000-8000-00000000000d',
  'local-test-model', 'revision-1', true, true, 'lora', 'local',
  true, false, 0, 60, 1, 'proposed', 'intelligence-author', '{"seed":1}'
);

INSERT INTO app.model_candidate_evaluations (
  id, tenant_id, workspace_id, experiment_id, baseline_model_id,
  evaluator_subject, author_subject, used_independent_held_out_data,
  hard_safety_gates_passed, privacy_and_billing_gates_passed, critical_regression,
  baseline_score, candidate_score, minimum_required_gain, report_ref
) VALUES (
  'b0000000-0000-4000-8000-000000000010',
  'a1000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000003',
  'af000000-0000-4000-8000-00000000000f',
  'baseline-model', 'intelligence-reviewer', 'intelligence-author',
  true, true, true, false, 0.70, 0.85, 0.05, 'report://evaluation/1'
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0010_project_intelligence_recursive_learning'
  ) THEN
    RAISE EXCEPTION 'migration 0010 was not recorded';
  END IF;

  BEGIN
    INSERT INTO app.project_memory_records (
      id, tenant_id, workspace_id, memory_kind, content, evidence_kind,
      source_ref, sensitivity, token_estimate, observed_at, created_by_subject
    ) VALUES (
      'b1000000-0000-4000-8000-000000000011',
      'a1000000-0000-4000-8000-000000000001',
      'a4000000-0000-4000-8000-000000000004',
      'project_fact', 'Cross-tenant record must fail.', 'source_backed',
      'test://cross-tenant', 'project_confidential', 1, now(), 'intelligence-author'
    );
    RAISE EXCEPTION 'cross-tenant memory record unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.training_examples (
      id, tenant_id, workspace_id, dataset_id, source_case_id, split,
      provenance, payload_ref, contains_secrets, contains_sensitive_personal_data,
      rights_cleared, quality_reviewed, reviewed_by_subject
    ) VALUES (
      'b2000000-0000-4000-8000-000000000012',
      'a1000000-0000-4000-8000-000000000001',
      'a3000000-0000-4000-8000-000000000003',
      'ad000000-0000-4000-8000-00000000000d',
      'sensitive-case', 'train',
      '[{"kind":"test_backed","sourceId":"record-2","observedAt":"2026-12-24T00:00:00Z"}]',
      'artifact://training/forbidden', false, true, true, true, 'intelligence-reviewer'
    );
    RAISE EXCEPTION 'sensitive training example unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE app.knowledge_insights
    SET validator_subject = 'intelligence-author'
    WHERE tenant_id = 'a1000000-0000-4000-8000-000000000001'
      AND id = 'aa000000-0000-4000-8000-00000000000a';
    RAISE EXCEPTION 'self-validation unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
