# agent-collab CI/CD Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give agent-collab automated PR checks for all three components, a build-once-promote image flow, and a release-please release path that cuts `vX.Y.Z` tags, promotes the image, and narrates a "What's New".

**Architecture:** Four GitHub Actions workflows on GitHub-hosted runners + release-please config + two scripts + two prompt files. Adapted from closet-catalog's proven pattern (job/script names kept parallel for a future rule-of-three extraction). Design: `docs/specs/2026-07-21-agent-collab-cicd-design.md`.

**Tech Stack:** GitHub Actions (`ubuntu-latest`), uv + pytest (SQLite), Node 22 + vitest + tsc, Docker buildx + GHCR, `googleapis/release-please-action@v4` (`release-type: python`), `actions/create-github-app-token@v2`, Anthropic API via curl.

## Global Constraints

- **The release PR must be App-authored.** `release-please` uses the `RELEASE_BOT_APP_ID` / `RELEASE_BOT_PRIVATE_KEY` App token, never `GITHUB_TOKEN` (a `GITHUB_TOKEN` PR is held behind `action_required` and can't trigger the required checks, blocking every release).
- **Build once, promote.** The image is built only in `build-images.yml` (tagged `sha-<commit>` + `main`). Release **aliases** that sha image to `:vX.Y.Z` + `:latest` via `imagetools create`; it never rebuilds.
- **Image name resolves lowercase:** `ghcr.io/${{ github.repository_owner }}/agent-collab` → `ghcr.io/made-i-t/agent-collab` (metadata-action lowercases; the alias script lowercases explicitly).
- **Runners:** `ubuntu-latest` for every job.
- **Action pinning:** major tags matching closet-catalog (`checkout@v6`, `setup-node@v6`, `setup-python@v6`, `setup-uv@v6`, `create-github-app-token@v2`, `release-please-action@v4`, docker actions as noted).
- **Backend tests need no env or services** (SQLite `tmp_path`; verified: 38 passed).
- **Conventional-commit PR titles required** (`pr-title-lint`), because squash-merge makes the title the commit release-please parses.

---

### Task 1: CI — build-health + pr-title-lint

**Files:**
- Create: `.github/workflows/build-health.yml`
- Create: `.github/workflows/pr-title-lint.yml`

**Interfaces:**
- Produces: required PR checks `Backend Checks`, `Frontend Checks`, `Bridge Daemon Checks`, `Conventional PR Title`.

- [ ] **Step 1: Write the failing structural check** (scratch, not committed):

```python
# /tmp/check_ci.py
import yaml
bh = yaml.safe_load(open(".github/workflows/build-health.yml"))
on = bh.get("on", bh.get(True))
assert "pull_request" in on and "push" in on, "runs on PR + push"
jobs = bh["jobs"]
assert {"backend", "frontend", "bridge-daemon"} <= set(jobs), f"three jobs, got {set(jobs)}"
be = " ".join(s.get("run", "") for s in jobs["backend"]["steps"])
assert "uv sync --frozen" in be and "uv run pytest" in be, "backend uses uv sync + pytest"
assert jobs["frontend"]["defaults"]["run"]["working-directory"] == "frontend"
assert jobs["bridge-daemon"]["defaults"]["run"]["working-directory"] == "bridge-daemon"
pt = yaml.safe_load(open(".github/workflows/pr-title-lint.yml"))
assert "pull_request" in (pt.get("on", pt.get(True))), "title lint on PRs"
print("OK: CI workflows structurally correct")
```

- [ ] **Step 2: Run it, expect FAIL** — `python3 /tmp/check_ci.py` → `FileNotFoundError` (files absent).

- [ ] **Step 3: Write `.github/workflows/build-health.yml`:**

```yaml
name: Build Health

# No branch filter on pull_request (stacked PRs whose base isn't main still need
# checks); the push trigger gates main itself.
on:
  pull_request:
  push:
    branches: [main]

jobs:
  backend:
    name: Backend Checks
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-python@v6
        with:
          python-version: "3.12"
      - uses: astral-sh/setup-uv@v6
        with:
          enable-cache: true
          cache-dependency-glob: uv.lock
      - name: Sync dependencies
        run: uv sync --frozen
      - name: Run tests
        run: uv run pytest

  frontend:
    name: Frontend Checks
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: frontend
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: frontend/package-lock.json
      - run: npm ci
      - name: Test
        run: npm test
      - name: Build (also typechecks via tsc -b)
        run: npm run build

  bridge-daemon:
    name: Bridge Daemon Checks
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: bridge-daemon
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: bridge-daemon/package-lock.json
      - run: npm ci
      - name: Build
        run: npm run build
      - name: Test
        run: npm test
```

- [ ] **Step 4: Write `.github/workflows/pr-title-lint.yml`:**

```yaml
name: PR Title Lint

# Squash-merge makes the PR title the commit subject on main, which
# release-please parses for versioning and changelog content.
on:
  pull_request:
    branches: [main]
    types: [opened, edited, synchronize, reopened]

permissions:
  pull-requests: read

jobs:
  lint:
    name: Conventional PR Title
    runs-on: ubuntu-latest
    steps:
      - uses: amannn/action-semantic-pull-request@v6
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        with:
          types: |
            feat
            fix
            docs
            style
            refactor
            perf
            test
            build
            ci
            chore
            revert
          requireScope: false
```

- [ ] **Step 5: Run the structural check, expect PASS** — `python3 /tmp/check_ci.py` → `OK: CI workflows structurally correct`. (Backend commands already validated locally: 38 passed.)

- [ ] **Step 6: Commit** — `git add .github/workflows/build-health.yml .github/workflows/pr-title-lint.yml && git commit -m "ci: PR checks for backend, frontend, bridge-daemon + conventional title lint"`

---

### Task 2: build-images.yml (build-once)

**Files:**
- Create: `.github/workflows/build-images.yml`

**Interfaces:**
- Consumes: root `Dockerfile`.
- Produces: `ghcr.io/made-i-t/agent-collab:sha-<commit>` + `:main` on every shipping push to main. Task 3's alias step depends on the `sha-<commit>` tag existing.

- [ ] **Step 1: Failing structural check** (scratch):

```python
# /tmp/check_build.py
import yaml
wf = yaml.safe_load(open(".github/workflows/build-images.yml"))
on = wf.get("on", wf.get(True))
assert "push" in on and "workflow_dispatch" in on
assert wf["permissions"]["packages"] == "write"
steps = wf["jobs"]["build"]["steps"]
meta = next(s for s in steps if "metadata-action" in s.get("uses", ""))
tags = meta["with"]["tags"]
assert "type=sha,prefix=sha-,format=long" in tags and "value=main" in tags
push = next(s for s in steps if "build-push-action" in s.get("uses", ""))
assert push["with"]["push"] in (True, "true") and push["with"]["file"] == "Dockerfile"
print("OK: build-images structurally correct")
```

- [ ] **Step 2: Run it, expect FAIL** (file absent).

- [ ] **Step 3: Write `.github/workflows/build-images.yml`:**

```yaml
name: Build & Publish Image

# Build-once-promote: every shipping commit on main produces one immutable image
# in GHCR, tagged `sha-<commit>`. Release aliases that exact image to the semver
# tag instead of rebuilding, so the released bytes are the bytes CI validated.
on:
  push:
    branches: [main]
    paths-ignore:
      - '**/*.md'
      - 'docs/**'
      - '.vscode/**'
      - '.claude/**'
      - '.editorconfig'
      - '.gitignore'
  workflow_dispatch:

concurrency:
  group: build-images-${{ github.sha }}
  cancel-in-progress: false

permissions:
  contents: read
  packages: write

jobs:
  build:
    name: Build agent-collab
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - uses: docker/setup-buildx-action@v3

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Derive image tags
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ghcr.io/${{ github.repository_owner }}/agent-collab
          tags: |
            type=sha,prefix=sha-,format=long
            type=raw,value=main,enable={{is_default_branch}}

      - name: Build and push
        id: push
        uses: docker/build-push-action@v6
        with:
          context: .
          file: Dockerfile
          platforms: linux/amd64
          push: true
          provenance: false
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

      - name: Publish image reference to summary
        run: |
          {
            echo "### agent-collab"
            echo ""
            echo "- **Immutable ref:** \`ghcr.io/${{ github.repository_owner }}/agent-collab:sha-${{ github.sha }}\`"
            echo "- **Digest:** \`${{ steps.push.outputs.digest }}\`"
          } >> "$GITHUB_STEP_SUMMARY"
```

- [ ] **Step 4: Run the structural check, expect PASS.**

- [ ] **Step 5: Commit** — `git add .github/workflows/build-images.yml && git commit -m "ci: build-once image publish (sha-<commit> + main) to GHCR"`

---

### Task 3: release-please core (config, workflow, alias)

**Files:**
- Create: `release-please-config.json`
- Create: `.release-please-manifest.json`
- Create: `.github/workflows/release-please.yml`
- Create: `.github/scripts/alias_release_images.sh`

**Interfaces:**
- Consumes: `RELEASE_BOT_APP_ID` / `RELEASE_BOT_PRIVATE_KEY` secrets; the `sha-<commit>` image from Task 2.
- Produces: a release PR; on merge, tag `vX.Y.Z` and `ghcr.io/made-i-t/agent-collab:vX.Y.Z` + `:latest`. Task 4 adds the notes step to this workflow.

- [ ] **Step 1: Failing structural check** (scratch):

```python
# /tmp/check_release.py
import json, yaml
cfg = json.load(open("release-please-config.json"))
pkg = cfg["packages"]["."]
assert pkg["release-type"] == "python" and pkg["package-name"] == "agent-collab"
man = json.load(open(".release-please-manifest.json"))
assert man["."] == "0.1.0"
wf = yaml.safe_load(open(".github/workflows/release-please.yml"))
steps = wf["jobs"]["release-please"]["steps"]
rp = next(s for s in steps if "release-please-action" in s.get("uses", ""))
tok = rp["with"]["token"]
assert "app-token" in tok and "GITHUB_TOKEN" not in tok, "release PR uses App token"
post = wf["jobs"]["postprocess"]
assert "releases_created == 'true'" in post["if"]
alias = " ".join(s.get("run", "") for s in post["steps"])
assert "alias_release_images.sh" in alias
print("OK: release-please core structurally correct")
```

- [ ] **Step 2: Run it, expect FAIL.**

- [ ] **Step 3: Write `release-please-config.json`:**

```json
{
  "$schema": "https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json",
  "packages": {
    ".": {
      "release-type": "python",
      "package-name": "agent-collab",
      "changelog-path": "CHANGELOG.md",
      "bump-minor-pre-major": true,
      "changelog-sections": [
        { "type": "feat", "section": "Features" },
        { "type": "fix", "section": "Bug Fixes" },
        { "type": "perf", "section": "Performance Improvements" },
        { "type": "revert", "section": "Reverts" },
        { "type": "refactor", "section": "Code Refactoring" },
        { "type": "build", "section": "Build System" },
        { "type": "ci", "section": "Continuous Integration" },
        { "type": "docs", "section": "Documentation" },
        { "type": "test", "section": "Tests" },
        { "type": "style", "section": "Styles" },
        { "type": "chore", "section": "Miscellaneous Chores" }
      ]
    }
  }
}
```

- [ ] **Step 4: Write `.release-please-manifest.json`:**

```json
{
  ".": "0.1.0"
}
```

- [ ] **Step 5: Write `.github/workflows/release-please.yml`:**

```yaml
name: Release Please

on:
  push:
    branches: [main]

concurrency:
  group: release-please
  cancel-in-progress: false

permissions:
  contents: write
  pull-requests: write
  packages: write

jobs:
  release-please:
    runs-on: ubuntu-latest
    outputs:
      releases_created: ${{ steps.release.outputs.releases_created }}
      tag_name: ${{ steps.release.outputs.tag_name }}
      sha: ${{ steps.release.outputs.sha }}
    steps:
      # App token, not GITHUB_TOKEN: a GITHUB_TOKEN-authored release PR is held
      # behind action_required and cannot trigger the required build-health
      # checks, which would block every automated release.
      - name: Generate release-bot token
        id: app-token
        uses: actions/create-github-app-token@v2
        with:
          app-id: ${{ secrets.RELEASE_BOT_APP_ID }}
          private-key: ${{ secrets.RELEASE_BOT_PRIVATE_KEY }}

      - name: Run release-please
        id: release
        uses: googleapis/release-please-action@v4
        with:
          token: ${{ steps.app-token.outputs.token }}
          config-file: release-please-config.json
          manifest-file: .release-please-manifest.json

  postprocess:
    needs: release-please
    if: ${{ needs.release-please.outputs.releases_created == 'true' }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Alias release image to semver + latest
        run: |
          bash .github/scripts/alias_release_images.sh \
            --owner "${{ github.repository_owner }}" \
            --sha "${{ needs.release-please.outputs.sha }}" \
            --tag "${{ needs.release-please.outputs.tag_name }}"
```

- [ ] **Step 6: Write `.github/scripts/alias_release_images.sh`:**

```bash
#!/usr/bin/env bash
set -euo pipefail

owner="" sha="" tag=""
while [ $# -gt 0 ]; do
  case "$1" in
    --owner) owner="$2"; shift 2 ;;
    --sha) sha="$2"; shift 2 ;;
    --tag) tag="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done
test -n "${owner}" && test -n "${sha}" && test -n "${tag}" || {
  echo "Usage: --owner <owner> --sha <full-sha> --tag <vX.Y.Z>" >&2; exit 2; }

owner_lc="$(echo "${owner}" | tr '[:upper:]' '[:lower:]')"
ref="ghcr.io/${owner_lc}/agent-collab"
src="${ref}:sha-${sha}"

# build-images.yml builds this SHA concurrently; wait up to ~15 min for it.
attempt=0
until docker manifest inspect "${src}" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "${attempt}" -ge 45 ]; then
    echo "Timed out waiting for ${src}" >&2
    exit 1
  fi
  echo "Waiting for ${src} (attempt ${attempt})..."
  sleep 20
done

docker buildx imagetools create -t "${ref}:${tag}" -t "${ref}:latest" "${src}"
echo "Aliased ${ref}:${tag} and ${ref}:latest -> ${src}"
```

- [ ] **Step 7: Run the structural check, expect PASS. Also `bash -n .github/scripts/alias_release_images.sh` (syntax) and `chmod +x` it.**

- [ ] **Step 8: Commit** — `git add release-please-config.json .release-please-manifest.json .github/workflows/release-please.yml .github/scripts/alias_release_images.sh && git commit -m "ci: release-please (python) + build-once image promotion to semver + latest"`

---

### Task 4: AI "What's New" release notes

**Files:**
- Create: `.github/scripts/enduserify_release_notes.sh`
- Create: `.github/release-notes/prompt.md`
- Create: `.github/release-notes/template.md`
- Modify: `.github/workflows/release-please.yml` (add the notes step to `postprocess`)

**Interfaces:**
- Consumes: `ANTHROPIC_API_KEY` (org secret), the `vX.Y.Z` GitHub release created by release-please.
- Produces: a `## ✨ What's New` section prepended to the release body. Non-fatal.

- [ ] **Step 1: Write `.github/scripts/enduserify_release_notes.sh`** (verbatim from closet-catalog; it is parametrized and repo-agnostic):

```bash
#!/usr/bin/env bash
set -euo pipefail

MARKER_BEGIN="<!-- whats-new:begin -->"
MARKER_END="<!-- whats-new:end -->"

strip_whats_new() {
  local body="$1"
  awk -v b="${MARKER_BEGIN}" -v e="${MARKER_END}" '
    { line=$0; sub(/\r$/,"",line) }
    line==b {skip=1; next}
    line==e {skip=0; next}
    skip!=1 {print}
  ' <<<"${body}"
}

compose_body() {
  local whats_new="$1" technical="$2"
  printf '%s\n## ✨ What'"'"'s New\n\n%s\n%s\n\n%s' \
    "${MARKER_BEGIN}" "${whats_new}" "${MARKER_END}" "${technical}"
}

generate_whats_new() {
  local technical="$1" prompt_file="$2" template_file="$3"
  local system user resp text
  system="$(cat "${prompt_file}")

Output template:
$(cat "${template_file}")"
  user="Technical release notes:
${technical}"

  resp="$(curl -sS https://api.anthropic.com/v1/messages \
    -H "x-api-key: ${ANTHROPIC_API_KEY}" \
    -H "anthropic-version: 2023-06-01" \
    -H "content-type: application/json" \
    --data "$(jq -n \
      --arg model "claude-opus-4-8" \
      --arg system "${system}" \
      --arg user "${user}" \
      '{model:$model, max_tokens:1024, output_config:{effort:"low"},
        system:$system, messages:[{role:"user", content:$user}]}')" )" || return 1

  text="$(jq -r '.content[]? | select(.type=="text") | .text' <<<"${resp}")"
  if [ -z "${text}" ] || [ "${text}" = "No user-facing changes." ]; then
    return 1
  fi
  printf '%s' "${text}"
}

main() {
  local tag="" repo=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --tag) tag="$2"; shift 2 ;;
      --repo) repo="$2"; shift 2 ;;
      *) echo "Unknown arg: $1" >&2; exit 2 ;;
    esac
  done
  test -n "${tag}" && test -n "${repo}" || { echo "Usage: --tag <vX.Y.Z> --repo <owner/repo>" >&2; exit 2; }
  : "${ANTHROPIC_API_KEY:?ANTHROPIC_API_KEY is required}"

  local here technical whats_new current new_body
  here="$(cd "$(dirname "$0")" && pwd)"
  current="$(gh release view "${tag}" --repo "${repo}" --json body -q .body)"
  technical="$(strip_whats_new "${current}")"

  if ! whats_new="$(generate_whats_new "${technical}" \
        "${here}/../release-notes/prompt.md" \
        "${here}/../release-notes/template.md")"; then
    echo "No user-facing summary generated; leaving release body unchanged." >&2
    exit 0
  fi

  new_body="$(compose_body "${whats_new}" "${technical}")"
  gh release edit "${tag}" --repo "${repo}" --notes "${new_body}"
  echo "Updated ${tag} release notes with a What's New section."
}

if [ "${ENDUSERIFY_LIB_ONLY:-0}" != "1" ]; then
  main "$@"
fi
```

- [ ] **Step 2: Write `.github/release-notes/prompt.md`** (re-pointed at agent-collab):

```markdown
You rewrite technical software release notes into a short, friendly "What's New"
section for the people who use agent-collab, a service for agent-to-agent
coordination with a browser UI, an HTTP API, and an MCP server.

Rules:
- Audience is the humans and agents who use agent-collab day to day, not the
  maintainers.
- Only describe changes a user notices: new capabilities, visible UI/API/MCP
  improvements, and fixes to problems they might have hit. Ignore internal
  refactors, dependency bumps, CI changes, tests, and chores.
- If nothing in the input is user-facing, output exactly: No user-facing changes.
- Never invent features that are not in the input.
- Keep it to at most 5 bullet points. Each bullet is one short sentence in plain
  language, present tense, describing the benefit to the user.
- Do not include a heading, preamble, version number, or sign-off — output only
  the bullet list (or the single "No user-facing changes." line).
- Follow the exact format shown in the output template.
```

- [ ] **Step 3: Write `.github/release-notes/template.md`:**

```markdown
- <one plain-language sentence describing a user-facing change>
- <one plain-language sentence describing a user-facing change>
```

- [ ] **Step 4: Add the notes step to `postprocess` in `.github/workflows/release-please.yml`** (after the alias step):

```yaml
      - name: Narrate a user-facing "What's New"
        continue-on-error: true
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          bash .github/scripts/enduserify_release_notes.sh \
            --tag "${{ needs.release-please.outputs.tag_name }}" \
            --repo "${{ github.repository }}"
```

- [ ] **Step 5: Validate** — `bash -n .github/scripts/enduserify_release_notes.sh`, `chmod +x` it, and re-run the Task 3 structural check plus: `python3 -c "import yaml; w=yaml.safe_load(open('.github/workflows/release-please.yml')); s=w['jobs']['postprocess']['steps']; assert any('enduserify' in x.get('run','') for x in s); print('notes step wired')"`

- [ ] **Step 6: Commit** — `git add .github/scripts/enduserify_release_notes.sh .github/release-notes/ .github/workflows/release-please.yml && git commit -m "ci: AI-narrated What's New on release (non-fatal)"`

---

## Verification (post-merge, manual)

After merging the CI/CD PR to `main` and confirming the release-bot secrets exist:

1. **CI gates:** open a throwaway PR with a conventional title; confirm all three `build-health` jobs + the title check run and pass. Confirm a non-conventional title fails the title check.
2. **Build-once:** merge a `feat:`/`fix:` PR; confirm `build-images` pushes `:sha-<commit>` + `:main` with a digest in the summary.
3. **Release PR:** confirm release-please opens a release PR **authored by the release bot** (so `build-health` runs on it), bumping `pyproject.toml` version + `CHANGELOG.md`. If the version doesn't bump, add an `extra-files`/`version-file` entry to the config (known release-please-python nuance) and re-run.
4. **Promotion:** merge the release PR; confirm a `vX.Y.Z` tag, the sha image aliased to `:vX.Y.Z` + `:latest` (identical digest, no rebuild), and a `## ✨ What's New` section on the GitHub release.
5. **Provenance:** `docker buildx imagetools inspect ghcr.io/made-i-t/agent-collab:vX.Y.Z` and `:sha-<commit>` resolve to the same digest.

## Why the tests are structural + manual

CI workflows are declarative; their real behavior (auth, cross-workflow triggers, registry pushes, release automation) can't run in a unit test. Each task's structural check guards the static traps (App-token vs GITHUB_TOKEN, sha+semver tags, release-type, notes wiring); the backend commands are locally validated (38 passed); full behavior is proven by the post-merge verification, once.

## Self-Review

- **Spec coverage:** build-health + pr-title-lint → Task 1; build-images → Task 2; release-please config/workflow/alias → Task 3; LLM notes → Task 4; manual GitHub setup + verification → Verification. Covered.
- **Placeholder scan:** complete YAML/JSON/bash inline; no TBDs. The one open runtime nuance (release-please-python version bump) is called out with its remedy in Verification step 3, not hidden.
- **Name consistency:** `RELEASE_BOT_APP_ID`/`RELEASE_BOT_PRIVATE_KEY`, `ghcr.io/made-i-t/agent-collab`, `sha-<commit>`, `automation` job/script names match spec and closet-catalog parallel.
