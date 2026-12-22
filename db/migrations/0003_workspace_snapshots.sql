-- Durable, tenant-scoped workspace snapshot metadata.
-- Object bytes live in the private Neon Object Storage bucket; Postgres owns
-- the authoritative tenant, revision, integrity, and lifecycle references.

BEGIN;

CREATE TABLE IF NOT EXISTS app.workspace_snapshots (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_by_subject text NOT NULL,
  workspace_revision bigint NOT NULL CHECK (workspace_revision >= 0),
  source_commit text
    CHECK (source_commit IS NULL OR source_commit ~ '^[0-9a-f]{40}$'),
  storage_provider text NOT NULL DEFAULT 'neon_object_storage'
    CHECK (storage_provider = 'neon_object_storage'),
  object_key text NOT NULL
    CHECK (
      object_key ~ (
        '^tenants/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/workspaces/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/snapshots/[0-9a-f]{64}[.]tar[.]gz$'
      )
    ),
  archive_sha256 text NOT NULL
    CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL
    CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  byte_count bigint NOT NULL CHECK (byte_count BETWEEN 1 AND 25000000),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 400),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'committed', 'needs_reconciliation', 'delete_pending', 'deleted')),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, operation_id),
  UNIQUE (storage_provider, bucket_name, object_key),
  UNIQUE (tenant_id, workspace_id, workspace_revision, archive_sha256),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status IN ('pending', 'needs_reconciliation')
      AND committed_at IS NULL AND deleted_at IS NULL)
    OR
    (status IN ('committed', 'delete_pending')
      AND committed_at IS NOT NULL AND deleted_at IS NULL)
    OR
    (status = 'deleted'
      AND committed_at IS NOT NULL AND deleted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS workspace_snapshots_workspace_created_idx
  ON app.workspace_snapshots (tenant_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_snapshots_reconciliation_idx
  ON app.workspace_snapshots (status, updated_at)
  WHERE status IN ('pending', 'needs_reconciliation', 'delete_pending');

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS last_checkpoint_id uuid;

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_last_checkpoint_fk
  FOREIGN KEY (tenant_id, id, last_checkpoint_id)
  REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id)
  ON DELETE RESTRICT;

COMMENT ON TABLE app.workspace_snapshots IS
  'Tenant-scoped immutable workspace snapshot metadata. Object bytes live in private Neon Object Storage; Postgres is the lifecycle and authorization source of truth.';
COMMENT ON COLUMN app.workspaces.last_checkpoint_id IS
  'Latest committed workspace snapshot. Only trusted server code may update this reference after verifying the object checksum.';

-- 0002 predates the central migration-ID insertion in the guarded runner.
-- Record it here for databases where that migration was applied manually.
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0002_user_model_preferences')
ON CONFLICT (migration_id) DO NOTHING;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0003_workspace_snapshots')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
),
  bucket_name text NOT NULL
    CHECK (length(bucket_name) BETWEEN 1 AND 255),
  object_key text NOT NULL
    CHECK (
      object_key ~ (
        '^tenants/[0-9a-f-]{36}/workspaces/[0-9a-f-]{36}/snapshots/[0-9a-f]{64}\.tar\.gz$'
      )
    ),
  archive_sha256 text NOT NULL
    CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL
    CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  byte_count bigint NOT NULL CHECK (byte_count BETWEEN 1 AND 25000000),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 400),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'committed', 'needs_reconciliation', 'delete_pending', 'deleted')),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, operation_id),
  UNIQUE (bucket_name, object_key),
  UNIQUE (tenant_id, workspace_id, workspace_revision, archive_sha256),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status IN ('pending', 'needs_reconciliation')
      AND committed_at IS NULL AND deleted_at IS NULL)
    OR
    (status IN ('committed', 'delete_pending')
      AND committed_at IS NOT NULL AND deleted_at IS NULL)
    OR
    (status = 'deleted'
      AND committed_at IS NOT NULL AND deleted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS workspace_snapshots_workspace_created_idx
  ON app.workspace_snapshots (tenant_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_snapshots_reconciliation_idx
  ON app.workspace_snapshots (status, updated_at)
  WHERE status IN ('pending', 'needs_reconciliation', 'delete_pending');

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS last_checkpoint_id uuid;

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_last_checkpoint_fk
  FOREIGN KEY (tenant_id, id, last_checkpoint_id)
  REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id)
  ON DELETE RESTRICT;

COMMENT ON TABLE app.workspace_snapshots IS
  'Tenant-scoped immutable workspace snapshot metadata. Object bytes live in private Neon Object Storage; Postgres is the lifecycle and authorization source of truth.';
COMMENT ON COLUMN app.workspaces.last_checkpoint_id IS
  'Latest committed workspace snapshot. Only trusted server code may update this reference after verifying the object checksum.';

-- 0002 predates the central migration-ID insertion in the guarded runner.
-- Record it here for databases where that migration was applied manually.
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0002_user_model_preferences')
ON CONFLICT (migration_id) DO NOTHING;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0003_workspace_snapshots')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;

      )
    ),
  archive_sha256 text NOT NULL
    CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL
    CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  byte_count bigint NOT NULL CHECK (byte_count BETWEEN 1 AND 25000000),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 400),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'committed', 'needs_reconciliation', 'delete_pending', 'deleted')),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, operation_id),
  UNIQUE (storage_provider, bucket_name, object_key),
  UNIQUE (tenant_id, workspace_id, workspace_revision, archive_sha256),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status IN ('pending', 'needs_reconciliation')
      AND committed_at IS NULL AND deleted_at IS NULL)
    OR
    (status IN ('committed', 'delete_pending')
      AND committed_at IS NOT NULL AND deleted_at IS NULL)
    OR
    (status = 'deleted'
      AND committed_at IS NOT NULL AND deleted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS workspace_snapshots_workspace_created_idx
  ON app.workspace_snapshots (tenant_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_snapshots_reconciliation_idx
  ON app.workspace_snapshots (status, updated_at)
  WHERE status IN ('pending', 'needs_reconciliation', 'delete_pending');

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS last_checkpoint_id uuid;

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_last_checkpoint_fk
  FOREIGN KEY (tenant_id, id, last_checkpoint_id)
  REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id)
  ON DELETE RESTRICT;

COMMENT ON TABLE app.workspace_snapshots IS
  'Tenant-scoped immutable workspace snapshot metadata. Object bytes live in private Neon Object Storage; Postgres is the lifecycle and authorization source of truth.';
COMMENT ON COLUMN app.workspaces.last_checkpoint_id IS
  'Latest committed workspace snapshot. Only trusted server code may update this reference after verifying the object checksum.';

-- 0002 predates the central migration-ID insertion in the guarded runner.
-- Record it here for databases where that migration was applied manually.
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0002_user_model_preferences')
ON CONFLICT (migration_id) DO NOTHING;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0003_workspace_snapshots')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
),
  bucket_name text NOT NULL
    CHECK (length(bucket_name) BETWEEN 1 AND 255),
  object_key text NOT NULL
    CHECK (
      object_key ~ (
        '^tenants/[0-9a-f-]{36}/workspaces/[0-9a-f-]{36}/snapshots/[0-9a-f]{64}\.tar\.gz$'
      )
    ),
  archive_sha256 text NOT NULL
    CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text NOT NULL
    CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  byte_count bigint NOT NULL CHECK (byte_count BETWEEN 1 AND 25000000),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 400),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'committed', 'needs_reconciliation', 'delete_pending', 'deleted')),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, operation_id),
  UNIQUE (bucket_name, object_key),
  UNIQUE (tenant_id, workspace_id, workspace_revision, archive_sha256),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, operation_id)
    REFERENCES app.operations (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status IN ('pending', 'needs_reconciliation')
      AND committed_at IS NULL AND deleted_at IS NULL)
    OR
    (status IN ('committed', 'delete_pending')
      AND committed_at IS NOT NULL AND deleted_at IS NULL)
    OR
    (status = 'deleted'
      AND committed_at IS NOT NULL AND deleted_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS workspace_snapshots_workspace_created_idx
  ON app.workspace_snapshots (tenant_id, workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_snapshots_reconciliation_idx
  ON app.workspace_snapshots (status, updated_at)
  WHERE status IN ('pending', 'needs_reconciliation', 'delete_pending');

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS last_checkpoint_id uuid;

ALTER TABLE app.workspaces
  ADD CONSTRAINT workspaces_last_checkpoint_fk
  FOREIGN KEY (tenant_id, id, last_checkpoint_id)
  REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id)
  ON DELETE RESTRICT;

COMMENT ON TABLE app.workspace_snapshots IS
  'Tenant-scoped immutable workspace snapshot metadata. Object bytes live in private Neon Object Storage; Postgres is the lifecycle and authorization source of truth.';
COMMENT ON COLUMN app.workspaces.last_checkpoint_id IS
  'Latest committed workspace snapshot. Only trusted server code may update this reference after verifying the object checksum.';

-- 0002 predates the central migration-ID insertion in the guarded runner.
-- Record it here for databases where that migration was applied manually.
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0002_user_model_preferences')
ON CONFLICT (migration_id) DO NOTHING;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0003_workspace_snapshots')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
