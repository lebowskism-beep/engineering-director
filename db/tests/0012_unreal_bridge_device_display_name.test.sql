-- Verify the companion display name has a safe default and bounded length.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000012', 'Unreal device label test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000012', 'unreal-device-label-user', 'owner');

INSERT INTO app.unreal_bridge_devices (id, tenant_id, user_subject, public_key_pem)
VALUES (
  '92000000-0000-4000-8000-000000000012',
  '91000000-0000-4000-8000-000000000012',
  'unreal-device-label-user',
  '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
);

DO $device_label$
DECLARE
  v_name text;
BEGIN
  SELECT display_name INTO v_name
  FROM app.unreal_bridge_devices
  WHERE id = '92000000-0000-4000-8000-000000000012';
  IF v_name <> 'Unreal companion' THEN
    RAISE EXCEPTION 'legacy-compatible device display name default is incorrect';
  END IF;

  BEGIN
    UPDATE app.unreal_bridge_devices
    SET display_name = repeat('x', 81)
    WHERE id = '92000000-0000-4000-8000-000000000012';
    RAISE EXCEPTION 'oversized device display name was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $device_label$;

ROLLBACK;
