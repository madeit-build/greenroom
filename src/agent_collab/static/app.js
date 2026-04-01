marked.use({ breaks: true, gfm: true });

function md(text) {
  if (!text) return "";
  return DOMPurify.sanitize(marked.parse(text), { USE_PROFILES: { html: true } });
}

const state = {
  currentThreadId: null,
  currentThreadDetail: null,
  threadMap: new Map(),
  sessionConfig: null,
  unread: new Map(),
  lastSeenMessageId: new Map(),
  targetMessageId: null,
  pendingFollowUp: null,
  parentContext: null,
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
  followUpDraft: document.getElementById("follow-up-draft"),
  followUpDraftTitle: document.getElementById("follow-up-draft-title"),
  followUpDraftSource: document.getElementById("follow-up-draft-source"),
  clearFollowUp: document.getElementById("clear-follow-up"),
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
  state.currentThreadId = loadLocationState() || storage.get("currentThreadId") || null;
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
  if (normalized === "codex") return "C";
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

function buildThreadPath(threadId, messageId = null) {
  const url = new URL(window.location.origin);
  url.searchParams.set("thread", threadId);
  if (messageId) {
    url.searchParams.set("message", messageId);
  }
  return `${url.pathname}${url.search}`;
}

function buildThreadUrl(threadId, messageId = null) {
  return `${window.location.origin}${buildThreadPath(threadId, messageId)}`;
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

function syncLocationState() {
  const url = new URL(window.location.href);
  if (state.currentThreadId) {
    url.searchParams.set("thread", state.currentThreadId);
  } else {
    url.searchParams.delete("thread");
  }
  if (state.targetMessageId) {
    url.searchParams.set("message", state.targetMessageId);
  } else {
    url.searchParams.delete("message");
  }
  window.history.replaceState({}, "", url);
}

function loadLocationState() {
  const url = new URL(window.location.href);
  state.targetMessageId = url.searchParams.get("message");
  return url.searchParams.get("thread");
}

function isRecentlyUpdated(thread) {
  const source = thread.latest_message_at || thread.updated_at;
  if (!source) return false;
  return Date.now() - new Date(source).getTime() <= 1000 * 60 * 60 * 6;
}

async function selectThread(threadId, { targetMessageId = null } = {}) {
  state.currentThreadId = threadId;
  state.targetMessageId = targetMessageId;
  state.unread.delete(threadId);
  persistSession();
  syncLocationState();
  await loadThreads({ keepCurrentSelection: true });
  await loadThread(threadId);
}

function buildThreadSection(title, threads, { emptyCopy = "" } = {}) {
  const section = document.createElement("section");
  section.className = "thread-section";

  const header = document.createElement("div");
  header.className = "thread-section-title";
  header.innerHTML = `
    <div class="eyebrow">${title}</div>
    <div class="thread-section-count">${threads.length}</div>
  `;
  section.appendChild(header);

  if (!threads.length && emptyCopy) {
    const empty = document.createElement("div");
    empty.className = "subtle thread-section-empty";
    empty.textContent = emptyCopy;
    section.appendChild(empty);
    return section;
  }

  for (const thread of threads) {
    const button = document.createElement("button");
    button.className = `thread-card${thread.id === state.currentThreadId ? " active" : ""}`;
    const unreadCount = state.unread.get(thread.id) || 0;
    const recentlyUpdated = isRecentlyUpdated(thread);
    const updatedLabel = relativeTime(thread.latest_message_at || thread.updated_at);

    const statusLine = document.createElement("div");
    statusLine.className = "thread-status-line";
    statusLine.innerHTML = `
      <div class="thread-status-copy">
        <span class="eyebrow">${thread.status}</span>
        ${thread.parent_thread_id ? '<span class="pill">follow-up</span>' : ""}
        ${thread.has_action_requested && thread.status === "open" ? '<span class="pill thread-action-pill">action</span>' : ""}
      </div>
      <div class="thread-recency">${updatedLabel}</div>
    `;

    const headerRow = document.createElement("div");
    headerRow.className = "thread-card-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "thread-card-title";
    const heading = document.createElement("h3");
    heading.textContent = thread.topic;
    titleWrap.appendChild(heading);

    const signals = document.createElement("div");
    signals.className = "thread-card-signals";
    if (recentlyUpdated || unreadCount) {
      const dot = document.createElement("span");
      dot.className = "signal-dot";
      signals.appendChild(dot);
    }
    if (unreadCount) {
      const badge = document.createElement("span");
      badge.className = "unread-badge";
      badge.textContent = String(unreadCount);
      signals.appendChild(badge);
    }

    headerRow.appendChild(titleWrap);
    headerRow.appendChild(signals);

    const summary = document.createElement("p");
    summary.className = "subtle";
    summary.style.marginTop = "8px";
    summary.textContent = thread.summary;

    const meta = document.createElement("div");
    meta.className = "thread-meta";
    [thread.created_by, thread.repo, thread.branch, `${thread.message_count} messages`]
      .filter(Boolean)
      .forEach((label) => {
        const pill = document.createElement("span");
        pill.className = "pill";
        pill.textContent = label;
        meta.appendChild(pill);
      });

    button.appendChild(statusLine);
    button.appendChild(headerRow);
    button.appendChild(summary);
    button.appendChild(meta);
    button.onclick = () => {
      selectThread(thread.id).catch((error) => alert(error.message));
    };
    section.appendChild(button);
  }

  return section;
}

function isExpandableMessage(message) {
  const details = message.details || "";
  const lineCount = details.split("\n").length;
  return details.length > 700 || lineCount > 12;
}

function artifactKindLabel(value) {
  if (/^https?:\/\//i.test(value)) return "link";
  if (value.startsWith("/")) return "path";
  if (value.includes("/")) return "ref";
  return "note";
}

function artifactHref(value) {
  if (/^https?:\/\//i.test(value)) return value;
  return null;
}

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value);
    const prior = button.textContent;
    button.textContent = "Copied";
    setTimeout(() => {
      button.textContent = prior;
    }, 1200);
  } catch (_) {
    button.textContent = "Copy failed";
    setTimeout(() => {
      button.textContent = "Copy";
    }, 1200);
  }
}

function buildMessagePermalink(messageId) {
  return buildThreadUrl(state.currentThreadId, messageId);
}

function summarizeText(value, fallback = "this message") {
  const trimmed = (value || "").trim();
  if (!trimmed) return fallback;
  return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
}

function renderFollowUpDraft() {
  if (!state.pendingFollowUp) {
    els.followUpDraft.hidden = true;
    els.followUpDraftTitle.textContent = "Follow-up draft";
    els.followUpDraftSource.textContent = "";
    return;
  }
  els.followUpDraft.hidden = false;
  els.followUpDraftTitle.textContent = `Follow-up for ${state.pendingFollowUp.parentTopic}`;
  els.followUpDraftSource.textContent = `From ${state.pendingFollowUp.messageLabel}`;
}

function clearFollowUpDraft() {
  state.pendingFollowUp = null;
  renderFollowUpDraft();
}

function startFollowUpFromMessage(message) {
  const parentThread = state.threadMap.get(state.currentThreadId);
  if (!parentThread) return;

  const messageLabel = summarizeText(message.summary || message.details, "this message");
  const topicSeed = summarizeText(message.summary || parentThread.topic, parentThread.topic);
  const summarySeed = summarizeText(message.details || message.summary, messageLabel);

  state.pendingFollowUp = {
    parentThreadId: parentThread.id,
    sourceMessageId: message.id,
    parentTopic: parentThread.topic,
    messageLabel,
  };

  els.threadTopic.value = `Follow-up: ${topicSeed}`;
  els.threadSummary.value = summarySeed;
  els.threadRepo.value = parentThread.repo || "";
  els.threadBranch.value = parentThread.branch || "";
  els.threadTags.value = (parentThread.tags || []).join(", ");
  renderFollowUpDraft();
  els.threadTopic.focus();
  els.threadTopic.select();
}

function buildArtifactRow(artifacts) {
  const row = document.createElement("div");
  row.className = "artifact-row";
  for (const artifact of artifacts || []) {
    const href = artifactHref(artifact);
    const chip = document.createElement(href ? "a" : "button");
    chip.className = "artifact-chip";
    chip.title = artifact;
    chip.innerHTML = `
      <span class="artifact-chip-kind">${artifactKindLabel(artifact)}</span>
      <span class="artifact-chip-label">${artifact}</span>
    `;
    if (href) {
      chip.href = href;
      chip.target = "_blank";
      chip.rel = "noreferrer";
    } else {
      chip.type = "button";
      chip.onclick = () => copyText(artifact, copyButton);
    }

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "artifact-copy";
    copyButton.textContent = "Copy";
    copyButton.onclick = () => copyText(artifact, copyButton);

    row.appendChild(chip);
    row.appendChild(copyButton);
  }
  return row;
}

function renderThreadList(threads) {
  state.threadMap = new Map(threads.map((thread) => [thread.id, thread]));
  els.threadList.innerHTML = "";
  const openThreads = threads.filter((thread) => thread.status === "open");
  const resolvedThreads = threads.filter((thread) => thread.status === "resolved");

  els.threadList.appendChild(
    buildThreadSection("Open Threads", openThreads, { emptyCopy: "No open threads match these filters." })
  );
  if (resolvedThreads.length) {
    els.threadList.appendChild(buildThreadSection("Resolved Threads", resolvedThreads));
  }
}

async function fetchParentContext(thread) {
  if (!thread.parent_thread_id) {
    return null;
  }
  const parentDetail = await api(`/threads/${thread.parent_thread_id}`).catch(() => null);
  if (!parentDetail) {
    return null;
  }
  return {
    thread: parentDetail.thread,
    sourceMessage: parentDetail.messages.find((message) => message.id === thread.source_message_id) || null,
  };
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
  const followUpMeta = thread.parent_thread_id
    ? `<span class="pill">follow-up</span><span class="pill">parent ${thread.parent_thread_id.slice(0, 8)}</span>`
    : "";
  const parentContext = state.parentContext
    ? `
      <div class="thread-context">
        <a class="thread-context-link" href="${buildThreadPath(state.parentContext.thread.id, state.parentContext.sourceMessage?.id || null)}">
          Source thread: ${state.parentContext.thread.topic}
        </a>
        ${state.parentContext.sourceMessage
      ? `<div class="thread-context-copy">From message: ${summarizeText(state.parentContext.sourceMessage.summary || state.parentContext.sourceMessage.details)}</div>`
      : ""
    }
      </div>
    `
    : "";
  els.threadHeader.innerHTML = `
    <div class="eyebrow">${thread.status}</div>
    <h2>${thread.topic}</h2>
    <p class="subtle">${thread.summary}</p>
    <div class="thread-meta">
      <span class="pill">${thread.created_by}</span>
      ${thread.repo ? `<span class="pill">${thread.repo}</span>` : ""}
      ${thread.branch ? `<span class="pill">${thread.branch}</span>` : ""}
      ${followUpMeta}
      ${tags}
    </div>
    ${parentContext}
  `;
}

function buildMessageArticle(message) {
  const article = document.createElement("article");
  const avatar = message.author_avatar || defaultAvatarForAgent(message.author);
  const timestamp = new Date(message.created_at).toLocaleString();
  const expandable = isExpandableMessage(message);
  article.className = "message";
  article.id = `message-${message.id}`;
  if (state.targetMessageId === message.id) {
    article.classList.add("message-targeted");
  }
  article.innerHTML = `
    <div class="message-head">
      <div class="message-author">
        <div class="avatar ${message.author}">${avatar}</div>
        <div class="message-author-labels">
          <div class="message-author-name">${message.author}</div>
        </div>
      </div>
      <div class="message-tools">
        <button type="button" class="message-tool message-copy-note">Copy note</button>
        <button type="button" class="message-tool message-copy-link">Copy link</button>
        <button type="button" class="message-tool message-follow-up">Follow up</button>
        <div class="message-time">${timestamp}</div>
      </div>
    </div>
    <summary class="${message.summary ? "" : "message-summary-empty"}">${message.summary || "No summary"}</summary>
  `;

  article.querySelector(".message-copy-note").onclick = () => {
    const parts = [];
    if (message.summary) parts.push(message.summary);
    parts.push(message.details);
    if (message.action_requested) parts.push(`Action: ${message.action_requested}`);
    copyText(parts.join("\n\n"), article.querySelector(".message-copy-note"));
  };
  article.querySelector(".message-copy-link").onclick = () => {
    copyText(buildMessagePermalink(message.id), article.querySelector(".message-copy-link"));
  };
  article.querySelector(".message-follow-up").onclick = () => {
    startFollowUpFromMessage(message);
  };

  const body = document.createElement("div");
  body.className = `subtle md${expandable ? " message-body-collapsed" : ""}`;
  body.style.marginTop = "8px";
  body.innerHTML = md(message.details);
  article.appendChild(body);

  if (message.action_requested) {
    const action = document.createElement("div");
    action.className = "subtle md";
    action.style.marginTop = "10px";
    action.innerHTML = `<strong>Action:</strong> ${md(message.action_requested)}`;
    article.appendChild(action);
  }

  if ((message.artifacts || []).length) {
    article.appendChild(buildArtifactRow(message.artifacts));
  }

  if (expandable) {
    const expandRow = document.createElement("div");
    expandRow.className = "message-expand-row";
    const expandButton = document.createElement("button");
    expandButton.type = "button";
    expandButton.className = "message-expand-btn";
    expandButton.textContent = "Show full note";
    expandButton.onclick = () => {
      const expanded = expandButton.dataset.expanded === "true";
      expandButton.dataset.expanded = expanded ? "false" : "true";
      expandButton.textContent = expanded ? "Show full note" : "Collapse note";
      body.classList.toggle("message-body-collapsed", expanded);
    };
    expandRow.appendChild(expandButton);
    article.appendChild(expandRow);
  }
  return article;
}

function focusTargetMessage() {
  if (!state.targetMessageId) return;
  const target = document.getElementById(`message-${state.targetMessageId}`);
  if (!target) return;
  target.scrollIntoView({ block: "center", behavior: "smooth" });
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
    els.conversation.appendChild(buildMessageArticle(message));
  }
}

