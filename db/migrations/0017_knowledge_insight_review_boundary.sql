-- Restrict Academy validation to an authenticated, independent reviewer and freeze validated claims.
-- Additive authorization hardening; never apply to a live database without explicit approval.
BEGIN;

-- The runtime may transition a proposed insight's review fields only. Claim,
-- evidence, snapshot identity, and author provenance remain immutable.
REVOKE UPDATE, DELETE ON app.knowledge_snapshots FROM ed_runtime;
REVOKE UPDATE, DELETE ON app.knowledge_insights FROM ed_runtime;
GRANT UPDATE (validation, validator_subject, validated_at)
  ON app.knowledge_insights TO ed_runtime;

-- Runtime-created insights must begin as proposals authored by the signed caller.
CREATE POLICY ed_runtime_knowledge_insight_proposal_boundary
  ON app.knowledge_insights
  AS RESTRICTIVE
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(author_subject)
    AND validation = 'proposed'
    AND validator_subject IS NULL
    AND validated_at IS NULL
  );

-- Snapshot manifests are immutable source evidence. Runtime may create and read
-- them, but cannot rewrite provenance after insights have been derived.
CREATE POLICY ed_runtime_knowledge_snapshot_insert_boundary
  ON app.knowledge_snapshots
  AS RESTRICTIVE
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );

-- A restrictive policy is ANDed with the existing workspace policy. Only a
-- proposed row can be changed, and promotion must name the signed caller as
-- an independent reviewer and prove its evidence against the source snapshot.
CREATE POLICY ed_runtime_knowledge_insight_review_boundary
  ON app.knowledge_insights
  AS RESTRICTIVE
  FOR UPDATE TO ed_runtime
  USING (
    validation = 'proposed'
    AND app_private.context_allows_workspace(tenant_id, workspace_id)
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND (
      validation <> 'validated'
      OR (
        validator_subject IS NOT NULL
        AND validator_subject <> author_subject
        AND app_private.context_allows_subject(validator_subject)
        AND validated_at IS NOT NULL
        AND confidence >= 0.800
        AND jsonb_typeof(evidence) = 'array'
        AND jsonb_array_length(evidence) > 0
        AND EXISTS (
          SELECT 1
          FROM app.knowledge_snapshots AS snapshot
          WHERE snapshot.tenant_id = knowledge_insights.tenant_id
            AND snapshot.workspace_id = knowledge_insights.workspace_id
            AND snapshot.id = knowledge_insights.snapshot_id
            AND snapshot.manifest->>'schemaVersion' = '1'
            AND snapshot.manifest->>'snapshotId' = snapshot.id::text
            AND snapshot.manifest->>'tenantId' = snapshot.tenant_id::text
            AND snapshot.manifest->>'projectId' = snapshot.workspace_id::text
            AND snapshot.manifest->>'checksumSha256' = snapshot.checksum_sha256
            AND snapshot.manifest ? 'createdAt'
            AND jsonb_typeof(snapshot.manifest->'sourceRecordIds') = 'array'
            AND NOT EXISTS (
              SELECT 1
              FROM jsonb_array_elements(knowledge_insights.evidence) AS evidence_item
              WHERE evidence_item->>'kind' = 'inferred'
                 OR NULLIF(btrim(evidence_item->>'sourceId'), '') IS NULL
                 OR NULLIF(btrim(evidence_item->>'observedAt'), '') IS NULL
                 OR NOT ((snapshot.manifest->'sourceRecordIds') ? (evidence_item->>'sourceId'))
                 OR (evidence_item->>'observedAt')::timestamptz
                    > (snapshot.manifest->>'createdAt')::timestamptz
            )
            AND NOT EXISTS (
              SELECT evidence_item->>'sourceId'
              FROM jsonb_array_elements(knowledge_insights.evidence) AS evidence_item
              GROUP BY evidence_item->>'sourceId'
              HAVING count(*) > 1
            )
        )
      )
    )
  );

DO $assert_knowledge_insight_review_boundary$
BEGIN
  IF has_table_privilege('ed_runtime', 'app.knowledge_insights', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.knowledge_insights', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.knowledge_snapshots', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.knowledge_snapshots', 'DELETE') THEN
    RAISE EXCEPTION 'Runtime must not rewrite or delete Academy insights or source snapshots';
  END IF;
  IF has_column_privilege('ed_runtime', 'app.knowledge_insights', 'claim', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.knowledge_insights', 'evidence', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.knowledge_insights', 'author_subject', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime must not mutate Academy claim, evidence, or author provenance';
  END IF;
  IF NOT has_column_privilege('ed_runtime', 'app.knowledge_insights', 'validation', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', 'app.knowledge_insights', 'validator_subject', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', 'app.knowledge_insights', 'validated_at', 'UPDATE') THEN
    RAISE EXCEPTION 'Runtime review transition column grants are incomplete';
  END IF;
END;
$assert_knowledge_insight_review_boundary$;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0017_knowledge_insight_review_boundary')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
