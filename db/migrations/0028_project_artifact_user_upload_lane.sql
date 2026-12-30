BEGIN;
SET ROLE ed_table_owner;

ALTER TABLE app.project_artifacts
  DROP CONSTRAINT project_artifacts_producing_lane_check;
ALTER TABLE app.project_artifacts
  ADD CONSTRAINT project_artifacts_producing_lane_check
  CHECK (producing_lane IN (
    'apprentice','nova-chat','nova-coding','specialist','local-worker','user-upload'
  ));

INSERT INTO app.schema_migrations(migration_id)
VALUES ('0028_project_artifact_user_upload_lane')
ON CONFLICT (migration_id) DO NOTHING;

RESET ROLE;
COMMIT;
