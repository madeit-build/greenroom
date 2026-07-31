import {
  buildClaudeCodeHeartbeatPayload,
  CLAUDE_CODE_HEARTBEAT_SECONDS,
  sendClaudeCodeHeartbeat
} from "./claude-code.js";
import { parseBooleanEnv } from "./env.js";
import { runHeartbeatLoop } from "./heartbeat-runner.js";
import { resolveIdentityForSlot } from "./identity.js";
import { deriveSlot, workspacePath } from "./slot.js";
const HEARTBEAT_ONCE = parseBooleanEnv("AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_ONCE", false);

async function main(): Promise<void> {
  await resolveIdentityForSlot(deriveSlot(workspacePath(), "claude-code"));
  await runHeartbeatLoop({
    heartbeatOnce: HEARTBEAT_ONCE,
    heartbeatSeconds: CLAUDE_CODE_HEARTBEAT_SECONDS,
    sendHeartbeat: sendClaudeCodeHeartbeat,
    buildHeartbeatPayload: buildClaudeCodeHeartbeatPayload,
    onError: (error) => {
      console.error("Claude Code heartbeat failed:", error);
    }
  });
}

void main();
