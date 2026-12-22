-- Engineering Director application data schema.
-- Neon Managed Better Auth owns its separate neon_auth schema. This migration
-- stores application tenant authorization and durable execution coordination.
-- Apply through a reviewed migration runner using a direct database connection.

BEGIN;

CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE IF NOT EXISTS app.schema_migrations (
  migration_id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app.tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- User subjects are opaque identifiers issued by Neon Managed Better Auth.
-- Deliberately avoid foreign keys into provider-owned neon_auth internals.
CREATE TABLE IF NOT EXISTS app.tenant_memberships (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  user_subject text NOT NULL CHECK (length(user_subject) BETWEEN 1 AND 255),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_subject)
);
CREATE INDEX IF NOT EXISTS tenant_memberships_subject_status_idx
  ON app.tenant_memberships (user_subject, status, tenant_id);

-- A first-time user can create a tenant without already having membership.
-- The request reservation and tenant/membership creation commit atomically.
CREATE TABLE IF NOT EXISTS app.tenant_creation_requests (
  user_subject text NOT NULL CHECK (length(user_subject) BETWEEN 1 AND 255),
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 200),
  payload_hash text NOT NULL CHECK (length(payload_hash) = 64 AND payload_hash !~ '[^0-9a-f]'),
  tenant_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_subject, request_key),
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status = 'pending' AND tenant_id IS NULL)
    OR (status = 'completed' AND tenant_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS tenant_creation_requests_tenant_idx
  ON app.tenant_creation_requests (tenant_id)
  WHERE tenant_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS app.workspaces (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  created_by_subject text NOT NULL,
  repository_url text NOT NULL CHECK (length(repository_url) BETWEEN 1 AND 2048),
  repository_commit text CHECK (repository_commit IS NULL OR repository_commit ~ '^[0-9a-f]{40}$'),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  next_fencing_token bigint NOT NULL DEFAULT 1 CHECK (next_fencing_token >= 1),
  active_operation_id uuid,
  lease_expires_at timestamptz,
  last_checkpoint_ref text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantined', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((active_operation_id IS NULL) = (lease_expires_at IS NULL))
);
CREATE INDEX IF NOT EXISTS workspaces_tenant_updated_idx
  ON app.workspaces (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS app.agent_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  eve_session_id text NOT NULL CHECK (length(eve_session_id) BETWEEN 1 AND 255),
  created_by_subject text NOT NULL,
  tenant_principal_id text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, eve_session_id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS agent_sessions_tenant_subject_idx
  ON app.agent_sessions (tenant_id, created_by_subject, status);

CREATE TABLE IF NOT EXISTS app.approvals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  approval_key text NOT NULL CHECK (length(approval_key) BETWEEN 1 AND 200),
  action_hash text NOT NULL CHECK (action_hash ~ '^[0-9a-f]{64}$'),
  requested_by_subject text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
  decided_by_subject text,
  decided_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, approval_key),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, decided_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (decision = 'pending' AND decided_at IS NULL AND decided_by_subject IS NULL)
    OR (decision <> 'pending' AND decided_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS approvals_pending_expiry_idx
  ON app.approvals (tenant_id, expires_at) WHERE decision = 'pending';

CREATE TABLE IF NOT EXISTS app.operations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  session_id uuid,
  initiated_by_subject text NOT NULL,
  operation_key text NOT NULL CHECK (length(operation_key) BETWEEN 1 AND 200),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled', 'needs_reconciliation')),
  approval_id uuid,
  fencing_token bigint CHECK (fencing_token IS NULL OR fencing_token >= 1),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  result_ref jsonb,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, operation_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, initiated_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, session_id)
    REFERENCES app.agent_sessions (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, approval_id)
    REFERENCES app.approvals (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (result_ref IS NULL OR octet_length(result_ref::text) <= 16384),
  CHECK (
    (status IN ('pending', 'running', 'needs_reconciliation') AND completed_at IS NULL)
    OR (status IN ('succeeded', 'failed', 'cancelled') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS operations_tenant_status_created_idx
  ON app.operations (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS operations_workspace_status_idx
  ON app.operations (tenant_id, workspace_id, status);

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_active_operation_fk
  FOREIGN KEY (tenant_id, active_operation_id)
  REFERENCES app.operations (tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS app.quota_reservations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  user_subject text NOT NULL,
  operation_id uuid NOT NULL,
  resource_class text NOT NULL CHECK (length(resource_class) BETWEEN 1 AND 80),
  amount numeric(20, 6) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'consumed', 'released')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  finalized_at timestamptz,
  UNIQUE (tenant_id, operation_id, resource_class),
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((status = 'reserved' AND finalized_at IS NULL) OR
         (status <> 'reserved' AND finalized_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS quota_reservations_active_idx
  ON app.quota_reservations (tenant_id, user_subject, resource_class)
  WHERE status = 'reserved';

CREATE TABLE IF NOT EXISTS app.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  actor_subject text,
  session_id uuid,
  workspace_id uuid,
  operation_id uuid,
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 120),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, session_id)
    REFERENCES app.agent_sessions (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, actor_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (octet_length(details::text) <= 16384)
);
CREATE INDEX IF NOT EXISTS audit_events_tenant_time_idx
  ON app.audit_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_operation_idx
  ON app.audit_events (tenant_id, operation_id, occurred_at)
  WHERE operation_id IS NOT NULL;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0001_application_foundation')
ON CONFLICT (migration_id) DO NOTHING;

COMMENT ON SCHEMA app IS
  'Engineering Director application data. Neon Managed Better Auth owns neon_auth separately.';
COMMENT ON TABLE app.tenant_memberships IS
  'Application authorization authority. A verified identity is not authorized until active membership is confirmed.';
COMMENT ON TABLE app.operations IS
  'Durable idempotency ledger. Unique tenant/workspace/operation_key prevents duplicate logical operations.';
COMMENT ON TABLE app.workspaces IS
  'Transactional workspace coordination state. Lease/fencing behavior is not active until implemented by the database adapter.';
COMMENT ON TABLE app.audit_events IS
  'Append-only by application policy; restrict UPDATE/DELETE grants in the runtime role setup before production use.';

COMMIT;
),
  tenant_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_subject, request_key),
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status = 'pending' AND tenant_id IS NULL)
    OR (status = 'completed' AND tenant_id IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS tenant_creation_requests_tenant_idx
  ON app.tenant_creation_requests (tenant_id)
  WHERE tenant_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS app.workspaces (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  created_by_subject text NOT NULL,
  repository_url text NOT NULL CHECK (length(repository_url) BETWEEN 1 AND 2048),
  repository_commit text CHECK (repository_commit IS NULL OR repository_commit ~ '^[0-9a-f]{40}$'),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  next_fencing_token bigint NOT NULL DEFAULT 1 CHECK (next_fencing_token >= 1),
  active_operation_id uuid,
  lease_expires_at timestamptz,
  last_checkpoint_ref text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'quarantined', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((active_operation_id IS NULL) = (lease_expires_at IS NULL))
);
CREATE INDEX IF NOT EXISTS workspaces_tenant_updated_idx
  ON app.workspaces (tenant_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS app.agent_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  eve_session_id text NOT NULL CHECK (length(eve_session_id) BETWEEN 1 AND 255),
  created_by_subject text NOT NULL,
  tenant_principal_id text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, eve_session_id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS agent_sessions_tenant_subject_idx
  ON app.agent_sessions (tenant_id, created_by_subject, status);

CREATE TABLE IF NOT EXISTS app.approvals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  approval_key text NOT NULL CHECK (length(approval_key) BETWEEN 1 AND 200),
  action_hash text NOT NULL CHECK (action_hash ~ '^[0-9a-f]{64}$'),
  requested_by_subject text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
  decided_by_subject text,
  decided_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, approval_key),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, requested_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, decided_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (decision = 'pending' AND decided_at IS NULL AND decided_by_subject IS NULL)
    OR (decision <> 'pending' AND decided_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS approvals_pending_expiry_idx
  ON app.approvals (tenant_id, expires_at) WHERE decision = 'pending';

CREATE TABLE IF NOT EXISTS app.operations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  session_id uuid,
  initiated_by_subject text NOT NULL,
  operation_key text NOT NULL CHECK (length(operation_key) BETWEEN 1 AND 200),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled', 'needs_reconciliation')),
  approval_id uuid,
  fencing_token bigint CHECK (fencing_token IS NULL OR fencing_token >= 1),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  result_ref jsonb,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, operation_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, initiated_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, session_id)
    REFERENCES app.agent_sessions (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, approval_id)
    REFERENCES app.approvals (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (result_ref IS NULL OR octet_length(result_ref::text) <= 16384),
  CHECK (
    (status IN ('pending', 'running', 'needs_reconciliation') AND completed_at IS NULL)
    OR (status IN ('succeeded', 'failed', 'cancelled') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS operations_tenant_status_created_idx
  ON app.operations (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS operations_workspace_status_idx
  ON app.operations (tenant_id, workspace_id, status);

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_active_operation_fk
  FOREIGN KEY (tenant_id, active_operation_id)
  REFERENCES app.operations (tenant_id, id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS app.quota_reservations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  user_subject text NOT NULL,
  operation_id uuid NOT NULL,
  resource_class text NOT NULL CHECK (length(resource_class) BETWEEN 1 AND 80),
  amount numeric(20, 6) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'consumed', 'released')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  finalized_at timestamptz,
  UNIQUE (tenant_id, operation_id, resource_class),
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((status = 'reserved' AND finalized_at IS NULL) OR
         (status <> 'reserved' AND finalized_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS quota_reservations_active_idx
  ON app.quota_reservations (tenant_id, user_subject, resource_class)
  WHERE status = 'reserved';

CREATE TABLE IF NOT EXISTS app.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES app.tenants(id) ON DELETE RESTRICT,
  actor_subject text,
  session_id uuid,
  workspace_id uuid,
  operation_id uuid,
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 120),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, session_id)
    REFERENCES app.agent_sessions (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, actor_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (octet_length(details::text) <= 16384)
);
CREATE INDEX IF NOT EXISTS audit_events_tenant_time_idx
  ON app.audit_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_operation_idx
  ON app.audit_events (tenant_id, operation_id, occurred_at)
  WHERE operation_id IS NOT NULL;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0001_application_foundation')
ON CONFLICT (migration_id) DO NOTHING;

COMMENT ON SCHEMA app IS
  'Engineering Director application data. Neon Managed Better Auth owns neon_auth separately.';
COMMENT ON TABLE app.tenant_memberships IS
  'Application authorization authority. A verified identity is not authorized until active membership is confirmed.';
COMMENT ON TABLE app.operations IS
  'Durable idempotency ledger. Unique tenant/workspace/operation_key prevents duplicate logical operations.';
COMMENT ON TABLE app.workspaces IS
  'Transactional workspace coordination state. Lease/fencing behavior is not active until implemented by the database adapter.';
COMMENT ON TABLE app.audit_events IS
  'Append-only by application policy; restrict UPDATE/DELETE grants in the runtime role setup before production use.';

COMMIT;
