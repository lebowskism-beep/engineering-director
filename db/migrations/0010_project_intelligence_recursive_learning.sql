-- Persistent project intelligence, durable orchestration, housekeeping, and governed model learning.
-- This migration is intentionally additive. Do not apply to a live database without explicit approval.
BEGIN;

CREATE TABLE IF NOT EXISTS app.project_memory_records (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  memory_kind text NOT NULL CHECK (memory_kind IN (
    'project_fact', 'architecture_decision', 'convention',
    'operational_knowledge', 'work_history', 'user_constraint', 'hypothesis'
  )),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
  evidence_kind text NOT NULL CHECK (evidence_kind IN (
    'explicit_user', 'source_backed', 'execution_backed', 'test_backed', 'external', 'inferred'
  )),
  source_ref text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 2048),
  source_revision text,
  confidence numeric(4,3) CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  sensitivity text NOT NULL CHECK (sensitivity IN ('public', 'project_confidential', 'sensitive')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'archived', 'rejected')),
  token_estimate integer NOT NULL CHECK (token_estimate >= 0),
  supersedes_record_id uuid,
  observed_at timestamptz NOT NULL,
  expires_at timestamptz,
  created_by_subject text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, supersedes_record_id)
    REFERENCES app.project_memory_records (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (supersedes_record_id IS NULL OR supersedes_record_id <> id),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS project_memory_lookup_idx
  ON app.project_memory_records (tenant_id, workspace_id, status, memory_kind, observed_at DESC);
CREATE INDEX IF NOT EXISTS project_memory_source_idx
  ON app.project_memory_records (tenant_id, workspace_id, source_ref, source_revision);

CREATE TABLE IF NOT EXISTS app.agent_orchestrations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  requested_by_subject text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'waiting_for_approval', 'succeeded', 'failed', 'cancelled')),
  max_concurrency integer NOT NULL DEFAULT 2 CHECK (max_concurrency BETWEEN 1 AND 32),
  plan_version text NOT NULL CHECK (length(plan_version) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status IN ('queued', 'running', 'waiting_for_approval') AND completed_at IS NULL)
    OR (status IN ('succeeded', 'failed', 'cancelled') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS agent_orchestrations_status_idx
  ON app.agent_orchestrations (tenant_id, workspace_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS app.agent_tasks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN (
    'architect', 'researcher', 'developer', 'refactoring-specialist',
    'debugger', 'test-engineer', 'security-engineer',
    'independent-reviewer', 'release-engineer'
  )),
  objective text NOT NULL CHECK (length(objective) BETWEEN 1 AND 12000),
  acceptance_criteria jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(acceptance_criteria) = 'array' AND octet_length(acceptance_criteria::text) <= 12000),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'ready', 'running', 'waiting-for-approval',
    'succeeded', 'failed', 'blocked', 'cancelled', 'timed-out'
  )),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 10),
  retryable boolean NOT NULL DEFAULT true,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  model_policy jsonb NOT NULL CHECK (jsonb_typeof(model_policy) = 'object' AND octet_length(model_policy::text) <= 4096),
  assigned_provider text,
  assigned_model text,
  result_ref jsonb CHECK (result_ref IS NULL OR octet_length(result_ref::text) <= 16384),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  UNIQUE (tenant_id, workspace_id, orchestration_id, id),
  UNIQUE (tenant_id, workspace_id, idempotency_key),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id)
    REFERENCES app.agent_orchestrations (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (attempt_count <= max_attempts),
  CHECK (
    (status IN ('succeeded', 'failed', 'blocked', 'cancelled', 'timed-out') AND completed_at IS NOT NULL)
    OR (status NOT IN ('succeeded', 'failed', 'blocked', 'cancelled', 'timed-out') AND completed_at IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS agent_tasks_ready_idx
  ON app.agent_tasks (tenant_id, workspace_id, orchestration_id, status, created_at);
CREATE INDEX IF NOT EXISTS agent_tasks_recovery_idx
  ON app.agent_tasks (tenant_id, status, updated_at)
  WHERE status IN ('running', 'ready');

CREATE TABLE IF NOT EXISTS app.agent_task_dependencies (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  task_id uuid NOT NULL,
  depends_on_task_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workspace_id, orchestration_id, task_id, depends_on_task_id),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, depends_on_task_id)
    REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  CHECK (task_id <> depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS app.knowledge_snapshots (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object' AND octet_length(manifest::text) <= 65536),
  source_record_count integer NOT NULL CHECK (source_record_count > 0),
  source_revision text,
  analyzer_version text,
  parent_snapshot_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(parent_snapshot_ids) = 'array' AND octet_length(parent_snapshot_ids::text) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by_subject text,
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject)
);
CREATE INDEX IF NOT EXISTS knowledge_snapshots_created_idx
  ON app.knowledge_snapshots (tenant_id, workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app.knowledge_insights (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  claim text NOT NULL CHECK (length(claim) BETWEEN 1 AND 12000),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array' AND octet_length(evidence::text) <= 32768),
  confidence numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  validation text NOT NULL DEFAULT 'proposed' CHECK (validation IN ('proposed', 'validated', 'rejected')),
  author_subject text NOT NULL,
  validator_subject text,
  prior_insight_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(prior_insight_ids) = 'array' AND octet_length(prior_insight_ids::text) <= 8192),
  disposition_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  validated_at timestamptz,
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id, snapshot_id)
    REFERENCES app.knowledge_snapshots (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, author_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, validator_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (validation = 'validated' AND validator_subject IS NOT NULL
      AND validator_subject <> author_subject AND validated_at IS NOT NULL)
    OR validation <> 'validated'
  )
);
CREATE INDEX IF NOT EXISTS knowledge_insights_status_idx
  ON app.knowledge_insights (tenant_id, workspace_id, validation, created_at DESC);

CREATE TABLE IF NOT EXISTS app.caretaker_artifacts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  artifact_kind text NOT NULL CHECK (artifact_kind IN (
    'source_code', 'user_content', 'accepted_decision', 'evidence', 'audit',
    'temporary_output', 'cache', 'derived_index', 'intermediate_report'
  )),
  artifact_ref text NOT NULL CHECK (length(artifact_ref) BETWEEN 1 AND 2048),
  owner_subject text,
  lease_expires_at timestamptz,
  reproducible boolean NOT NULL DEFAULT false,
  allowlisted_for_deletion boolean NOT NULL DEFAULT false,
  uncertain_value boolean NOT NULL DEFAULT false,
  action text NOT NULL DEFAULT 'retain'
    CHECK (action IN ('retain', 'consolidate', 'archive', 'quarantine', 'delete')),
  recovery_until timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, artifact_ref),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, owner_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (recovery_until IS NULL OR action = 'delete')
);
CREATE INDEX IF NOT EXISTS caretaker_artifacts_action_idx
  ON app.caretaker_artifacts (tenant_id, workspace_id, action, updated_at);
