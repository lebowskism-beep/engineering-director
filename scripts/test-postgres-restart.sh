#!/usr/bin/env bash
set -euo pipefail

server_pid=""
eval_pid=""
eval_log="/tmp/engineering-director-postgres-restart-eval.log"

stop_server() {
  if [[ -n "$server_pid" ]]; then
    kill -TERM -- "-$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
    server_pid=""
  fi
}

cleanup() {
  if [[ -n "$eval_pid" ]] && kill -0 "$eval_pid" 2>/dev/null; then
    kill -TERM "$eval_pid" 2>/dev/null || true
  fi
  stop_server
}
trap cleanup EXIT

start_server() {
  local log_file="$1"
  setsid pnpm exec eve dev --no-ui --host 127.0.0.1 --port 3000 >"$log_file" 2>&1 &
  server_pid=$!

  for attempt in $(seq 1 90); do
    if curl --silent --show-error --fail --header "Authorization: Bearer ${EVE_EVAL_AUTH_TOKEN:?CI eval token is required}" http://127.0.0.1:3000/eve/v1/health >/dev/null; then
      return 0
    fi
    if ! kill -0 -- "-$server_pid" 2>/dev/null; then
      cat "$log_file"
      return 1
    fi
    sleep 1
  done

  cat "$log_file"
  echo "Local Eve development server did not become healthy."
  return 1
}

signal_file=/tmp/engineering-director-postgres-restart-probe.json
export WORKFLOW_PROBE_SIGNAL_FILE="$signal_file"
rm -f "$signal_file"
start_server /tmp/engineering-director-eve-before-restart.log
initial_server_pid="$server_pid"

pnpm exec eve eval offline/postgres-restart \
  --url http://127.0.0.1:3000 \
  --timeout 90000 \
  --verbose >"$eval_log" 2>&1 &
eval_pid=$!

for attempt in $(seq 1 60); do
  if [[ -s "$signal_file" ]]; then
    break
  fi
  if ! kill -0 "$eval_pid" 2>/dev/null; then
    cat "$eval_log"
    exit 1
  fi
  sleep 1
done

if [[ ! -s "$signal_file" ]]; then
  cat "$eval_log"
  echo "The workflow did not reach its persisted started checkpoint within 60 seconds. Eve server log:"
  cat /tmp/engineering-director-eve-before-restart.log
  exit 1
fi

# The started checkpoint is committed and the workflow is entering its 20-second
# durable sleep. Validate the signal, terminate the complete Eve process group,
# then start a different process against the same PostgreSQL database.
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const signal = JSON.parse(readFileSync(process.env.WORKFLOW_PROBE_SIGNAL_FILE, "utf8"));
  if (signal.probeId !== "ci-postgres-restart" || typeof signal.workflowRunId !== "string" || !signal.workflowRunId) {
    throw new Error("Unexpected or incomplete persisted workflow-start signal");
  }
'
stop_server
start_server /tmp/engineering-director-eve-after-restart.log
if [[ "$server_pid" == "$initial_server_pid" ]]; then
  echo "The Eve server process was not replaced."
  exit 1
fi

for attempt in $(seq 1 120); do
  if ! kill -0 "$eval_pid" 2>/dev/null; then
    break
  fi
  sleep 1
done

if kill -0 "$eval_pid" 2>/dev/null; then
  cat "$eval_log"
  echo "The Postgres workflow did not recover and finish within 120 seconds."
  exit 1
fi

set +e
wait "$eval_pid"
eval_status=$?
set -e

if [[ "$eval_status" -ne 0 ]]; then
  # The expected server restart closes the eval client's live stream. The CLI
  # can therefore return nonzero after the remote workflow has completed. Only
  # accept that transport result when the eval reports every assertion passed.
  if grep --fixed-strings --quiet "Results: 1 passed (1 total)" "$eval_log" \
    && grep --fixed-strings --quiet "Gates: 3 passed" "$eval_log"; then
    echo "Eval client stream closed during the deliberate restart; all remote workflow assertions passed."
  else
    cat "$eval_log"
    echo "The Postgres workflow recovery eval failed or did not satisfy every assertion."
    exit 1
  fi
fi

cat "$eval_log"
