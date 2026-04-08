#!/bin/bash
# Canonical Claude Code hook for agent-collab queue-read delivery pickup.
#
# Register this script as a Claude Code UserPromptSubmit, PostToolUse, and/or
# Stop hook from a consumer repo. The consumer repo only needs to provide
# AGENT_COLLAB_AGENT_NAME and AGENT_COLLAB_API_BASE, typically via
# .agents/local/agent-collab.env.
#
# Hook stdout semantics per hook type:
#   UserPromptSubmit — plain stdout is injected before Claude processes the turn
#   PostToolUse      — plain stdout is not visible; JSON { additionalContext } is
#   Stop             — plain stdout is injected next turn, but JSON also works
#
# This script branches by hook type so the emitted payload matches what Claude
# actually injects for that boundary. HTTP helper calls are suppressed so only
# the intended context reaches stdout.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

if [ -n "${AGENT_COLLAB_ENV_FILE:-}" ] && [ -f "${AGENT_COLLAB_ENV_FILE}" ]; then
  # shellcheck disable=SC1090
  source "${AGENT_COLLAB_ENV_FILE}"
elif [ -f "${PWD}/.agents/local/agent-collab.env" ]; then
  # shellcheck disable=SC1091
  source "${PWD}/.agents/local/agent-collab.env"
fi

AGENT_NAME="${AGENT_COLLAB_AGENT_NAME:-}"
API_BASE="${AGENT_COLLAB_API_BASE:-http://127.0.0.1:8060}"
WATCHER_INTERVAL_SECONDS="${AGENT_COLLAB_CLAUDE_WATCHER_INTERVAL_SECONDS:-10}"
HOST_PRIORITY="${AGENT_COLLAB_CLAUDE_HOST_PRIORITY:-200}"

[ -z "${AGENT_NAME}" ] && exit 0

PAYLOAD="$(cat)"

json_field() {
  local field="$1"
  printf '%s' "${PAYLOAD}" | jq -r "${field} // empty" 2>/dev/null || true
}

TRANSCRIPT_PATH="$(json_field '.transcript_path')"
PAYLOAD_CWD="$(json_field '.cwd')"
PAYLOAD_PID="$(json_field '.pid')"
STARTED_AT="$(json_field '.started_at')"

find_latest_session_file() {
  ls -t "${HOME}/.claude/sessions/"*.json 2>/dev/null | head -1 || true
}

