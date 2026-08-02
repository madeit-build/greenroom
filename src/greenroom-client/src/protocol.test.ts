import { expect, test } from "vitest";
import { WS_AUTH_SUBPROTOCOL } from "./protocol.js";

test("the auth subprotocol matches the backend wire contract", () => {
  // Must equal WS_AUTH_SUBPROTOCOL in src/agent_collab/security.py:20.
  expect(WS_AUTH_SUBPROTOCOL).toBe("greenroom.auth.v1");
});
