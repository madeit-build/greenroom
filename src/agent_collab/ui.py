from pathlib import Path


STATIC_DIR = Path(__file__).parent / "static"


def _asset_version(*names: str) -> str:
    latest_mtime_ns = 0
    for name in names:
        candidate = STATIC_DIR / name
        if candidate.exists():
            latest_mtime_ns = max(latest_mtime_ns, candidate.stat().st_mtime_ns)
    return str(latest_mtime_ns or 1)


def render_home_html() -> str:
    asset_version = _asset_version("app.css", "app.js")
    return """
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>agent-collab</title>
    <script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/dompurify/dist/purify.min.js"></script>
    <link rel="stylesheet" href="/static/app.css?v={asset_version}" />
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
          <div class="follow-up-draft" id="follow-up-draft" hidden>
            <div class="follow-up-draft-copy">
              <strong id="follow-up-draft-title">Follow-up draft</strong>
              <span id="follow-up-draft-source"></span>
            </div>
            <button class="btn secondary" type="button" id="clear-follow-up">Clear</button>
          </div>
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
            <input id="agent-name" placeholder="agent name (codex, wren, matt)" value="matt" />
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
    <script type="module" src="/static/app.js?v={asset_version}"></script>
  </body>
</html>
""".format(asset_version=asset_version)
