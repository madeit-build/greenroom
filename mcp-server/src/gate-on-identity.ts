import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { whenIdentityResolved } from "./identity.js";

// A tool call can arrive before there is an identity to stamp on it.
//
// The window is unavoidable: tools become callable the moment the transport
// connects, but the harness name that the slot -- and therefore the identity --
// depends on arrives WITH that same handshake. Nothing can resolve earlier.
//
// Awaiting in each handler would work and would also be wrong: there are around
// thirty of them across six modules, and the failure mode for a missed one is an
// exception on an agent's first tool call rather than anything a type checker
// notices. Gating at registration covers every handler that exists and every
// handler anyone adds later.
//
// Must run before any register* call. Wrapping after the fact gates nothing,
// because the handlers are already installed.

type Registrar = (...args: unknown[]) => unknown;

// The handler is always the last argument for both registerTool and
// registerResource, across every overload of each.
function gateLastArgument(register: Registrar): Registrar {
  return (...args: unknown[]) => {
    const handler = args[args.length - 1] as (...handlerArgs: unknown[]) => unknown;
    const gated = async (...handlerArgs: unknown[]) => {
      await whenIdentityResolved();
      return handler(...handlerArgs);
    };
    return register(...args.slice(0, -1), gated);
  };
}

export function gateHandlersOnIdentity(server: McpServer): void {
  server.registerTool = gateLastArgument(
    server.registerTool.bind(server) as Registrar
  ) as unknown as typeof server.registerTool;

  server.registerResource = gateLastArgument(
    server.registerResource.bind(server) as Registrar
  ) as unknown as typeof server.registerResource;
}
