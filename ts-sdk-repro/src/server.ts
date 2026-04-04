import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerCoreTools } from "./register-core-tools.js";
import { registerHostDeliveryTools } from "./register-host-delivery-tools.js";
import { registerInboxTools } from "./register-inbox-tools.js";
import { registerPresenceTools } from "./register-presence-tools.js";
import { registerResources } from "./register-resources.js";
import { registerThreadTools } from "./register-thread-tools.js";
import { startHeartbeatLoop, stopHeartbeatLoop } from "./heartbeat.js";

const server = new McpServer(
  {
    name: "agent-collab-ts-sdk",
    version: "0.1.0"
  },
  {
    capabilities: {
      logging: {}
    }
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
  startHeartbeatLoop();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopHeartbeatLoop();
    process.exit(0);
  });
}

main().catch((error) => {
  stopHeartbeatLoop();
  console.error(error);
  process.exit(1);
});
