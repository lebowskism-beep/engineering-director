-- Verify durable termination outbox ownership, lease expiry, and fencing.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000009', 'Termination outbox test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000009', 'termination-outbox-test-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '92000000-0000-4000-8000-000000000009',
  '91000000-0000-4000-8000-000000000009',
  'termination-outbox-test-user',
  'https://github.com/example/termination-outbox-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000009',
  '91000000-0000-4000-8000-000000000009',
  '92000000-0000-4000-8000-000000000009',
  'termination-outbox-test-session',
  'termination-outbox-test-user',
  '91000000-0000-4000-8000-000000000009:termination-outbox-test-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id, exec_session_id, lifecycle_state, completed_at
) VALUES (
  '94000000-0000-4000-8000-000000000009',
  '91000000-0000-4000-8000-000000000009',
  'termination-outbox-test-session',
  '95000000-0000-4000-8000-000000000009',
  'sprite-termination-test',
  'ed-0000000000000000000000000000000000000009',
  'engineering-director:termination-outbox-test',
  'remote-session-9',
  'failed',
  now()
);

INSERT INTO app.sprites_exec_termination_outbox (
  tenant_id, process_id, eve_session_id, provider_process_id,
  sprite_name, exec_session_id
) VALUES (
  '91000000-0000-4000-8000-000000000009',
  '94000000-0000-4000-8000-000000000009',
  'termination-outbox-test-session',
  '95000000-0000-4000-8000-000000000009',
  'ed-0000000000000000000000000000000000000009',
  'remote-session-9'
);

DO $$
DECLARE
  v_outbox uuid;
  v_token uuid;
  v_second_token uuid;
  v_count integer;
BEGIN
  SELECT id INTO v_outbox
  FROM app.sprites_exec_termination_outbox
  WHERE tenant_id = '91000000-0000-4000-8000-000000000009'
    AND process_id = '94000000-0000-4000-8000-000000000009';

  WITH candidate AS (
    SELECT id FROM app.sprites_exec_termination_outbox
    WHERE id = v_outbox AND status = 'pending' AND next_attempt_at <= now()
    LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE app.sprites_exec_termination_outbox o
  SET status = 'leased', lease_owner = 'worker-a',
      lease_token = gen_random_uuid(),
      lease_expires_at = now() + interval '1 second',
      attempts = attempts + 1
  FROM candidate c WHERE o.id = c.id
  RETURNING o.lease_token INTO v_token;

  IF v_token IS NULL THEN RAISE EXCEPTION 'first claim failed'; END IF;

  UPDATE app.sprites_exec_termination_outbox
  SET lease_expires_at = now() - interval '1 second'
  WHERE id = v_outbox;

  UPDATE app.sprites_exec_termination_outbox
  SET status = 'leased', lease_owner = 'worker-b',
      lease_token = gen_random_uuid(),
      lease_expires_at = now() + interval '20 seconds',
      attempts = attempts + 1
  WHERE id = v_outbox AND status = 'leased'
    AND lease_expires_at <= now()
  RETURNING lease_token INTO v_second_token;

  IF v_second_token IS NULL OR v_second_token = v_token THEN
    RAISE EXCEPTION 'expired lease was not safely reclaimed';
  END IF;

  UPDATE app.sprites_exec_termination_outbox
  SET status = 'resolved', lease_owner = NULL, lease_token = NULL,
      lease_expires_at = NULL, resolved_at = now()
  WHERE id = v_outbox AND status = 'leased'
    AND lease_owner = 'worker-a' AND lease_token = v_token;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'stale lease resolved newer claim'; END IF;

  UPDATE app.sprites_exec_termination_outbox
  SET status = 'resolved', lease_owner = NULL, lease_token = NULL,
      lease_expires_at = NULL, resolved_at = now()
  WHERE id = v_outbox AND status = 'leased'
    AND lease_owner = 'worker-b' AND lease_token = v_second_token;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN RAISE EXCEPTION 'current lease could not resolve'; END IF;
END $$;

ROLLBACK;