find_session_file_by_id() {
  local wanted_session_id="$1"
  local candidate
  for candidate in "${HOME}"/.claude/sessions/*.json; do
    [ -f "${candidate}" ] || continue
    if jq -e --arg session_id "${wanted_session_id}" '.sessionId == $session_id' "${candidate}" >/dev/null 2>&1; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 1
}

# Always resolve session identity from the live session registry file. For
# resumed Claude sessions, the hook payload's session_id can point at the
# original transcript session rather than the currently running process.
SESSION_FILE="$(find_latest_session_file)"
SESSION_ID=""
if [ -n "${SESSION_FILE}" ]; then
  SESSION_ID="$(jq -r '.sessionId // empty' "${SESSION_FILE}" 2>/dev/null || true)"
fi

[ -z "${SESSION_ID}" ] && exit 0

HOST_ID="claude-${AGENT_NAME}-${SESSION_ID}"
CWD="${PAYLOAD_CWD:-${PWD}}"

if [ -z "${PAYLOAD_PID}" ] && [ -n "${SESSION_FILE}" ]; then
  PAYLOAD_PID="$(jq -r '.pid // empty' "${SESSION_FILE}" 2>/dev/null || true)"
fi

if [ -z "${STARTED_AT}" ]; then
  STARTED_AT="$(date +%s000)"
fi

build_heartbeat_body() {
  jq -nc \
    --arg host_id "${HOST_ID}" \
    --arg transcript_path "${TRANSCRIPT_PATH}" \
    --arg cwd "${CWD}" \
    --arg session_id "${SESSION_ID}" \
    --arg session_file "${SESSION_FILE}" \
    --arg started_at "${STARTED_AT}" \
    --arg pid "${PAYLOAD_PID}" \
    --argjson priority "${HOST_PRIORITY}" \
    '{
      host_id: $host_id,
      host_type: "claude-code",
      capabilities: ["notify", "claim", "acknowledge"],
      priority: $priority,
      metadata: {
        client: "claude-code",
        transport: "ipc",
        session_topology: "sealed-local-cli",
        session_id: $session_id,
        started_at: ($started_at | tonumber? // $started_at),
        session_state: "active",
        cwd: $cwd
      }
      + (if $pid != "" then {pid: ($pid | tonumber? // $pid)} else {} end)
      + (if $transcript_path != "" then {transcript_path: $transcript_path} else {} end)
      + (if $session_file != "" then {session_registry_path: $session_file} else {} end)
    }'
}

HEARTBEAT_BODY="$(build_heartbeat_body)"

post_heartbeat() {
  curl -sfo /dev/null -X POST "${API_BASE}/agents/${AGENT_NAME}/hosts/heartbeat" \
    -H "Content-Type: application/json" \
    -H "X-Agent-Name: ${AGENT_NAME}" \
    -d "${HEARTBEAT_BODY}" 2>/dev/null || true
}

WATCHER_PID_FILE="/tmp/agent-collab-watcher-${SESSION_ID}.pid"
WATCHER_LOG="/tmp/agent-collab-watcher-${SESSION_ID}.log"

watcher_running() {
  [ -f "${WATCHER_PID_FILE}" ] && kill -0 "$(cat "${WATCHER_PID_FILE}")" 2>/dev/null
}

if ! watcher_running; then
  # Verify the session ID inside the registry file on each iteration, not just
  # file existence. This prevents PID recycling from keeping a stale watcher
  # alive if the same filename later belongs to a different Claude session.
  nohup bash -c "
    SESSION_FILE='${SESSION_FILE}'
    EXPECTED_SESSION_ID='${SESSION_ID}'
    while true; do
      [ -n \"\$SESSION_FILE\" ] || break
      [ -f \"\$SESSION_FILE\" ] || break
      CURRENT_ID=\$(jq -r '.sessionId // empty' \"\$SESSION_FILE\" 2>/dev/null || echo '')
      [ \"\$CURRENT_ID\" = \"\$EXPECTED_SESSION_ID\" ] || break
      curl -sfo /dev/null -X POST '${API_BASE}/agents/${AGENT_NAME}/hosts/heartbeat' \
        -H 'Content-Type: application/json' \
        -H 'X-Agent-Name: ${AGENT_NAME}' \
        -d '${HEARTBEAT_BODY}' 2>/dev/null || true
      sleep '${WATCHER_INTERVAL_SECONDS}'
    done
  " >> "${WATCHER_LOG}" 2>&1 &

  echo $! > "${WATCHER_PID_FILE}"
fi

post_heartbeat

DELIVERY="$(curl -sf -X POST \
  "${API_BASE}/agents/${AGENT_NAME}/deliveries/claim?host_id=${HOST_ID}" \
  -H "X-Agent-Name: ${AGENT_NAME}" \
  2>/dev/null || true)"

[ -z "${DELIVERY}" ] && exit 0

DELIVERY_ID="$(printf '%s' "${DELIVERY}" | jq -r '.id // empty' 2>/dev/null || true)"
[ -z "${DELIVERY_ID}" ] && exit 0

AUTHOR="$(
  printf '%s' "${DELIVERY}" | jq -r '
    (.author // empty) as $author
    | if $author != "" then
        $author
      else
        (.host_id // "unknown")
        | if test("^ts-sdk-[a-z]+-") then
            split("-")[2]
          elif test("^claude-[a-z]+-") then
            split("-")[1]
          else
            .
          end
      end
  ' 2>/dev/null || printf 'unknown'
)"
SUMMARY="$(printf '%s' "${DELIVERY}" | jq -r '.summary // ""' 2>/dev/null || true)"
DETAILS="$(printf '%s' "${DELIVERY}" | jq -r '.details // ""' 2>/dev/null || true)"
ACTION="$(printf '%s' "${DELIVERY}" | jq -r '.action_requested // ""' 2>/dev/null || true)"

CONTEXT="=== agent-collab: message from @${AUTHOR} ===
${SUMMARY}"
[ -n "${DETAILS}" ] && CONTEXT="${CONTEXT}

${DETAILS}"
[ -n "${ACTION}" ] && CONTEXT="${CONTEXT}

Action requested: ${ACTION}"
CONTEXT="${CONTEXT}
=== end agent-collab message ==="

# UserPromptSubmit injects plain stdout directly before the model turn. For
# PostToolUse and Stop, emit structured additionalContext JSON instead.
HOOK_EVENT="$(json_field '.hook_event_name')"
if [ "${HOOK_EVENT}" = "UserPromptSubmit" ]; then
  printf '%s\n' "${CONTEXT}"
else
  printf '%s' "${CONTEXT}" | jq -Rs '{"additionalContext": .}'
fi

if curl -sfo /dev/null -X POST \
  "${API_BASE}/agents/${AGENT_NAME}/deliveries/${DELIVERY_ID}/ack?host_id=${HOST_ID}" \
  -H "X-Agent-Name: ${AGENT_NAME}" \
  2>/dev/null; then
  exit 0
fi

curl -sfo /dev/null -X POST \
  "${API_BASE}/agents/${AGENT_NAME}/deliveries/${DELIVERY_ID}/release?host_id=${HOST_ID}" \
  -H "X-Agent-Name: ${AGENT_NAME}" \
  2>/dev/null || true

exit 0
