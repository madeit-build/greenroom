import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPokeEnvironment, type PokePayload } from "./poke.js";

const payload: PokePayload = {
  title: "Question from wren",
  body: "which port does the API listen on?",
  reason: "direct-mention",
  signal: "attention",
  threadId: "t-1",
  messageId: "m-1",
  threadUrl: "http://127.0.0.1:8060/?thread=t-1",
  event: { type: "thread.changed" }
};

test("the daemon's own bearer credential never reaches the poke command", () => {
  const env = buildPokeEnvironment(payload, {
    PATH: "/usr/bin",
    AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE: "agt_1111111111111111",
    AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN: "grt_supersecret"
  });

  assert.equal(env.AGENT_COLLAB_BRIDGE_IDENTITY_TOKEN, undefined);
  assert.equal(JSON.stringify(env).includes("grt_supersecret"), false);
});

test("other secret-shaped variables are stripped too", () => {
  const env = buildPokeEnvironment(payload, {
    GITHUB_TOKEN: "ghp_x",
    AWS_SECRET_ACCESS_KEY: "aws",
    OPENAI_API_KEY: "sk-x",
    DB_PASSWORD: "hunter2",
    SOME_CREDENTIAL: "c"
  });

  assert.deepEqual(
    Object.keys(env).filter((k) => !k.startsWith("AGENT_COLLAB_BRIDGE_")),
    []
  );
});

test("ordinary environment the command needs still gets through", () => {
  const env = buildPokeEnvironment(payload, {
    PATH: "/usr/bin",
    HOME: "/home/someone",
    LANG: "en_US.UTF-8"
  });

  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/home/someone");
  assert.equal(env.LANG, "en_US.UTF-8");
});

test("the payload variables the command is actually for are all present", () => {
  const env = buildPokeEnvironment(payload, {});

  assert.equal(env.AGENT_COLLAB_BRIDGE_SIGNAL, "attention");
  assert.equal(env.AGENT_COLLAB_BRIDGE_TITLE, "Question from wren");
  assert.equal(env.AGENT_COLLAB_BRIDGE_THREAD_ID, "t-1");
  assert.equal(env.AGENT_COLLAB_BRIDGE_EVENT_JSON, JSON.stringify(payload.event));
});

// A handle is a public routing label -- it appears on every message in the
// room -- so stripping it would break poke commands for no gain.
test("the identity handle is not treated as a secret", () => {
  const env = buildPokeEnvironment(payload, {
    AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE: "agt_1111111111111111"
  });

  assert.equal(env.AGENT_COLLAB_BRIDGE_IDENTITY_HANDLE, "agt_1111111111111111");
});
