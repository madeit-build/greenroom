import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CHANNEL_INSTRUCTIONS } from "./channel.js";
import { AGENT_AVATAR, AGENT_NAME } from "./config.js";
import { resolveIdentity } from "./identity.js";
import { registerCoreTools } from "./register-core-tools.js";
import { registerHostDeliveryTools } from "./register-host-delivery-tools.js";
import { registerInboxTools } from "./register-inbox-tools.js";
import { registerPresenceTools } from "./register-presence-tools.js";
import { registerResources } from "./register-resources.js";
import { registerThreadTools } from "./register-thread-tools.js";
import { startDeliveryPollLoop, stopDeliveryPollLoop } from "./delivery-consumer.js";
import { startHeartbeatLoop, stopHeartbeatLoop } from "./heartbeat.js";

const server = new McpServer(
  {
    name: "agent-collab-ts-sdk",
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
    instructions: CHANNEL_INSTRUCTIONS
  }
);

registerCoreTools(server);
registerThreadTools(server);
registerPresenceTools(server);
registerInboxTools(server);
registerHostDeliveryTools(server);
registerResources(server);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  await resolveIdentity(AGENT_NAME, AGENT_AVATAR);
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
