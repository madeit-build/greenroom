#!/usr/bin/env node

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..", "..");
const mcpServerRoot = path.join(repoRoot, "src", "mcp-server");

const apiPort = Number.parseInt(process.env.AGENT_COLLAB_SMOKE_API_PORT ?? "8067", 10);
const appServerPort = Number.parseInt(process.env.AGENT_COLLAB_SMOKE_CODEX_PORT ?? "9898", 10);
const apiBaseUrl = process.env.AGENT_COLLAB_SMOKE_API_BASE_URL ?? `http://127.0.0.1:${apiPort}`;
const appServerUrl = process.env.AGENT_COLLAB_SMOKE_CODEX_ENDPOINT ?? `ws://127.0.0.1:${appServerPort}`;
const codexBin = process.env.CODEX_BIN ?? "codex";
const timeoutMs = Number.parseInt(process.env.AGENT_COLLAB_SMOKE_TIMEOUT_MS ?? "120000", 10);
const hostId = process.env.AGENT_COLLAB_SMOKE_HOST_ID ?? "codex-rpc-smoke";
const agentName = process.env.AGENT_COLLAB_SMOKE_AGENT_NAME ?? "dex";
const senderName = process.env.AGENT_COLLAB_SMOKE_SENDER_NAME ?? "wren";

// Names are what a human types; routing is the opaque handle the server issues.
// Both are minted once the API is up (see resolveIdentities) and every request
// below sends the handle -- X-Identity-Handle is checked against the roster, so
// a display name in that header is a 404.
let agentHandle = null;
let senderHandle = null;

if (typeof WebSocket === "undefined") {
  throw new Error("Global WebSocket is unavailable in this Node runtime.");
}

class RpcClient {
  constructor(endpoint, clientName) {
    this.endpoint = endpoint;
    this.clientName = clientName;
    this.socket = null;
    this.pending = new Map();
    this.nextId = 1;
    this.notificationListeners = new Set();
  }

  async connect() {
    if (this.socket) {
      return;
    }
    const socket = new WebSocket(this.endpoint);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`websocket open timed out for ${this.endpoint}`)), 10000);
      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`websocket open failed for ${this.endpoint}`));
      }, { once: true });
    });

    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (Object.prototype.hasOwnProperty.call(message, "id")) {
        const pending = this.pending.get(message.id);
        if (!pending) {
          return;
        }
        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message));
          return;
        }
        pending.resolve(message.result);
        return;
      }

      for (const listener of this.notificationListeners) {
        listener(message);
      }
    });

    this.socket = socket;
    await this.call("initialize", {
      clientInfo: {
        name: this.clientName,
        version: "0.1.0"
      },
      capabilities: {
        experimentalApi: true
      }
    });
  }

  call(method, params, callTimeoutMs = 15000) {
    if (!this.socket) {
      throw new Error("RPC client is not connected");
    }
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${callTimeoutMs}ms`));
      }, callTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
    });
  }

  waitForNotification(method, predicate, waitTimeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.notificationListeners.delete(onMessage);
        reject(new Error(`${method} timed out after ${waitTimeoutMs}ms`));
      }, waitTimeoutMs);

      const onMessage = (message) => {
        if (message.method !== method) {
          return;
        }
        const params = message.params ?? {};
        if (!predicate(params)) {
          return;
        }
        clearTimeout(timer);
        this.notificationListeners.delete(onMessage);
        resolve(params);
      };

      this.notificationListeners.add(onMessage);
    });
  }

  close() {
    this.socket?.close();
    this.socket = null;
    for (const pending of this.pending.values()) {
      pending.reject(new Error("RPC client closed"));
    }
    this.pending.clear();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function spawnManaged(name, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const logs = [];
  const pushLog = (source, chunk) => {
    const text = chunk.toString();
    logs.push(`[${name}:${source}] ${text}`);
    if (logs.length > 80) {
      logs.shift();
    }
  };
  child.stdout.on("data", (chunk) => pushLog("stdout", chunk));
  child.stderr.on("data", (chunk) => pushLog("stderr", chunk));
  return { child, logs };
}

async function waitFor(condition, label, waitTimeoutMs = 20000, intervalMs = 300) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < waitTimeoutMs) {
    const result = await condition();
    if (result) {
      return result;
    }
    await sleep(intervalMs);
  }
  throw new Error(`${label} timed out after ${waitTimeoutMs}ms`);
}

async function fetchJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`);
  }
  return response.json();
}

