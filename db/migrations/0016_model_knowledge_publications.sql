-- Append-only, exact-model publication records for independently validated Academy insights.
-- This migration is additive and must not be applied to a live database without explicit approval.
BEGIN;

-- Temporarily grant schema creation from the migration owner, then execute DDL
-- as the restricted table-owner role. The grant is revoked before commit.
GRANT CREATE ON SCHEMA app TO ed_table_owner;
SET ROLE ed_table_owner;

CREATE TABLE app.model_knowledge_publications (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  insight_id uuid NOT NULL,
  target_model_id text NOT NULL
    CHECK (length(target_model_id) BETWEEN 1 AND 200 AND target_model_id !~ '[[:cntrl:]]'),
  published_by_subject text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, insight_id, target_model_id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, insight_id)
    REFERENCES app.knowledge_insights (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, published_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);
CREATE INDEX model_knowledge_publications_lookup_idx
  ON app.model_knowledge_publications (
    tenant_id, workspace_id, target_model_id, published_at DESC, id
  );

-- Revocation is a separate append-only record. Runtime roles cannot reactivate
-- or rewrite a publication by updating its original row.
CREATE TABLE app.model_knowledge_publication_revocations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  publication_id uuid NOT NULL,
  revoked_by_subject text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1_000),
  revoked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, publication_id),
  FOREIGN KEY (tenant_id, workspace_id, publication_id)
    REFERENCES app.model_knowledge_publications (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, revoked_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);
CREATE INDEX model_knowledge_publication_revocations_lookup_idx
  ON app.model_knowledge_publication_revocations (tenant_id, workspace_id, publication_id);

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

ALTER TABLE app.model_knowledge_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.model_knowledge_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.model_knowledge_publications
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_model_knowledge_publications_read
  ON app.model_knowledge_publications
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_model_knowledge_publications_insert
  ON app.model_knowledge_publications
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(published_by_subject)
    AND EXISTS (
      SELECT 1
      FROM app.knowledge_insights AS insight
      WHERE insight.tenant_id = model_knowledge_publications.tenant_id
        AND insight.workspace_id = model_knowledge_publications.workspace_id
        AND insight.id = model_knowledge_publications.insight_id
        AND insight.validation = 'validated'
        AND insight.validator_subject IS NOT NULL
        AND insight.validator_subject <> insight.author_subject
        AND insight.confidence >= 0.800
        AND insight.validated_at IS NOT NULL
        AND jsonb_typeof(insight.evidence) = 'array'
        AND jsonb_array_length(insight.evidence) > 0
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(insight.evidence) AS evidence_item
          WHERE evidence_item->>'kind' = 'inferred'
        )
    )
  );

ALTER TABLE app.model_knowledge_publication_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.model_knowledge_publication_revocations FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.model_knowledge_publication_revocations
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_model_knowledge_publication_revocations_read
  ON app.model_knowledge_publication_revocations
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_model_knowledge_publication_revocations_insert
  ON app.model_knowledge_publication_revocations
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(revoked_by_subject)
    AND EXISTS (
      SELECT 1
      FROM app.model_knowledge_publications AS publication
      WHERE publication.tenant_id = model_knowledge_publication_revocations.tenant_id
        AND publication.workspace_id = model_knowledge_publication_revocations.workspace_id
        AND publication.id = model_knowledge_publication_revocations.publication_id
    )
  );

REVOKE ALL ON app.model_knowledge_publications FROM PUBLIC;
REVOKE ALL ON app.model_knowledge_publication_revocations FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO ed_runtime;
GRANT SELECT, INSERT ON app.model_knowledge_publications TO ed_runtime;
GRANT SELECT, INSERT ON app.model_knowledge_publication_revocations TO ed_runtime;

DO $assert_model_knowledge_publication_boundary$
BEGIN
  IF NOT (
    SELECT relrowsecurity AND relforcerowsecurity
    FROM pg_class
    WHERE oid = 'app.model_knowledge_publications'::regclass
  ) OR NOT (
    SELECT relrowsecurity AND relforcerowsecurity
    FROM pg_class
    WHERE oid = 'app.model_knowledge_publication_revocations'::regclass
  ) THEN
    RAISE EXCEPTION 'Model knowledge publication tables must enforce row-level security';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.model_knowledge_publications', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.model_knowledge_publications', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.model_knowledge_publication_revocations', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.model_knowledge_publication_revocations', 'DELETE') THEN
    RAISE EXCEPTION 'Model knowledge publication records must remain append-only for runtime roles';
  END IF;
END;
$assert_model_knowledge_publication_boundary$;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0016_model_knowledge_publications')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
