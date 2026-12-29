-- Paired local worker identities and durable one-time request nonces.
-- This adds registry storage only. No worker endpoint or execution path is enabled.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER')
     OR NOT pg_has_role(current_user, 'ed_function_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner and ed_function_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
SET ROLE ed_table_owner;

CREATE TABLE app.local_workers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  paired_by_subject text NOT NULL,
  label text NOT NULL CHECK (
    length(label) BETWEEN 1 AND 80
    AND label = btrim(label)
    AND label !~ '[[:cntrl:]]'
  ),
  key_id text NOT NULL CHECK (key_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  public_key_pem text NOT NULL CHECK (
    length(public_key_pem) BETWEEN 100 AND 512
    AND public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
    AND public_key_pem LIKE '%-----END PUBLIC KEY-----'
  ),
  capabilities text[] NOT NULL DEFAULT ARRAY['node_builtin_tests']::text[]
    CHECK (
      cardinality(capabilities) = 1
      AND capabilities @> ARRAY['node_builtin_tests']::text[]
    ),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'revoked')),
  paired_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, key_id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, paired_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);

CREATE INDEX local_workers_workspace_status_idx
  ON app.local_workers (tenant_id, workspace_id, status, paired_at DESC);

CREATE TABLE app.local_worker_request_nonces (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  request_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, worker_id, nonce),
  UNIQUE (tenant_id, worker_id, request_id),
  FOREIGN KEY (tenant_id, workspace_id, worker_id)
    REFERENCES app.local_workers (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > consumed_at AND expires_at <= consumed_at + interval '10 minutes')
);

CREATE INDEX local_worker_request_nonces_expiry_idx
  ON app.local_worker_request_nonces (expires_at);

ALTER TABLE app.local_workers OWNER TO ed_table_owner;
ALTER TABLE app.local_workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_workers FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_workers
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_local_workers_read ON app.local_workers
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_workers_insert ON app.local_workers
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_workers_update ON app.local_workers
  FOR UPDATE TO ed_runtime
  USING (app_private.context_allows_workspace(tenant_id, workspace_id))
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));

ALTER TABLE app.local_worker_request_nonces OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_request_nonces FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_worker_request_nonces
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_local_worker_nonces_read ON app.local_worker_request_nonces
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_worker_nonces_insert ON app.local_worker_request_nonces
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_worker_nonces_delete ON app.local_worker_request_nonces
  FOR DELETE TO ed_runtime
  USING (app_private.context_allows_workspace(tenant_id, workspace_id));

REVOKE ALL ON app.local_workers, app.local_worker_request_nonces FROM PUBLIC;
REVOKE ALL ON app.local_workers, app.local_worker_request_nonces FROM ed_runtime;
GRANT SELECT, INSERT ON app.local_workers TO ed_runtime;
GRANT UPDATE (status, last_seen_at, revoked_at) ON app.local_workers TO ed_runtime;
GRANT SELECT, INSERT, DELETE ON app.local_worker_request_nonces TO ed_runtime;

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
GRANT CREATE ON SCHEMA app TO CURRENT_USER;

-- The app runtime needs a narrow identity lookup before it can verify a
-- worker signature and establish the worker owner's signed tenant context.
-- It receives only the public key and scope for the exact opaque worker/key pair.
CREATE POLICY ed_function_owner_local_workers_read ON app.local_workers
  FOR SELECT TO ed_function_owner USING (true);
GRANT SELECT ON app.local_workers TO ed_function_owner;

CREATE OR REPLACE FUNCTION app.lookup_local_worker_for_auth(
  target_worker_id uuid,
  target_key_id text
)
RETURNS TABLE (
  worker_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  paired_by_subject text,
  public_key_pem text,
  status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, app, pg_temp
AS $function$
  SELECT worker.id, worker.tenant_id, worker.workspace_id,
         worker.paired_by_subject, worker.public_key_pem, worker.status
  FROM app.local_workers AS worker
  WHERE worker.id = target_worker_id
    AND worker.key_id = target_key_id
  LIMIT 1
$function$;
ALTER FUNCTION app.lookup_local_worker_for_auth(uuid, text)
  OWNER TO ed_function_owner;
ALTER FUNCTION app.lookup_local_worker_for_auth(uuid, text)
  SET search_path = pg_catalog, app, pg_temp;
REVOKE ALL ON FUNCTION app.lookup_local_worker_for_auth(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_local_worker_for_auth(uuid, text) TO ed_runtime;


SET ROLE ed_function_owner;
REVOKE ALL ON FUNCTION app.lookup_local_worker_for_auth(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_local_worker_for_auth(uuid, text) TO ed_runtime;
RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM CURRENT_USER;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0018_paired_local_worker_registry')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
