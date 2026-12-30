-- Short-lived, tenant-scoped proof-of-possession challenges for local worker pairing.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
GRANT USAGE ON SCHEMA app_private TO ed_table_owner;
SET ROLE ed_table_owner;

CREATE TABLE app.local_worker_pairing_challenges (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  actor_subject text NOT NULL,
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
  challenge text NOT NULL CHECK (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, actor_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes'),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX local_worker_pairing_challenges_expiry_idx
  ON app.local_worker_pairing_challenges (expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE app.local_worker_pairing_challenges OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_pairing_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_pairing_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_worker_pairing_challenges
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_pairing_challenges_select ON app.local_worker_pairing_challenges
  FOR SELECT TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(actor_subject)
  );
CREATE POLICY ed_runtime_pairing_challenges_insert ON app.local_worker_pairing_challenges
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(actor_subject)
  );
CREATE POLICY ed_runtime_pairing_challenges_update ON app.local_worker_pairing_challenges
  FOR UPDATE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(actor_subject)
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(actor_subject)
  );

REVOKE ALL ON app.local_worker_pairing_challenges FROM PUBLIC;
REVOKE ALL ON app.local_worker_pairing_challenges FROM ed_runtime;
GRANT SELECT, INSERT, UPDATE (consumed_at) ON app.local_worker_pairing_challenges TO ed_runtime;

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
REVOKE USAGE ON SCHEMA app_private FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0019_local_worker_pairing_challenges')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
