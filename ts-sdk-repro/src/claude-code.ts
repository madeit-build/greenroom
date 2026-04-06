import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { AGENT_NAME } from "./config.js";
import { apiFetch, authHeaders } from "./api.js";
import { optionalIntegerEnv, optionalStringEnv, parseIntegerEnv } from "./env.js";
import type {
  ClaudeCodeApprovalState,
  ClaudeCodeHostMetadata,
  ClaudeCodeSessionTopology,
  ClaudeCodeTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

const execFileAsync = promisify(execFile);

type ClaudeStatusPayload = {
  kind?: string;
  workspace?: {
    cwd?: string;
    session?: string;
  };
};

export const CLAUDE_CODE_HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_SECONDS", 30);
export const CLAUDE_CODE_HOST_ID = process.env.AGENT_COLLAB_CLAUDE_CODE_HOST_ID ?? `claude-code-${AGENT_NAME}-${process.pid}`;
export const CLAUDE_CODE_DISPLAY_NAME = process.env.AGENT_COLLAB_CLAUDE_CODE_DISPLAY_NAME ?? `${AGENT_NAME} Claude Code`;
export const CLAUDE_CODE_PRIORITY = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PRIORITY", 120);
export const CLAUDE_CODE_CLIENT = process.env.AGENT_COLLAB_CLAUDE_CODE_CLIENT ?? "claude-code";
export const CLAUDE_CODE_TRANSPORT = (process.env.AGENT_COLLAB_CLAUDE_CODE_TRANSPORT ?? "stdio") as ClaudeCodeTransport;
export const CLAUDE_CODE_SESSION_TOPOLOGY =
  (process.env.AGENT_COLLAB_CLAUDE_CODE_SESSION_TOPOLOGY ?? "sealed-local-cli") as ClaudeCodeSessionTopology;
export const CLAUDE_CODE_STATUS_PROBE_ENABLED = process.env.AGENT_COLLAB_CLAUDE_CODE_STATUS_PROBE_ENABLED !== "false";

function sessionIdFromSessionPath(sessionPath: string | undefined): string | undefined {
  if (!sessionPath || sessionPath === "live-repl") {
    return undefined;
  }

  return path.basename(sessionPath, path.extname(sessionPath));
}

async function probeClaudeCodeStatus(): Promise<Partial<ClaudeCodeHostMetadata>> {
  if (!CLAUDE_CODE_STATUS_PROBE_ENABLED) {
    return {};
  }

  const binary = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_BIN") ?? "claw";
  const resumeRef = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_RESUME_REF") ?? "latest";
  const probeCwd = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_STATUS_CWD") ?? process.cwd();

  try {
    const { stdout } = await execFileAsync(
      binary,
      ["--output-format", "json", "--resume", resumeRef, "/status"],
      {
        cwd: probeCwd,
        env: process.env,
        timeout: 10000,
        maxBuffer: 1024 * 1024
      }
    );

    const payload = JSON.parse(stdout) as ClaudeStatusPayload;
    if (payload.kind !== "status") {
      return {};
    }

    const transcriptPath = payload.workspace?.session;
    return {
      cwd: payload.workspace?.cwd,
      transcript_path: transcriptPath && transcriptPath !== "live-repl" ? transcriptPath : undefined,
      session_id: sessionIdFromSessionPath(transcriptPath)
    };
  } catch (error) {
    console.warn("Claude Code status probe failed:", error);
    return {};
  }
}

export async function buildClaudeCodeMetadata(): Promise<ClaudeCodeHostMetadata> {
  const probed = await probeClaudeCodeStatus();
  return {
    client: CLAUDE_CODE_CLIENT,
    transport: CLAUDE_CODE_TRANSPORT,
    session_topology: CLAUDE_CODE_SESSION_TOPOLOGY,
    session_id: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_ID") ?? probed.session_id,
    endpoint: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_ENDPOINT"),
    cwd: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CWD") ?? probed.cwd ?? process.cwd(),
    pid: optionalIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PID") ?? process.pid,
    transcript_path: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_TRANSCRIPT_PATH") ?? probed.transcript_path,
    approval_state: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_APPROVAL_STATE") as ClaudeCodeApprovalState | undefined
  };
}

function defaultClaudeCodeCapabilities(): HostCapability[] {
  return ["notify", "claim", "acknowledge"];
}

export function parseClaudeCodeCapabilities(): HostCapability[] {
  const rawValue = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CAPABILITIES");
  if (!rawValue) {
    return defaultClaudeCodeCapabilities();
  }
  return rawValue
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as HostCapability[];
}

export async function sendClaudeCodeHeartbeat(): Promise<HostRegistrationRecord> {
  return apiFetch<HostRegistrationRecord>(`/agents/${encodeURIComponent(AGENT_NAME)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: CLAUDE_CODE_HOST_ID,
      host_type: "claude-code",
      display_name: CLAUDE_CODE_DISPLAY_NAME,
      capabilities: parseClaudeCodeCapabilities(),
      metadata: await buildClaudeCodeMetadata(),
      priority: CLAUDE_CODE_PRIORITY
    })
  });
}

export function buildClaudeCodeHeartbeatPayload(record: HostRegistrationRecord): Record<string, unknown> {
  return {
    agent_name: record.agent_name,
    host_id: record.host_id,
    host_type: record.host_type,
    status: record.status,
    metadata: record.metadata,
    session_id: record.metadata["session_id"] ?? null,
    approval_state: record.metadata["approval_state"] ?? null,
    transcript_path: record.metadata["transcript_path"] ?? null,
    cwd: record.metadata["cwd"] ?? null,
    last_seen_at: record.last_seen_at
  };
}
