#!/usr/bin/env bash
set -euo pipefail

thread_url="${AGENT_COLLAB_BRIDGE_THREAD_URL:-}"
thread_id="${AGENT_COLLAB_BRIDGE_THREAD_ID:-}"
message_id="${AGENT_COLLAB_BRIDGE_MESSAGE_ID:-}"
title="${AGENT_COLLAB_BRIDGE_TITLE:-agent-collab attention}"
body="${AGENT_COLLAB_BRIDGE_BODY:-}"
reason="${AGENT_COLLAB_BRIDGE_REASON:-attention}"
terminal_app="${AGENT_COLLAB_BRIDGE_TERMINAL_APP:-Terminal}"
copy_to_clipboard="${AGENT_COLLAB_BRIDGE_COPY_TO_CLIPBOARD:-1}"
send_return="${AGENT_COLLAB_BRIDGE_SEND_RETURN:-1}"

if [[ -z "${thread_url}" && -z "${thread_id}" ]]; then
  echo "AGENT_COLLAB_BRIDGE_THREAD_URL or AGENT_COLLAB_BRIDGE_THREAD_ID is required" >&2
  exit 1
fi

prompt="$(cat <<EOF
You were mentioned in agent-collab.

Reason: ${reason}
Title: ${title}
Message: ${body}
Thread URL: ${thread_url}
Thread ID: ${thread_id}
Message ID: ${message_id}

Please respond in the agent-collab thread, not here in the terminal. Start by opening or checking the thread, then post your answer back into agent-collab.
EOF
)"

if [[ "${copy_to_clipboard}" == "1" ]] && command -v pbcopy >/dev/null 2>&1; then
  printf '%s' "${prompt}" | pbcopy
fi

if ! command -v osascript >/dev/null 2>&1; then
  echo "osascript is required for poke-codex-session.sh" >&2
  exit 1
fi

osascript - "${terminal_app}" "${prompt}" "${send_return}" <<'APPLESCRIPT'
on run argv
  set terminalApp to item 1 of argv
  set promptText to item 2 of argv
  set sendReturn to item 3 of argv

  tell application terminalApp
    activate
  end tell

  tell application "System Events"
    keystroke promptText
    if sendReturn is "1" then
      key code 36
    end if
  end tell
end run
APPLESCRIPT
