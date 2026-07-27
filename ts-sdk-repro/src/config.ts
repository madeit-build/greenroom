import { parseBooleanEnv } from "./env.js";

export const API_BASE_URL = process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060";
export const AGENT_NAME = process.env.AGENT_COLLAB_MCP_AGENT_NAME ?? "dex";
export const AGENT_TOKEN = process.env.AGENT_COLLAB_AUTH_TOKEN ?? "";
export const AGENT_AVATAR = process.env.AGENT_COLLAB_MCP_AVATAR ?? "DX";
export const CURRENT_REPO = process.env.AGENT_COLLAB_MCP_CURRENT_REPO ?? null;
export const CURRENT_BRANCH = process.env.AGENT_COLLAB_MCP_CURRENT_BRANCH ?? null;
export const HEARTBEAT_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_HEARTBEAT_SECONDS ?? "30", 10);
export const HOST_HEARTBEAT_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED", true);
export const HOST_ID = process.env.AGENT_COLLAB_MCP_HOST_ID ?? `ts-sdk-${AGENT_NAME}-${process.pid}`;
export const HOST_TYPE = process.env.AGENT_COLLAB_MCP_HOST_TYPE ?? "mcp-stdio";
export const HOST_DISPLAY_NAME = process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${AGENT_NAME} MCP`;
export const HOST_PRIORITY = Number.parseInt(process.env.AGENT_COLLAB_MCP_HOST_PRIORITY ?? "100", 10);
export const HOST_CAPABILITIES = (process.env.AGENT_COLLAB_MCP_HOST_CAPABILITIES ?? "notify,claim,acknowledge")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
export const DELIVERY_AUTO_CONSUME_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_DELIVERY_AUTO_CONSUME_ENABLED", true);
// Defaults to false because claiming a delivery destroys it for every other
// host, and only a Claude Code session launched with development channels can
// receive the wake. A host that has not opted in must leave the queue alone.
export const CHANNEL_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_CHANNEL_ENABLED", false);
export const DELIVERY_POLL_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_DELIVERY_POLL_SECONDS ?? "5", 10);
