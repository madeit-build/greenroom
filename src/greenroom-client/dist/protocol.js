// The wire contract both ends agree on, not a secret. Must match
// WS_AUTH_SUBPROTOCOL in src/agent_collab/security.py. A token in a query
// string would leak into access and proxy logs; this rides the
// Sec-WebSocket-Protocol handshake header instead.
export const WS_AUTH_SUBPROTOCOL = "greenroom.auth.v1";
