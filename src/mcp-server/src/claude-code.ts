import { apiFetch, authHeaders } from "./api.js";
import { currentIdentity } from "./identity.js";
import {
  CAPABILITY_ACKNOWLEDGE,
  CAPABILITY_CLAIM,
  CAPABILITY_NOTIFY,
  CLAUDE_CODE_CLIENT as DEFAULT_CLAUDE_CODE_CLIENT,
  CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI,
  HOST_TYPE_CLAUDE_CODE,
  TRANSPORT_STDIO,
} from "./constants.js";
import { optionalIntegerEnv, optionalStringEnv, parseIntegerEnv } from "./env.js";
import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type {
  ClaudeCodeApprovalState,
  ClaudeCodeHostMetadata,
  ClaudeCodeSessionState,
  ClaudeCodeSessionTopology,
  ClaudeCodeTransport,
  HostCapability,
  HostRegistrationRecord
} from "./types.js";

export const CLAUDE_CODE_HEARTBEAT_SECONDS = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_HEARTBEAT_SECONDS", 30);
// A handle-derived display name is only knowable after resolveIdentity() runs,
// so this cannot be a module-level const computed at import time.
export function claudeCodeDisplayName(): string {
  return process.env.AGENT_COLLAB_CLAUDE_CODE_DISPLAY_NAME ?? `${currentIdentity().displayName} Claude Code`;
}
export const CLAUDE_CODE_PRIORITY = parseIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PRIORITY", 120);
export const CLAUDE_CODE_CLIENT = process.env.AGENT_COLLAB_CLAUDE_CODE_CLIENT ?? DEFAULT_CLAUDE_CODE_CLIENT;
export const CLAUDE_CODE_TRANSPORT = (process.env.AGENT_COLLAB_CLAUDE_CODE_TRANSPORT ?? TRANSPORT_STDIO) as ClaudeCodeTransport;
export const CLAUDE_CODE_SESSION_TOPOLOGY =
  (process.env.AGENT_COLLAB_CLAUDE_CODE_SESSION_TOPOLOGY ?? CLAUDE_CODE_SESSION_TOPOLOGY_SEALED_LOCAL_CLI) as ClaudeCodeSessionTopology;
export const CLAUDE_CODE_METADATA_PATH = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_METADATA_PATH");
export const CLAUDE_CODE_METADATA_DIR = CLAUDE_CODE_METADATA_PATH ? dirname(CLAUDE_CODE_METADATA_PATH) : undefined;
export const CLAUDE_CODE_METADATA_BASENAME = CLAUDE_CODE_METADATA_PATH ? basename(CLAUDE_CODE_METADATA_PATH) : undefined;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

async function loadClaudeCodeMetadataSnapshot(): Promise<Partial<ClaudeCodeHostMetadata>> {
  if (!CLAUDE_CODE_METADATA_PATH) {
    return {};
  }

  let rawValue: string;
  try {
    rawValue = await readFile(CLAUDE_CODE_METADATA_PATH, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }

  const parsed = JSON.parse(rawValue) as Record<string, unknown>;
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new Error(`${CLAUDE_CODE_METADATA_PATH} must contain a JSON object`);
  }

  return {
    client: asString(parsed.client),
    transport: asString(parsed.transport) as ClaudeCodeTransport | undefined,
    session_topology: asString(parsed.session_topology) as ClaudeCodeSessionTopology | undefined,
    session_id: asString(parsed.session_id),
    started_at: asInteger(parsed.started_at),
    endpoint: asString(parsed.endpoint),
    cwd: asString(parsed.cwd),
    pid: asInteger(parsed.pid),
    transcript_path: asString(parsed.transcript_path),
    approval_state: asString(parsed.approval_state) as ClaudeCodeApprovalState | undefined,
    session_state: asString(parsed.session_state) as ClaudeCodeSessionState | undefined
  };
}

export async function buildClaudeCodeMetadata(): Promise<ClaudeCodeHostMetadata> {
  const snapshot = await loadClaudeCodeMetadataSnapshot();

  return {
    client: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CLIENT") ?? snapshot.client ?? CLAUDE_CODE_CLIENT,
    transport: (optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_TRANSPORT") as ClaudeCodeTransport | undefined)
      ?? snapshot.transport
      ?? CLAUDE_CODE_TRANSPORT,
    session_topology: (optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_TOPOLOGY") as ClaudeCodeSessionTopology | undefined)
      ?? snapshot.session_topology
      ?? CLAUDE_CODE_SESSION_TOPOLOGY,
    session_id: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_ID") ?? snapshot.session_id,
    started_at: optionalIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_STARTED_AT") ?? snapshot.started_at,
    endpoint: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_ENDPOINT") ?? snapshot.endpoint,
    cwd: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_CWD") ?? snapshot.cwd ?? process.cwd(),
    pid: optionalIntegerEnv("AGENT_COLLAB_CLAUDE_CODE_PID") ?? snapshot.pid ?? process.pid,
    transcript_path: optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_TRANSCRIPT_PATH") ?? snapshot.transcript_path,
    approval_state: (optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_APPROVAL_STATE") as ClaudeCodeApprovalState | undefined)
      ?? snapshot.approval_state,
    session_state: (optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_SESSION_STATE") as ClaudeCodeSessionState | undefined)
      ?? snapshot.session_state
  };
}

export function buildClaudeCodeHostId(sessionId: string | undefined, pid: number | undefined): string {
  if (sessionId) {
    return `claude-${currentIdentity().handle}-${sessionId}`;
  }
  return `claude-code-${currentIdentity().handle}-${pid ?? process.pid}`;
}

export async function resolveClaudeCodeHostId(): Promise<string> {
  const explicitHostId = optionalStringEnv("AGENT_COLLAB_CLAUDE_CODE_HOST_ID");
  if (explicitHostId) {
    return explicitHostId;
  }

  const metadata = await buildClaudeCodeMetadata();
  return buildClaudeCodeHostId(metadata.session_id, metadata.pid);
}

function defaultClaudeCodeCapabilities(): HostCapability[] {
  return [CAPABILITY_NOTIFY, CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE];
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
  const metadata = await buildClaudeCodeMetadata();
  const hostId = await resolveClaudeCodeHostId();
  return apiFetch<HostRegistrationRecord>(`/identities/${encodeURIComponent(currentIdentity().handle)}/hosts/heartbeat`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      host_id: hostId,
      host_type: HOST_TYPE_CLAUDE_CODE,
      display_name: claudeCodeDisplayName(),
      capabilities: parseClaudeCodeCapabilities(),
      metadata,
      priority: CLAUDE_CODE_PRIORITY
    })
  });
}

export function buildClaudeCodeHeartbeatPayload(record: HostRegistrationRecord): Record<string, unknown> {
  return {
    agent_handle: record.agent_handle,
    host_id: record.host_id,
    host_type: record.host_type,
    status: record.status,
    metadata: record.metadata,
    session_id: record.metadata["session_id"] ?? null,
    approval_state: record.metadata["approval_state"] ?? null,
    session_state: record.metadata["session_state"] ?? null,
    started_at: record.metadata["started_at"] ?? null,
    transcript_path: record.metadata["transcript_path"] ?? null,
    cwd: record.metadata["cwd"] ?? null,
    last_seen_at: record.last_seen_at
  };
}