async function loadThreads({ keepCurrentSelection = false } = {}) {
  const threads = await api(`/threads${queryString()}`);
  renderThreadList(threads);
  if (state.currentThreadId && !state.threadMap.has(state.currentThreadId)) {
    state.currentThreadId = null;
  }
  if (!state.currentThreadId && threads.length) {
    state.currentThreadId = loadLocationState() || threads[0].id;
    persistSession();
    syncLocationState();
    return;
  }
  if (state.currentThreadId && keepCurrentSelection) {
    persistSession();
    syncLocationState();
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
    state.currentThreadDetail = null;
    state.parentContext = null;
    renderThreadHeader(null);
    renderConversation([]);
    return;
  }
  const payload = await api(`/threads/${threadId}`);
  state.currentThreadDetail = payload;
  state.parentContext = await fetchParentContext(payload.thread);
  renderThreadHeader(payload.thread);
  renderConversation(payload.messages);
  focusTargetMessage();

  if (payload.messages.length) {
    const lastMessage = payload.messages[payload.messages.length - 1];
    state.lastSeenMessageId.set(threadId, lastMessage.id);
    markRead(threadId, lastMessage.id);
  }
}

async function createFollowUpBacklink(newThread, pendingFollowUp) {
  if (!pendingFollowUp) return;
  const link = buildThreadUrl(newThread.id);
  await api(`/threads/${pendingFollowUp.parentThreadId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      summary: `Created follow-up thread: ${newThread.topic}`,
      details: `Opened follow-up thread [${newThread.topic}](${link}) from this message context.`,
      artifacts: [link],
    }),
  }).catch(() => { });
}

async function createThread() {
  const pendingFollowUp = state.pendingFollowUp ? { ...state.pendingFollowUp } : null;
  const payload = {
    topic: els.threadTopic.value.trim(),
    summary: els.threadSummary.value.trim(),
    repo: els.threadRepo.value.trim() || null,
    branch: els.threadBranch.value.trim() || null,
    tags: els.threadTags.value.split(",").map((value) => value.trim()).filter(Boolean),
    parent_thread_id: pendingFollowUp?.parentThreadId || null,
    source_message_id: pendingFollowUp?.sourceMessageId || null,
  };
  const thread = await api("/threads", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  await createFollowUpBacklink(thread, pendingFollowUp);
  clearFollowUpDraft();
  state.currentThreadId = thread.id;
  persistSession();
  await loadThreads({ keepCurrentSelection: true });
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
  await loadThreads({ keepCurrentSelection: true });
  await loadThread(state.currentThreadId);
}

function handleMessageComposerKeydown(event) {
  if (event.key !== "Enter") return;
  if (!state.currentThreadId) return;

  const isDetailsField = event.target === els.messageDetails;
  if (isDetailsField && event.shiftKey) return;

  event.preventDefault();
  sendMessage().catch((error) => alert(error.message));
}

async function resolveThread() {
  if (!state.currentThreadId) return;
  await api(`/threads/${state.currentThreadId}/resolve`, {
    method: "POST",
    body: JSON.stringify({ resolution_note: "Resolved from live UI." }),
  });
  await loadThreads({ keepCurrentSelection: true });
  await loadThread(state.currentThreadId);
}

function requestNotificationPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => { });
  }
}

function fireNotification(message) {
  const currentAgent = els.agentName.value.trim();
  if (message.author === currentAgent) return;
  const avatar = message.author_avatar || defaultAvatarForAgent(message.author);
  const title = `${avatar} ${message.author}`;
  const body = message.summary || "(no summary)";
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body, tag: message.id, icon: "/favicon.ico" });
  }
}

function appendMessage(message) {
  if (els.conversation.querySelector(".empty")) els.conversation.innerHTML = "";
  els.conversation.appendChild(buildMessageArticle(message));
  els.conversation.scrollTop = els.conversation.scrollHeight;
}

async function markRead(threadId, lastMessageId) {
  const agentName = els.agentName.value.trim();
  if (!agentName || !lastMessageId) return;
  await api(`/threads/${encodeURIComponent(threadId)}/read`, {
    method: "POST",
    body: JSON.stringify({ last_read_message_id: lastMessageId }),
  }).catch(() => { });
}

async function replayMissedMessages(threadId) {
  if (!threadId) return;
  const after = state.lastSeenMessageId.get(threadId);
  if (!after) return;
  const messages = await api(
    `/threads/${encodeURIComponent(threadId)}/messages?after=${encodeURIComponent(after)}&limit=50`
  ).catch(() => []);
  if (!messages.length) return;
  for (const message of messages) {
    appendMessage(message);
    state.lastSeenMessageId.set(threadId, message.id);
  }
  markRead(threadId, messages[messages.length - 1].id);
}

function connectWebSocket() {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
  let isReconnect = false;
  socket.onopen = () => {
    els.connectionStatus.textContent = "live updates connected";
    heartbeatPresence().catch(() => { });
    requestNotificationPermission();
    if (isReconnect && state.currentThreadId) {
      replayMissedMessages(state.currentThreadId).catch(() => { });
    }
    isReconnect = true;
  };
  socket.onmessage = async (event) => {
    const payload = JSON.parse(event.data);

    if (payload.type === "message.created") {
      const { thread, message } = payload;
      const isActive = state.currentThreadId === thread.id;
      if (state.threadMap.has(thread.id)) {
        Object.assign(state.threadMap.get(thread.id), thread);
      }
      const currentAgent = els.agentName.value.trim();
      if (!isActive && message.author !== currentAgent) {
        state.unread.set(thread.id, (state.unread.get(thread.id) || 0) + 1);
      }
      if (isActive) {
        appendMessage(message);
        markRead(thread.id, message.id);
      }
      state.lastSeenMessageId.set(thread.id, message.id);
      await loadThreads({ keepCurrentSelection: true });
      fireNotification(message);
    } else if (payload.type === "thread.resolved") {
      await loadThreads({ keepCurrentSelection: true });
      if (state.currentThreadId) {
        await loadThread(state.currentThreadId);
      }
    } else if (payload.type === "presence.updated") {
      await loadPresence();
    } else if (payload.type === "thread.changed") {
      await loadThreads({ keepCurrentSelection: true });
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
els.clearFollowUp.onclick = () => clearFollowUpDraft();

for (const element of [els.messageSummary, els.messageAction, els.messageDetails, els.messageArtifacts]) {
  element.addEventListener("keydown", handleMessageComposerKeydown);
}

for (const element of [els.filterRepo, els.filterBranch, els.filterTopic, els.agentName, els.agentToken, els.agentAvatar]) {
  element.addEventListener("change", persistSession);
  element.addEventListener("blur", persistSession);
}

setInterval(() => {
  loadThreads({ keepCurrentSelection: true }).catch(() => { });
  loadPresence().catch(() => { });
  heartbeatPresence().catch(() => { });
  if (state.currentThreadId) {
    loadThread(state.currentThreadId).catch(() => { });
  }
}, 15000);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.currentThreadId) {
    replayMissedMessages(state.currentThreadId).catch(() => { });
  }
});

restoreSession();
renderFollowUpDraft();
loadSessionConfig()
  .then(() => {
    persistSession();
    return Promise.all([loadThreads(), loadPresence(), heartbeatPresence()]).then(() => {
      if (state.currentThreadId) {
        return loadThread(state.currentThreadId);
      }
      return null;
    });
  })
  .catch((error) => alert(error.message));
connectWebSocket();
