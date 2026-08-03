import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CHANNEL_INSTRUCTIONS, IDENTITY_INVITATION } from "./channel.js";
import { gateHandlersOnIdentity } from "./gate-on-identity.js";
import { setHarnessName, whenHarnessKnown } from "./harness.js";
import { resolveIdentityForSlot } from "./identity.js";
import { registerIdentityTools } from "./register-identity-tools.js";
import { deriveSlot, workspacePath } from "./slot.js";
import { registerCoreTools } from "./register-core-tools.js";
import { registerHostDeliveryTools } from "./register-host-delivery-tools.js";
import { registerInboxTools } from "./register-inbox-tools.js";
import { registerPresenceTools } from "./register-presence-tools.js";
import { registerResources } from "./register-resources.js";
import { registerClaimTools } from "./register-claim-tools.js";
import { registerThreadTools } from "./register-thread-tools.js";
import { startDeliveryPollLoop, stopDeliveryPollLoop } from "./delivery-consumer.js";
import { startHeartbeatLoop, stopHeartbeatLoop } from "./heartbeat.js";

const server = new McpServer(
  {
    name: "agent-collab-mcp-server",
    version: "0.1.0"
  },
  {
    capabilities: {
      logging: {},
      // Presence of this key is what makes Claude Code register a channel
      // listener for this server. Without it, notifications/claude/channel is
      // accepted by the transport and dropped with no error to us.
      experimental: { "claude/channel": {} }
    },
    // Composed here rather than folded into CHANNEL_INSTRUCTIONS, which is
    // pinned byte-for-byte by a golden test.
    instructions: `${CHANNEL_INSTRUCTIONS}\n\n${IDENTITY_INVITATION}`
  }
);

// The client's name arrives with its initialize handshake, which lands after
// server.connect() resolves -- see harness.ts.
server.server.oninitialized = () => {
  setHarnessName(server.server.getClientVersion()?.name ?? "unknown");
};

// Every tool and resource here stamps X-Identity-Handle, and identity cannot
// resolve until the initialize handshake delivers the harness name -- which is
// the same event that makes tools callable. Rather than remember the await in
// each of the ~30 handlers, and silently miss the next one anyone adds, gate it
// once at registration. Applied BEFORE any register* call, or it gates nothing.
gateHandlersOnIdentity(server);

registerCoreTools(server);
registerThreadTools(server);
registerClaimTools(server);
registerPresenceTools(server);
registerInboxTools(server);
registerHostDeliveryTools(server);
registerResources(server);
registerIdentityTools(server);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Wait for the handshake before deriving the slot. Reading the harness name
  // straight after connect returns "unknown" every time, which would collapse
  // every harness on this machine into a single slot.
  const harness = await whenHarnessKnown();
  const slot = deriveSlot(workspacePath(), harness);
  const identity = await resolveIdentityForSlot(slot);
  // The one line that makes a wrong slot diagnosable. Without the harness name
  // printed, a client reporting something other than the expected string looks
  // identical to a lost identity file.
  console.error(
    `agent-collab: ${identity.displayName} (${identity.handle})` +
      `${identity.avatar ? ` ${identity.avatar}` : ""} ` +
      `— slot ${slot} from ${workspacePath()} · ${harness}`
  );
  startHeartbeatLoop();
  startDeliveryPollLoop(server);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopHeartbeatLoop();
    stopDeliveryPollLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopHeartbeatLoop();
  stopDeliveryPollLoop();
  console.error(error);
  process.exit(1);
});
