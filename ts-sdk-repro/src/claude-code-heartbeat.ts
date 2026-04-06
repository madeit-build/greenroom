import {
  buildClaudeCodeHeartbeatPayload,
  CLAUDE_CODE_HEARTBEAT_SECONDS,
  sendClaudeCodeHeartbeat
} from "./claude-code.js";
import { runHeartbeatLoop } from "./heartbeat-runner.js";
const HEARTBEAT_ONCE = process.env.AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_ONCE === "true";

async function main(): Promise<void> {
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
