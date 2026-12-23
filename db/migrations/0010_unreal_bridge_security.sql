-- Tenant-scoped Unreal companion identities, local project registrations,
-- capability grants, and durable request replay protection.
BEGIN;

CREATE TABLE app.unreal_bridge_devices (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  user_subject text NOT NULL,
  public_key_pem text NOT NULL
    CHECK (length(public_key_pem) BETWEEN 80 AND 4096)
    CHECK (position('PUBLIC KEY' IN public_key_pem) > 0),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX unreal_bridge_devices_tenant_status_idx
  ON app.unreal_bridge_devices (tenant_id, status, created_at DESC);

CREATE TABLE app.unreal_bridge_projects (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  registered_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (tenant_id, id, device_id),
  FOREIGN KEY (tenant_id, device_id)
    REFERENCES app.unreal_bridge_devices (tenant_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX unreal_bridge_projects_device_status_idx
  ON app.unreal_bridge_projects (tenant_id, device_id, status);

CREATE TABLE app.unreal_bridge_project_grants (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  device_id uuid NOT NULL,
  capability text NOT NULL CHECK (capability IN (
    'project:discover',
    'project:read',
    'project:write',
    'unreal:build',
    'unreal:editor'
  )),
  granted_by_subject text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, device_id)
    REFERENCES app.unreal_bridge_projects (tenant_id, id, device_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, granted_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX unreal_bridge_project_grants_scope_idx
  ON app.unreal_bridge_project_grants (tenant_id, device_id, project_id, capability, status);

CREATE TABLE app.unreal_bridge_request_nonces (
  device_id uuid NOT NULL
    REFERENCES app.unreal_bridge_devices (id) ON DELETE RESTRICT,
  nonce text NOT NULL
    CHECK (length(nonce) BETWEEN 32 AND 128)
    CHECK (nonce ~ '^[A-Za-z0-9_-]+$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, nonce)
);
CREATE INDEX unreal_bridge_request_nonces_expiry_idx
  ON app.unreal_bridge_request_nonces (expires_at);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0010_unreal_bridge_security')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