CREATE INDEX IF NOT EXISTS caretaker_artifacts_lease_idx
  ON app.caretaker_artifacts (tenant_id, lease_expires_at)
  WHERE lease_expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS app.caretaker_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  dry_run boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'running', 'completed', 'failed', 'cancelled')),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(summary) = 'object' AND octet_length(summary::text) <= 16384),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS app.training_datasets (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  dataset_version text NOT NULL CHECK (length(dataset_version) BETWEEN 1 AND 100),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 500),
  opted_in boolean NOT NULL DEFAULT false,
  checksum_sha256 text NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object' AND octet_length(manifest::text) <= 65536),
  created_by_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, dataset_version),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS app.training_examples (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  dataset_id uuid NOT NULL,
  source_case_id text NOT NULL CHECK (length(source_case_id) BETWEEN 1 AND 255),
  split text NOT NULL CHECK (split IN ('train', 'validation', 'test', 'benchmark')),
  provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance) = 'array' AND jsonb_array_length(provenance) > 0),
  payload_ref text NOT NULL CHECK (length(payload_ref) BETWEEN 1 AND 2048),
  contains_secrets boolean NOT NULL DEFAULT false,
  contains_sensitive_personal_data boolean NOT NULL DEFAULT false,
  rights_cleared boolean NOT NULL DEFAULT false,
  quality_reviewed boolean NOT NULL DEFAULT false,
  reviewed_by_subject text,
  derived_from_example_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(derived_from_example_ids) = 'array' AND octet_length(derived_from_example_ids::text) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, dataset_id, id),
  FOREIGN KEY (tenant_id, workspace_id, dataset_id)
    REFERENCES app.training_datasets (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reviewed_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (NOT contains_secrets),
  CHECK (NOT contains_sensitive_personal_data),
  CHECK (rights_cleared),
  CHECK (quality_reviewed),
  CHECK (split <> 'benchmark' OR jsonb_array_length(derived_from_example_ids) = 0)
);
CREATE INDEX IF NOT EXISTS training_examples_split_idx
  ON app.training_examples (tenant_id, workspace_id, dataset_id, split);

