#!/bin/sh
# Wakes this session when Greenroom has something for it. Every line printed here is an event the agent sees, and so is
# this script ending. So a session that never joins gets a shell that sleeps: no Node, no request, no word.
room="$(dirname -- "$0")/room.mjs"
owner=$PPID

here() { kill -0 "$owner" 2>/dev/null; }
rest() { while here; do sleep 60; done; exit 0; }

command -v node >/dev/null 2>&1 || rest
file=$(node "$room" session-file 2>/dev/null) || rest

while here; do
  if [ -f "$file" ]; then
    # Comes back when the session leaves Greenroom, and is started again if it ever crashes.
    ROOM_OWNER_PID=$owner node "$room" listen 2>/dev/null
  fi
  sleep 5
done
