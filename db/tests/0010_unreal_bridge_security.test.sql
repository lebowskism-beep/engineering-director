-- Verify device identity, project scoping, capability grants, and nonce uniqueness.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000010', 'Unreal bridge test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000010', 'unreal-bridge-test-user', 'owner');

INSERT INTO app.unreal_bridge_devices (
  id, tenant_id, user_subject, public_key_pem
) VALUES (
  '92000000-0000-4000-8000-000000000010',
  '91000000-0000-4000-8000-000000000010',
  'unreal-bridge-test-user',
  '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
);

INSERT INTO app.unreal_bridge_projects (
  id, tenant_id, device_id, display_name
) VALUES (
  '93000000-0000-4000-8000-000000000010',
  '91000000-0000-4000-8000-000000000010',
  '92000000-0000-4000-8000-000000000010',
  'Local Unreal Test Project'
);

INSERT INTO app.unreal_bridge_project_grants (
  id, tenant_id, project_id, device_id, capability, granted_by_subject
) VALUES (
  '94000000-0000-4000-8000-000000000010',
  '91000000-0000-4000-8000-000000000010',
  '93000000-0000-4000-8000-000000000010',
  '92000000-0000-4000-8000-000000000010',
  'project:discover',
  'unreal-bridge-test-user'
);

INSERT INTO app.unreal_bridge_request_nonces (device_id, nonce, expires_at)
VALUES (
  '92000000-0000-4000-8000-000000000010',
  'abcdefghijklmnopqrstuvwxyz0123456789_-',
  now() + interval '1 minute'
);

DO $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO app.unreal_bridge_request_nonces (device_id, nonce, expires_at)
  VALUES (
    '92000000-0000-4000-8000-000000000010',
    'abcdefghijklmnopqrstuvwxyz0123456789_-',
    now() + interval '1 minute'
  )
  ON CONFLICT (device_id, nonce) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'replayed nonce was inserted twice'; END IF;

  BEGIN
    INSERT INTO app.unreal_bridge_project_grants (
      id, tenant_id, project_id, device_id, capability, granted_by_subject
    ) VALUES (
      '95000000-0000-4000-8000-000000000010',
      '91000000-0000-4000-8000-000000000010',
      '93000000-0000-4000-8000-000000000010',
      '92000000-0000-4000-8000-000000000010',
      'shell:execute',
      'unreal-bridge-test-user'
    );
    RAISE EXCEPTION 'unsupported capability was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.unreal_bridge_projects (
      id, tenant_id, device_id, display_name
    ) VALUES (
      '96000000-0000-4000-8000-000000000010',
      '91000000-0000-4000-8000-000000000010',
      '97000000-0000-4000-8000-000000000010',
      'Cross-tenant project'
    );
    RAISE EXCEPTION 'cross-device project registration was accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END $$;


-- Expired replay records can be removed in bounded, concurrent-safe batches.
INSERT INTO app.unreal_bridge_request_nonces (device_id, nonce, expires_at)
VALUES
  (
    '92000000-0000-4000-8000-000000000010',
    'expired_nonce_abcdefghijklmnopqrstuvwxyz',
    now() - interval '1 second'
  ),
  (
    '92000000-0000-4000-8000-000000000010',
    'valid_nonce_abcdefghijklmnopqrstuvwxyz',
    now() + interval '1 minute'
  );

DO $nonce_cleanup$
DECLARE
  v_deleted uuid;
  v_remaining integer;
BEGIN
  WITH expired AS (
    SELECT device_id, nonce
    FROM app.unreal_bridge_request_nonces
    WHERE expires_at <= now()
    ORDER BY expires_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  DELETE FROM app.unreal_bridge_request_nonces AS nonce_record
  USING expired
  WHERE nonce_record.device_id = expired.device_id
    AND nonce_record.nonce = expired.nonce
  RETURNING nonce_record.device_id INTO v_deleted;

  IF v_deleted IS NULL THEN
    RAISE EXCEPTION 'bounded expired nonce cleanup did not delete an expired row';
  END IF;

  SELECT count(*) INTO v_remaining
  FROM app.unreal_bridge_request_nonces
  WHERE nonce = 'valid_nonce_abcdefghijklmnopqrstuvwxyz';
  IF v_remaining <> 1 THEN
    RAISE EXCEPTION 'nonce cleanup removed an unexpired request record';
  END IF;
END $nonce_cleanup$;

ROLLBACK;