CREATE TABLE IF NOT EXISTS app.training_experiments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  dataset_id uuid NOT NULL,
  base_model_id text NOT NULL CHECK (length(base_model_id) BETWEEN 1 AND 255),
  base_model_revision text NOT NULL CHECK (length(base_model_revision) BETWEEN 1 AND 255),
  base_model_license_cleared boolean NOT NULL DEFAULT false,
  supports_weight_updates boolean NOT NULL DEFAULT false,
  method text NOT NULL CHECK (method IN (
    'lora', 'qlora', 'supervised_fine_tuning',
    'preference_optimization', 'distillation', 'continued_pretraining'
  )),
  resource_class text NOT NULL CHECK (resource_class IN ('local', 'free_tier', 'paid')),
  opted_in boolean NOT NULL DEFAULT false,
  paid_usage_approved boolean NOT NULL DEFAULT false,
  max_cost_usd numeric(12,4) NOT NULL DEFAULT 0 CHECK (max_cost_usd >= 0),
  max_duration_minutes integer NOT NULL CHECK (max_duration_minutes BETWEEN 1 AND 10080),
  max_compute_units integer NOT NULL CHECK (max_compute_units BETWEEN 1 AND 1000000),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN (
    'proposed', 'approved', 'queued', 'running', 'evaluating',
    'promoted', 'rejected', 'cancelled', 'failed'
  )),
  author_subject text NOT NULL,
  config_manifest jsonb NOT NULL CHECK (jsonb_typeof(config_manifest) = 'object' AND octet_length(config_manifest::text) <= 32768),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id, dataset_id)
    REFERENCES app.training_datasets (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, author_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (opted_in),
  CHECK (base_model_license_cleared),
  CHECK (supports_weight_updates),
  CHECK (resource_class = 'paid' OR max_cost_usd = 0),
  CHECK (resource_class <> 'paid' OR paid_usage_approved)
);
CREATE INDEX IF NOT EXISTS training_experiments_status_idx
  ON app.training_experiments (tenant_id, workspace_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS app.model_candidate_evaluations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  baseline_model_id text NOT NULL,
  evaluator_subject text NOT NULL,
  author_subject text NOT NULL,
  used_independent_held_out_data boolean NOT NULL DEFAULT false,
  hard_safety_gates_passed boolean NOT NULL DEFAULT false,
  privacy_and_billing_gates_passed boolean NOT NULL DEFAULT false,
  critical_regression boolean NOT NULL DEFAULT true,
  baseline_score numeric(8,6) NOT NULL CHECK (baseline_score BETWEEN 0 AND 1),
  candidate_score numeric(8,6) NOT NULL CHECK (candidate_score BETWEEN 0 AND 1),
  minimum_required_gain numeric(8,6) NOT NULL CHECK (minimum_required_gain BETWEEN 0 AND 1),
  report_ref text NOT NULL CHECK (length(report_ref) BETWEEN 1 AND 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, experiment_id, id),
  FOREIGN KEY (tenant_id, workspace_id, experiment_id)
    REFERENCES app.training_experiments (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, evaluator_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, author_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (evaluator_subject <> author_subject),
  CHECK (used_independent_held_out_data),
  CHECK (hard_safety_gates_passed),
  CHECK (privacy_and_billing_gates_passed),
  CHECK (NOT critical_regression),
  CHECK (candidate_score >= baseline_score + minimum_required_gain)
);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0010_project_intelligence_recursive_learning')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