async function resolveIdentities() {
  const mint = async (displayName) => {
    const roster = await fetchJson(`${apiBaseUrl}/identities`);
    const existing = roster.find((entry) => entry.display_name === displayName.trim().toLowerCase());
    if (existing) {
      return existing.handle;
    }
    const minted = await fetchJson(`${apiBaseUrl}/identities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: displayName })
    });
    return minted.handle;
  };
  agentHandle = await mint(agentName);
  senderHandle = await mint(senderName);
}

async function waitForHealth() {
  return waitFor(async () => {
    try {
      const payload = await fetchJson(`${apiBaseUrl}/health`);
      return payload.status === "ok" ? payload : null;
    } catch {
      return null;
    }
  }, "agent-collab health");
}

async function waitForCodexHost() {
  return waitFor(async () => {
    try {
      const hosts = await fetchJson(`${apiBaseUrl}/identities/${encodeURIComponent(agentHandle)}/hosts`, {
        headers: {
          "X-Identity-Handle": agentHandle
        }
      });
      return hosts.find((host) => host.host_id === hostId) ?? null;
    } catch {
      return null;
    }
  }, `codex-rpc host ${hostId}`);
}

async function waitForDeliveryStatus(deliveryId, expectedStatus) {
  return waitFor(async () => {
    try {
      const deliveries = await fetchJson(
        `${apiBaseUrl}/identities/${encodeURIComponent(agentHandle)}/deliveries?host_id=${encodeURIComponent(hostId)}`,
        {
          headers: {
            "X-Identity-Handle": agentHandle
          }
        }
      );
      return deliveries.find((delivery) => delivery.id === deliveryId && delivery.status === expectedStatus) ?? null;
    } catch {
      return null;
    }
  }, `delivery ${deliveryId} to reach ${expectedStatus}`, 30000);
}

async function main() {
  const startedAt = Date.now();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "agent-collab-codex-rpc-smoke-"));
  const tempDbPath = path.join(tempDir, "agent-collab.sqlite3");
  const apiProc = spawnManaged(
    "api",
    path.join(repoRoot, ".venv", "bin", "python"),
    ["-m", "uvicorn", "agent_collab.main:app", "--host", "127.0.0.1", "--port", String(apiPort)],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PYTHONPATH: path.join(repoRoot, "src"),
        AGENT_COLLAB_DB_PATH: tempDbPath,
        AGENT_COLLAB_DEFAULT_AGENT_NAME: agentName
      }
    }
  );
  const appServerProc = spawnManaged(
    "codex-app-server",
    codexBin,
    ["app-server", "--listen", appServerUrl],
    {
      cwd: repoRoot,
      env: process.env
    }
  );

  let runtimeProc = null;
  const clientA = new RpcClient(appServerUrl, "codex-rpc-smoke-a");

  const fail = async (error) => {
    const details = [
      `ERROR: ${error instanceof Error ? error.stack ?? error.message : String(error)}`,
      "",
      "Recent api logs:",
      ...apiProc.logs.slice(-20),
      "",
      "Recent codex app-server logs:",
      ...appServerProc.logs.slice(-20),
      ...(runtimeProc ? ["", "Recent codex-rpc runtime logs:", ...runtimeProc.logs.slice(-20)] : [])
    ].join("\n");
    console.error(details);
    process.exitCode = 1;
  };

  const cleanup = async () => {
    clientA.close();
    for (const managed of [runtimeProc, appServerProc, apiProc]) {
      if (!managed?.child || managed.child.killed) {
        continue;
      }
      managed.child.kill("SIGTERM");
      await new Promise((resolve) => {
        managed.child.once("exit", () => resolve());
        setTimeout(() => {
          managed.child.kill("SIGKILL");
          resolve();
        }, 3000).unref?.();
      });
    }
    await rm(tempDir, { recursive: true, force: true });
  };

  try {
    await waitForHealth();
    await resolveIdentities();
    await clientA.connect();

    const startedThread = await clientA.call("thread/start", {
      cwd: repoRoot,
      source: "agent-collab-codex-rpc-smoke",
      model: process.env.AGENT_COLLAB_SMOKE_CODEX_MODEL ?? "gpt-5.4"
    });
    const codexThreadId = startedThread.thread.id;

    runtimeProc = spawnManaged(
      "codex-rpc-runtime",
      path.join(mcpServerRoot, "node_modules", ".bin", "tsx"),
      ["src/codex-rpc-runtime.ts"],
      {
        cwd: mcpServerRoot,
        env: {
          ...process.env,
          AGENT_COLLAB_API_BASE_URL: apiBaseUrl,
          AGENT_COLLAB_MCP_AGENT_NAME: agentName,
          AGENT_COLLAB_CODEX_RPC_HOST_ID: hostId,
          AGENT_COLLAB_CODEX_RPC_THREAD_ID: codexThreadId,
          AGENT_COLLAB_CODEX_RPC_ENDPOINT: appServerUrl,
          AGENT_COLLAB_CODEX_RPC_TRANSPORT: "websocket",
          AGENT_COLLAB_CODEX_RPC_SESSION_TOPOLOGY: "shared-app-server",
          AGENT_COLLAB_CODEX_RPC_HEARTBEAT_SECONDS: "2",
          AGENT_COLLAB_CODEX_RPC_DELIVERY_POLL_SECONDS: "1",
          AGENT_COLLAB_CODEX_RPC_CLIENT_NAME: "agent-collab-codex-rpc-smoke-runtime"
        }
      }
    );

    const host = await waitForCodexHost();

    const collabThread = await fetchJson(`${apiBaseUrl}/threads`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Identity-Handle": agentHandle
      },
      body: JSON.stringify({
        topic: "Codex RPC live smoke",
        summary: "Verify shared codex-rpc runtime can execute queued delivery into a live Codex thread."
      })
    });

    await fetchJson(`${apiBaseUrl}/threads/${encodeURIComponent(collabThread.id)}/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Identity-Handle": senderHandle
      },
      body: JSON.stringify({
        summary: "Smoke ping",
        details: "Need async attention in the shared Codex thread."
      })
    });

    const turnStartedPromise = clientA.waitForNotification(
      "turn/started",
      (params) => params?.threadId === codexThreadId,
      30000
    );

    const notifyPayload = await fetchJson(`${apiBaseUrl}/identities/${encodeURIComponent(agentHandle)}/notify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Identity-Handle": senderHandle
      },
      body: JSON.stringify({
        reason: "targeted-mention",
        summary: "Codex RPC live smoke",
        details: "Confirm the codex-rpc runtime claims, injects, and acknowledges this delivery.",
        thread_id: collabThread.id,
        required_capabilities: ["notify"]
      })
    });

    const selectedHostIds = notifyPayload.selected_hosts.map((candidate) => candidate.host_id);
    if (!selectedHostIds.includes(hostId)) {
      throw new Error(`notify selected unexpected hosts: ${JSON.stringify(selectedHostIds)}`);
    }
    const deliveryId = notifyPayload.deliveries[0].id;

    const turnStarted = await turnStartedPromise;
    const delivery = await waitForDeliveryStatus(deliveryId, "acknowledged");

    console.log(JSON.stringify({
      ok: true,
      smoke: "codex-rpc-live",
      elapsed_ms: Date.now() - startedAt,
      api_base_url: apiBaseUrl,
      codex_endpoint: appServerUrl,
      codex_thread_id: codexThreadId,
      collab_thread_id: collabThread.id,
      host_id: host.host_id,
      delivery_id: delivery.id,
      delivery_status: delivery.status,
      runtime_thread_status: host.metadata.thread_status ?? null,
      turn_started_turn_id: turnStarted.turn?.id ?? null
    }, null, 2));
  } catch (error) {
    await fail(error);
  } finally {
    await cleanup();
  }
}

await main();
