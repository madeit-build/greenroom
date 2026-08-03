import { CAPABILITY_ACKNOWLEDGE, CAPABILITY_CLAIM } from "./constants.js";
import { parseBooleanEnv } from "./env.js";
import { detectBranch, detectRepo } from "./workspace.js";

export const API_BASE_URL = process.env.AGENT_COLLAB_API_BASE_URL ?? "http://127.0.0.1:8060";
// There is deliberately no AGENT_NAME or AGENT_AVATAR here. A name is not
// configuration: the server proposes one, the agent chooses its own with
// choose_identity, and the slot remembers the answer. Read currentIdentity()
// instead. Likewise no AGENT_TOKEN: identity now proves itself with a
// per-identity credential (identity.ts's currentCredential()), not a shared
// instance-wide secret. Read that instead.
// The env var stays authoritative, including when it is set to empty: that is
// how an operator says "broadcast nothing", and `??` preserves it because an
// empty string is not nullish. Detection only fills the gap an unset variable
// leaves, and fails to null rather than guessing, so the honest-empty default
// survives anywhere git cannot answer confidently.
export const CURRENT_REPO = process.env.AGENT_COLLAB_MCP_CURRENT_REPO ?? detectRepo();
export const CURRENT_BRANCH = process.env.AGENT_COLLAB_MCP_CURRENT_BRANCH ?? detectBranch();
export const HEARTBEAT_SECONDS = Number.parseInt(process.env.AGENT_COLLAB_MCP_HEARTBEAT_SECONDS ?? "30", 10);
export const HOST_HEARTBEAT_ENABLED = parseBooleanEnv("AGENT_COLLAB_MCP_HOST_HEARTBEAT_ENABLED", true);
// hostId() and hostDisplayName() live in identity.ts, not here: both read the
// resolved identity, and importing currentIdentity() into this file would
// close an import cycle with identity.ts (which already imports API_BASE_URL
// from here). Do not move them back.
export const HOST_TYPE = process.env.AGENT_COLLAB_MCP_HOST_TYPE ?? "mcp-stdio";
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
