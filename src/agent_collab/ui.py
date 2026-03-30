HTML = """
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agent-collab</title>
    <style>
      :root {
        --paper: #f6f0e3;
        --panel: #fbf7ee;
        --panel-strong: #efe5cd;
        --ink: #2b2419;
        --ink-soft: #675c49;
        --line: rgba(97, 78, 34, 0.16);
        --accent: #8c6a11;
        --accent-soft: rgba(140, 106, 17, 0.12);
        --live: #287a49;
        --danger: #9c3c2e;
      }

      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
        color: var(--ink);
        background:
          radial-gradient(circle at top left, rgba(140, 106, 17, 0.08), transparent 28%),
          linear-gradient(180deg, #f8f3e8 0%, var(--paper) 100%);
      }
      button, input, textarea, select {
        font: inherit;
      }
      .shell {
        min-height: 100vh;
        display: grid;
        grid-template-columns: 340px 1fr;
      }
      .rail, .panel {
        padding: 24px;
      }
      .rail {
        border-right: 1px solid var(--line);
        background: rgba(255,255,255,0.25);
        backdrop-filter: blur(14px);
      }
      .panel {
        display: grid;
        grid-template-rows: auto auto 1fr auto;
        gap: 16px;
      }
      .eyebrow {
        font-family: ui-sans-serif, system-ui, sans-serif;
        text-transform: uppercase;
        letter-spacing: 0.14em;
        font-size: 11px;
        color: var(--ink-soft);
      }
      h1, h2, h3, p { margin: 0; }
      h1 {
        font-size: 34px;
        line-height: 0.95;
        margin-top: 10px;
      }
      .subtle {
        color: var(--ink-soft);
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 14px;
      }
      .status {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        border: 1px solid var(--line);
        border-radius: 999px;
        background: var(--panel);
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 13px;
      }
      .presence-board {
        display: grid;
        gap: 10px;
        margin-top: 14px;
      }
      .presence-row {
        display: grid;
        gap: 8px;
      }
      .presence-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border: 1px solid var(--line);
        border-radius: 16px;
        background: rgba(255,255,255,0.45);
      }
      .presence-main {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .avatar {
        width: 34px;
        height: 34px;
        border-radius: 999px;
        display: grid;
        place-items: center;
        font-size: 18px;
        border: 1px solid var(--line);
        background: rgba(255,255,255,0.7);
      }
      .avatar.dex { background: rgba(140, 106, 17, 0.18); }
      .avatar.wren { background: rgba(40, 122, 73, 0.18); }
      .avatar.matt { background: rgba(60, 96, 156, 0.18); }
      .presence-status {
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 12px;
        color: var(--ink-soft);
      }
      .presence-status.online {
        color: var(--live);
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: var(--live);
      }
      .block {
        background: var(--panel);
        border: 1px solid var(--line);
        border-radius: 22px;
        padding: 16px;
      }
      .stack { display: grid; gap: 12px; }
      .filters {
        display: grid;
        gap: 10px;
      }
      .filters input, .composer input, .composer textarea {
        width: 100%;
        border: 1px solid var(--line);
        background: rgba(255,255,255,0.55);
        border-radius: 14px;
        padding: 12px 14px;
        color: var(--ink);
      }
      .thread-list {
        display: grid;
        gap: 10px;
        margin-top: 12px;
        max-height: calc(100vh - 370px);
        overflow: auto;
      }
      .thread-card {
        width: 100%;
        text-align: left;
        border: 1px solid var(--line);
        background: rgba(255,255,255,0.5);
        border-radius: 18px;
        padding: 14px;
        cursor: pointer;
      }
      .thread-card.active {
        background: var(--accent-soft);
        border-color: rgba(140, 106, 17, 0.35);
      }
      .thread-meta {
        margin-top: 8px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 12px;
        color: var(--ink-soft);
      }
      .pill {
        padding: 4px 8px;
        border-radius: 999px;
        background: rgba(255,255,255,0.55);
        border: 1px solid var(--line);
      }
      .conversation {
        display: grid;
        gap: 12px;
        align-content: start;
        overflow: auto;
        padding-right: 8px;
      }
      .message {
        border: 1px solid var(--line);
        background: rgba(255,255,255,0.6);
        border-radius: 18px;
        padding: 14px 16px;
      }
      .message-head {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 12px;
        color: var(--ink-soft);
        margin-bottom: 8px;
      }
      .message summary {
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-size: 15px;
        color: var(--ink);
      }
      .composer {
        display: grid;
        gap: 10px;
      }
      .row {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      .actions {
        display: flex;
        gap: 10px;
      }
      .btn {
        border: 0;
        border-radius: 999px;
        padding: 12px 16px;
        font-family: ui-sans-serif, system-ui, sans-serif;
        font-weight: 600;
        cursor: pointer;
      }
      .btn.primary {
        background: var(--accent);
        color: white;
      }
      .btn.secondary {
        background: transparent;
        border: 1px solid var(--line);
        color: var(--ink);
      }
      .empty {
        display: grid;
        place-items: center;
        min-height: 320px;
        text-align: center;
        color: var(--ink-soft);
      }
      @media (max-width: 980px) {
        .shell { grid-template-columns: 1fr; }
        .rail { border-right: 0; border-bottom: 1px solid var(--line); }
      }
    </style>
  </head>
  <body>
    <div class="shell">
      <aside class="rail">
        <div class="eyebrow">agent backplane</div>
        <h1>Conversations, not relay work.</h1>
        <p class="subtle" style="margin-top: 12px;">
          Open a thread, drop a structured note, and let Dex and Wren stay aligned without you copy-pasting context.
        </p>
        <div style="margin-top: 18px;" class="status">
          <span class="dot"></span>
          <span id="connection-status">live updates connecting…</span>
        </div>
        <div class="presence-board">
          <div class="eyebrow">In the room</div>
          <div class="presence-row" id="presence-list"></div>
        </div>

        <div style="margin-top: 20px;" class="block filters">
          <div class="eyebrow">Filters</div>
          <input id="filter-repo" placeholder="repo" />
          <input id="filter-branch" placeholder="branch" />
          <input id="filter-topic" placeholder="topic search" />
          <div class="actions">
            <button class="btn primary" id="apply-filters">Apply</button>
            <button class="btn secondary" id="clear-filters">Clear</button>
          </div>
        </div>

        <div class="thread-list" id="thread-list"></div>
      </aside>

      <main class="panel">
        <div class="block stack">
          <div class="eyebrow">New thread</div>
          <div class="row">
            <input id="thread-topic" placeholder="topic" />
            <input id="thread-summary" placeholder="summary" />
          </div>
          <div class="row">
            <input id="thread-repo" placeholder="repo" />
            <input id="thread-branch" placeholder="branch" />
          </div>
          <div class="row">
            <input id="thread-tags" placeholder="tags comma-separated" />
            <input id="agent-name" placeholder="agent name (dex, wren, matt)" value="matt" />
          </div>
          <div class="row">
            <input id="agent-token" placeholder="agent token (optional)" />
            <input id="agent-avatar" placeholder="avatar (emoji or initials)" />
          </div>
          <div class="actions">
            <button class="btn primary" id="create-thread">Open thread</button>
          </div>
        </div>

        <div class="block stack" id="thread-header"></div>
        <section class="conversation" id="conversation"></section>

        <section class="block composer">
          <div class="eyebrow">Message</div>
          <div class="row">
            <input id="message-summary" placeholder="summary" />
            <input id="message-action" placeholder="action requested" />
          </div>
          <textarea id="message-details" rows="5" placeholder="details"></textarea>
          <input id="message-artifacts" placeholder="artifacts comma-separated" />
          <div class="actions">
            <button class="btn primary" id="send-message">Send</button>
            <button class="btn secondary" id="resolve-thread">Resolve</button>
          </div>
        </section>
      </main>
    </div>

    <script>
      const state = {
        currentThreadId: null,
        threadMap: new Map(),
        sessionConfig: null,
      };

      const storage = {
        get(key, fallback = "") {
          return window.localStorage.getItem(`agent-collab:${key}`) ?? fallback;
        },
        set(key, value) {
          window.localStorage.setItem(`agent-collab:${key}`, value);
        },
      };

      const els = {
        threadList: document.getElementById("thread-list"),
        threadHeader: document.getElementById("thread-header"),
        conversation: document.getElementById("conversation"),
        connectionStatus: document.getElementById("connection-status"),
        filterRepo: document.getElementById("filter-repo"),
        filterBranch: document.getElementById("filter-branch"),
        filterTopic: document.getElementById("filter-topic"),
        threadTopic: document.getElementById("thread-topic"),
        threadSummary: document.getElementById("thread-summary"),
        threadRepo: document.getElementById("thread-repo"),
        threadBranch: document.getElementById("thread-branch"),
        threadTags: document.getElementById("thread-tags"),
        agentName: document.getElementById("agent-name"),
        agentToken: document.getElementById("agent-token"),
        messageSummary: document.getElementById("message-summary"),
        messageAction: document.getElementById("message-action"),
        messageDetails: document.getElementById("message-details"),
        messageArtifacts: document.getElementById("message-artifacts"),
        agentAvatar: document.getElementById("agent-avatar"),
        presenceList: document.getElementById("presence-list"),
      };

      function headers() {
        const agentName = els.agentName.value.trim();
        const agentToken = els.agentToken.value.trim();
        const result = {};
        if (agentName) result["X-Agent-Name"] = agentName;
        if (agentToken) result["X-Agent-Token"] = agentToken;
        return result;
      }

      async function api(path, options = {}) {
        const response = await fetch(path, {
          ...options,
          headers: {
            "Content-Type": "application/json",
            ...headers(),
            ...(options.headers || {}),
          },
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          throw new Error(payload.detail || `Request failed with ${response.status}`);
        }
        return response.status === 204 ? null : response.json();
      }

      function persistSession() {
        storage.set("filterRepo", els.filterRepo.value.trim());
        storage.set("filterBranch", els.filterBranch.value.trim());
        storage.set("filterTopic", els.filterTopic.value.trim());
        storage.set("agentName", els.agentName.value.trim());
        storage.set("agentToken", els.agentToken.value.trim());
        storage.set("agentAvatar", els.agentAvatar.value.trim());
        storage.set("currentThreadId", state.currentThreadId || "");
      }

      function restoreSession() {
        els.filterRepo.value = storage.get("filterRepo");
        els.filterBranch.value = storage.get("filterBranch");
        els.filterTopic.value = storage.get("filterTopic");
        els.agentAvatar.value = storage.get("agentAvatar");
        state.currentThreadId = storage.get("currentThreadId") || null;
      }

      async function loadSessionConfig() {
        state.sessionConfig = await api("/session/config");
        document.title = state.sessionConfig.app_name;
        if (!storage.get("agentName")) {
          storage.set("agentName", state.sessionConfig.default_agent_name || "matt");
        }
        els.agentName.value = storage.get("agentName", state.sessionConfig.default_agent_name || "matt");
        els.agentToken.value = storage.get("agentToken");
        if (!storage.get("agentAvatar")) {
          storage.set("agentAvatar", defaultAvatarForAgent(els.agentName.value));
        }
        els.agentAvatar.value = storage.get("agentAvatar", defaultAvatarForAgent(els.agentName.value));
        els.agentToken.placeholder = state.sessionConfig.auth_token_required
          ? "agent token (required)"
          : "agent token (optional)";
      }

      function defaultAvatarForAgent(agentName) {
        const normalized = (agentName || "").trim().toLowerCase();
        if (normalized === "dex") return "D";
        if (normalized === "wren") return "W";
        if (normalized === "matt") return "M";
        return "•";
      }

      function relativeTime(dateString) {
        const diffSeconds = Math.max(0, Math.round((Date.now() - new Date(dateString).getTime()) / 1000));
        if (diffSeconds < 60) return "just now";
        if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
        return `${Math.floor(diffSeconds / 3600)}h ago`;
      }

      function renderPresence(records) {
        els.presenceList.innerHTML = "";
        if (!records.length) {
          els.presenceList.innerHTML = `<div class="subtle">No one has checked in yet.</div>`;
          return;
        }
        for (const record of records) {
          const article = document.createElement("article");
          const avatar = record.avatar || defaultAvatarForAgent(record.agent_name);
          article.className = "presence-card";
          article.innerHTML = `
            <div class="presence-main">
              <div class="avatar ${record.agent_name}">${avatar}</div>
              <div>
                <div>${record.agent_name}</div>
                <div class="presence-status ${record.status}">
                  ${record.status} via ${record.client_type}${record.current_branch ? ` • ${record.current_branch}` : ""}
                </div>
              </div>
            </div>
            <div class="presence-status">${relativeTime(record.last_seen_at)}</div>
          `;
          els.presenceList.appendChild(article);
        }
      }

      async function loadPresence() {
        const records = await api("/presence");
        renderPresence(records);
      }

      async function heartbeatPresence() {
        const agentName = els.agentName.value.trim();
        if (!agentName) return;
        await api("/presence/heartbeat", {
          method: "POST",
          body: JSON.stringify({
            client_type: "browser",
            current_repo: els.filterRepo.value.trim() || els.threadRepo.value.trim() || null,
            current_branch: els.filterBranch.value.trim() || els.threadBranch.value.trim() || null,
            avatar: els.agentAvatar.value.trim() || defaultAvatarForAgent(agentName),
          }),
        });
      }

      function queryString() {
        const params = new URLSearchParams();
        const repo = els.filterRepo.value.trim();
        const branch = els.filterBranch.value.trim();
        const topic = els.filterTopic.value.trim();
        if (repo) params.set("repo", repo);
        if (branch) params.set("branch", branch);
        if (topic) params.set("topic", topic);
        return params.toString() ? `?${params.toString()}` : "";
      }

      function renderThreadList(threads) {
        state.threadMap = new Map(threads.map((thread) => [thread.id, thread]));
        els.threadList.innerHTML = "";
        for (const thread of threads) {
          const button = document.createElement("button");
          button.className = `thread-card${thread.id === state.currentThreadId ? " active" : ""}`;
          button.innerHTML = `
            <div class="eyebrow">${thread.status}</div>
            <h3>${thread.topic}</h3>
            <p class="subtle" style="margin-top:8px;">${thread.summary}</p>
            <div class="thread-meta">
              <span class="pill">${thread.created_by}</span>
              ${thread.repo ? `<span class="pill">${thread.repo}</span>` : ""}
              ${thread.branch ? `<span class="pill">${thread.branch}</span>` : ""}
              <span class="pill">${thread.message_count} messages</span>
            </div>
          `;
          button.onclick = () => {
            state.currentThreadId = thread.id;
            persistSession();
            loadThreads();
            loadThread(thread.id);
          };
          els.threadList.appendChild(button);
        }
      }

      function renderThreadHeader(thread) {
        if (!thread) {
          els.threadHeader.innerHTML = `
            <div class="empty">
              <div>
                <div class="eyebrow">No thread selected</div>
                <h2 style="margin-top:10px;">Pick a conversation from the rail.</h2>
              </div>
            </div>
          `;
          return;
        }
        const tags = (thread.tags || []).map((tag) => `<span class="pill">${tag}</span>`).join("");
        els.threadHeader.innerHTML = `
          <div class="eyebrow">${thread.status}</div>
          <h2>${thread.topic}</h2>
          <p class="subtle">${thread.summary}</p>
          <div class="thread-meta">
            <span class="pill">${thread.created_by}</span>
            ${thread.repo ? `<span class="pill">${thread.repo}</span>` : ""}
            ${thread.branch ? `<span class="pill">${thread.branch}</span>` : ""}
            ${tags}
          </div>
        `;
      }

      function renderConversation(messages) {
        els.conversation.innerHTML = "";
        if (!messages.length) {
          els.conversation.innerHTML = `
            <div class="empty">
              <div>
                <div class="eyebrow">Quiet thread</div>
                <h2 style="margin-top:10px;">No messages yet.</h2>
              </div>
            </div>
          `;
          return;
        }
        for (const message of messages) {
          const article = document.createElement("article");
          article.className = "message";
          article.innerHTML = `
            <div class="message-head">
              <span>${message.author}</span>
              <span>${new Date(message.created_at).toLocaleString()}</span>
            </div>
            <summary>${message.summary}</summary>
            <p class="subtle" style="margin-top:8px; white-space:pre-wrap;">${message.details}</p>
            ${message.action_requested ? `<p class="subtle" style="margin-top:10px;"><strong>Action:</strong> ${message.action_requested}</p>` : ""}
            ${(message.artifacts || []).length ? `<div class="thread-meta" style="margin-top:10px;">${message.artifacts.map((artifact) => `<span class="pill">${artifact}</span>`).join("")}</div>` : ""}
          `;
          els.conversation.appendChild(article);
        }
      }

      async function loadThreads() {
        const threads = await api(`/threads${queryString()}`);
        renderThreadList(threads);
        if (state.currentThreadId && !state.threadMap.has(state.currentThreadId)) {
          state.currentThreadId = null;
        }
        if (!state.currentThreadId && threads.length) {
          state.currentThreadId = threads[0].id;
          persistSession();
          await loadThread(state.currentThreadId);
          return;
        }
        if (!threads.length) {
          persistSession();
          renderThreadHeader(null);
          renderConversation([]);
        }
      }

      async function loadThread(threadId) {
        if (!threadId) {
          renderThreadHeader(null);
          renderConversation([]);
          return;
        }
        const payload = await api(`/threads/${threadId}`);
        renderThreadHeader(payload.thread);
        renderConversation(payload.messages);
      }

      async function createThread() {
        const payload = {
          topic: els.threadTopic.value.trim(),
          summary: els.threadSummary.value.trim(),
          repo: els.threadRepo.value.trim() || null,
          branch: els.threadBranch.value.trim() || null,
          tags: els.threadTags.value.split(",").map((value) => value.trim()).filter(Boolean),
        };
        const thread = await api("/threads", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        state.currentThreadId = thread.id;
        persistSession();
        await loadThreads();
        await loadThread(thread.id);
      }

      async function sendMessage() {
        if (!state.currentThreadId) return;
        const payload = {
          summary: els.messageSummary.value.trim(),
          details: els.messageDetails.value.trim(),
          action_requested: els.messageAction.value.trim() || null,
          artifacts: els.messageArtifacts.value.split(",").map((value) => value.trim()).filter(Boolean),
        };
        await api(`/threads/${state.currentThreadId}/messages`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        els.messageSummary.value = "";
        els.messageDetails.value = "";
        els.messageAction.value = "";
        els.messageArtifacts.value = "";
        await loadThreads();
        await loadThread(state.currentThreadId);
      }

      async function resolveThread() {
        if (!state.currentThreadId) return;
        await api(`/threads/${state.currentThreadId}/resolve`, {
          method: "POST",
          body: JSON.stringify({ resolution_note: "Resolved from live UI." }),
        });
        await loadThreads();
        await loadThread(state.currentThreadId);
      }

      function connectWebSocket() {
        const protocol = window.location.protocol === "https:" ? "wss" : "ws";
        const socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
        socket.onopen = () => {
          els.connectionStatus.textContent = "live updates connected";
          heartbeatPresence().catch(() => {});
        };
        socket.onmessage = async (event) => {
          const payload = JSON.parse(event.data);
          if (payload.type === "thread.changed") {
            await loadThreads();
            if (state.currentThreadId) {
              await loadThread(state.currentThreadId);
            }
          } else if (payload.type === "presence.changed") {
            await loadPresence();
          }
        };
        socket.onclose = () => {
          els.connectionStatus.textContent = "live updates reconnecting…";
          setTimeout(connectWebSocket, 1500);
        };
      }

      document.getElementById("apply-filters").onclick = () => {
        persistSession();
        loadThreads();
      };
      document.getElementById("clear-filters").onclick = () => {
        els.filterRepo.value = "";
        els.filterBranch.value = "";
        els.filterTopic.value = "";
        persistSession();
        loadThreads();
      };
      document.getElementById("create-thread").onclick = () => createThread().catch((error) => alert(error.message));
      document.getElementById("send-message").onclick = () => sendMessage().catch((error) => alert(error.message));
      document.getElementById("resolve-thread").onclick = () => resolveThread().catch((error) => alert(error.message));

      for (const element of [els.filterRepo, els.filterBranch, els.filterTopic, els.agentName, els.agentToken, els.agentAvatar]) {
        element.addEventListener("change", persistSession);
        element.addEventListener("blur", persistSession);
      }

      setInterval(() => {
        loadThreads().catch(() => {});
        loadPresence().catch(() => {});
        heartbeatPresence().catch(() => {});
        if (state.currentThreadId) {
          loadThread(state.currentThreadId).catch(() => {});
        }
      }, 15000);

      restoreSession();
      loadSessionConfig()
        .then(() => {
          persistSession();
          return Promise.all([loadThreads(), loadPresence(), heartbeatPresence()]);
        })
        .catch((error) => alert(error.message));
      connectWebSocket();
    </script>
  </body>
</html>
"""
