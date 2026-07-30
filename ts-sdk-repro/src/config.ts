import { CAPABILITY_ACKNOWLEDGE, CAPABILITY_CLAIM } from "./constants.js";
import { parseBooleanEnv } from "./env.js";
import { currentIdentity } from "./identity.js";

export const API_BASE_URL = process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060";
// This seeds the display name resolveIdentity() looks up or mints at startup.
// It is not itself an identity any more, which is why it survives here only
// long enough to be handed to resolveIdentity() once, in server.ts.
export const AGENT_NAME = process.env.AGENT_COLLAB_MCP_AGENT_NAME ?? "dex";
export const AGENT_TOKEN = process.env.AGENT_COLLAB_AUTH_TOKEN ?? "";
export const AGENT_AVATAR = process.env.AGENT_COLLAB_MCP_AVATAR ?? "DX";
export const CURRENT_REPO = process.env.AGENT_COLLAB_MCP_CURRENT_REPO ?? null;
export const CURRENT_BRANCH = process.env.AGENT_COLLAB_MCP_CURRENT_BRANCH ?? null;
export const HEARTBEAT_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_HEARTBEAT_SECONDS ?? "30", 10);
export const HOST_HEARTBEAT_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED", true);
// A handle is only knowable after resolveIdentity() completes, so this can no
// longer be a module-level const computed at import time.
export function hostId(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_ID ?? `ts-sdk-${currentIdentity().handle}-${process.pid}`;
}
export const HOST_TYPE = process.env.AGENT_COLLAB_MCP_HOST_TYPE ?? "mcp-stdio";
// Same problem as hostId(): the resolved display name (which may differ in
// case from the AGENT_NAME seed) is not known until resolveIdentity() runs.
export function hostDisplayName(): string {
  return process.env.AGENT_COLLAB_MCP_HOST_DISPLAY_NAME ?? `${currentIdentity().displayName} MCP`;
}
export const HOST_PRIORITY = Number.parseInt(process.env.AGENT_COLLAB_MCP_HOST_PRIORITY ?? "100", 10);
// Defaults to false because claiming a delivery destroys it for every other
// host, and only a Claude Code session launched with development channels can
// receive the wake. A host that has not opted in must leave the queue alone.
export const CHANNEL_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_CHANNEL_ENABLED", false);
// Routing selects a host on the capabilities it advertises, and a claimed row
// is scoped to the host it was written for. A host whose poll loop will never
// run must therefore not advertise these, or the delivery lands pending against
// it and nothing ever picks it up. An operator-set list is filtered on the same
// rule, since honouring it verbatim recreates exactly that.
const CONSUMING_CAPABILITIES = new Set<string>([CAPABILITY_CLAIM, CAPABILITY_ACKNOWLEDGE]);
export const HOST_CAPABILITIES = (process.env.AGENT_COLLAB_MCP_HOST_CAPABILITIES ?? "notify,claim,acknowledge")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean)
  .filter((capability) => CHANNEL_ENABLED || !CONSUMING_CAPABILITIES.has(capability));
export const DELIVERY_AUTO_CONSUME_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_DELIVERY_AUTO_CONSUME_ENABLED", true);
export const DELIVERY_POLL_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_DELIVERY_POLL_SECONDS ?? "5", 10);
