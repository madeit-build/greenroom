# Design: CI/CD for agent-collab (test, release-please, image publish)

Date: 2026-07-21
Status: Approved (pending spec review)

## Context

agent-collab has no CI. Every check is run by hand and the deployed image is
built and pushed manually, then the box's `collab.nix` digest pin is bumped by
hand ("bump deliberately after pushing a new image"). This adds automated
testing on every PR, an automated release flow, and a published, provenance-
tagged image, so shipping a build stops being a manual ritual.

The pattern is lifted directly from `closet-catalog` (a sibling Made I.T. repo
that already runs it in production): conventional-commit PRs, a `release-please`
bot that maintains a release PR and cuts `vX.Y.Z` tags, a **build-once-promote**
image flow, and an AI-narrated "What's New" on each release. This design adapts
that pattern to agent-collab's simpler shape, one image, no deploy environments,
and drops closet-catalog's multi-env/migration machinery.

This is **Piece 1** of a three-piece arc scoped in the box.provisioning idea-7
work. Piece 1 (here) is agent-collab's own CI/CD: does the app produce a good,
published artifact? **Piece 2** (box.provisioning, fast follow) is the box
*adopting* that artifact, bumping `collab.nix`'s digest via a VM-gated PR.
**Piece 3** (box.provisioning) is the weekly third-party container-digest sweep.
Pieces 2 and 3 are out of scope here; this repo's job ends at "a tagged image
exists in ghcr."

### Verified state before changes

- **Three components.** Python FastAPI backend + MCP (`src/agent_collab`, uv,
  hatchling, version in `pyproject.toml`); a shadcn/Vite/React frontend
  (`frontend/`, built into the image); a TypeScript `bridge-daemon/` (its own
  package, **not** in the Docker image).
- **Tests run on SQLite.** `tests/` uses `tmp_path/agent-collab.sqlite3`; no
  Postgres, no service container needed for the backend test job. Production uses
  Postgres, tests use SQLite.
- **The Dockerfile already builds the shippable image** (multi-stage: frontend
  build -> uv venv -> slim python runtime), producing `agent-collab` served on
  `8060`. It does not include the bridge-daemon.
- **The image target is `ghcr.io/made-i-t/agent-collab`**, pinned by digest in
  box.provisioning `collab.nix`.
- **No conventional-commit norm exists yet.** release-please requires it; see
  Decisions.

## Goal

On every PR, run the three components' checks. On every push to `main`, build one
immutable `sha-<commit>` image and let `release-please` maintain a release PR.
Merging that release PR cuts a `vX.Y.Z` tag, promotes (aliases) the already-built
image to `:vX.Y.Z` + `:latest`, and narrates a "What's New". No rebuild at
release; the released bytes are exactly the bytes CI validated.

## Architecture

```
conventional-commit PR
  └─ build-health (3 parallel jobs)  +  pr-title-lint     ── required checks
        └─ squash-merge to main (PR title becomes the commit subject)
              ├─ build-images:   push :sha-<commit> + :main   (build once)
              └─ release-please:  maintain the release PR (version + changelog)
                    └─ merge release PR ─► tag vX.Y.Z
                          ├─ alias sha image ─► :vX.Y.Z + :latest   (no rebuild)
                          └─ narrate "What's New" onto the GitHub release
                                └─ (Piece 2, box.provisioning: adopt digest, VM-gated)
```

## Decisions locked during brainstorming

- **GitHub-hosted runners (`ubuntu-latest`).** Docker buildx is turnkey and
  there is no box dependency for the app's own CI. Self-hosted `box-ci` was
  considered and deferred; agent-collab's pipeline should not require the box to
  be up.

- **Release-tagged CD via `release-please`, not continuous-on-merge.** The
  deliberate "cut a release" gate lives in the release PR; the box's separate
  "run it" gate lives downstream in Piece 2. Conventional commits drive the
  version bump and changelog.

- **Build-once-promote.** The image is built exactly once per shipping commit,
  tagged `sha-<commit>` (immutable) + `main`. Release does not rebuild; it
  aliases the sha image to the semver tag with `docker buildx imagetools create`
  (a registry-side retag). `vX.Y.Z` is therefore provably the same bytes CI ran.

- **One image, not a matrix.** The Dockerfile produces a single artifact. The
  `bridge-daemon` is CI-tested (build + test) but not imaged, it is not part of
  what the box runs.

- **`release-type: python`.** The app version lives in `pyproject.toml`;
  release-please bumps it and maintains `CHANGELOG.md`. Single release package
  (`.`); the frontend/bridge package versions are not release-managed.

- **AI "What's New" release notes, included.** closet-catalog's tested
  `enduserify_release_notes.sh` (one `curl` to the Anthropic API, idempotent via
  HTML markers, non-fatal on failure) is copied and its prompt re-pointed at
  agent-collab. `ANTHROPIC_API_KEY` is already an org secret. The notes are for
  us; a failure never blocks a release (`continue-on-error`).

- **Two tokens, two reasons** (as in closet-catalog):
  - **Image push + alias** uses the plain `GITHUB_TOKEN` (same-org
    `packages: write`). No App needed.
  - **The release PR** is authored by a **GitHub App** token, referenced as
    `RELEASE_BOT_APP_ID` / `RELEASE_BOT_PRIVATE_KEY` secrets. A
    `GITHUB_TOKEN`-authored PR is held behind `action_required` and cannot
    trigger the required checks, blocking every automated release. The workflow
    is agnostic to which App backs those secrets (a dedicated release-bot,
    recommended; or the existing box-ci App).

- **Conventional commits become the norm.** `pr-title-lint` enforces a
  conventional PR title on every PR; squash-merge makes that title the commit
  subject release-please parses. This is a new repo convention introduced by this
  design.

- **Clean copy over premature abstraction.** Workflows, job names, and script
  names mirror closet-catalog's so a future third consumer can be lifted into a
  reusable workflow from two real copies. No shared/reusable-workflow extraction
  now (rule of three).

## Files

| File | Role | Trigger |
|------|------|---------|
| `.github/workflows/build-health.yml` | 3 parallel jobs: **backend** (`uv sync --frozen` + `uv run pytest`), **frontend** (`npm ci` + `npm test` + `npm run build`), **bridge-daemon** (`npm ci` + `npm run build` + `npm test`) | PR + push main |
| `.github/workflows/pr-title-lint.yml` | conventional PR title (`amannn/action-semantic-pull-request`) | PR |
| `.github/workflows/build-images.yml` | build + push `:sha-<commit>` + `:main`, buildx + gha cache | push main (paths-ignore docs/config) |
| `.github/workflows/release-please.yml` | release PR (App token); on release: alias sha -> `:vX.Y.Z` + `:latest`, then narrate What's New | push main |
| `release-please-config.json`, `.release-please-manifest.json` | `release-type: python`, package `agent-collab`, starts at current `pyproject.toml` version | — |
| `.github/scripts/alias_release_images.sh` | `imagetools create` sha -> semver + latest (single image, waits for the concurrent build) | — |
| `.github/scripts/enduserify_release_notes.sh` | copied verbatim (parametrized by `--tag`/`--repo`) | — |
| `.github/release-notes/prompt.md`, `template.md` | re-pointed at agent-collab ("agent-to-agent coordination, web UI + MCP") | — |

## Out of scope

- **Piece 2 / Piece 3** (box adoption, third-party sweep), box.provisioning.
- **Deploy environments, migrations, prod/dev promotion**, agent-collab has none;
  the box is the deploy target, reached via Piece 2.
- **Reusable/shared GitHub Actions extraction**, deferred until a third consumer
  exists (see Decisions).
- **New linters/type-checkers** (ruff, mypy). CI runs what exists: pytest, vitest,
  and `tsc` (via the frontend/bridge builds). Adding linters is a later opt-in.

## Manual GitHub setup (one time, owner-only)

1. **Release-bot App.** A GitHub App with `contents: write` + `pull requests:
   write`, installed on `Made-I-T/agent-collab`. Add its id/key as repo Actions
   secrets `RELEASE_BOT_APP_ID` and `RELEASE_BOT_PRIVATE_KEY` (or point those at
   the existing box-ci App).
2. **Branch protection.** After the first runs, add `build-health`'s jobs and the
   PR-title check as required status checks on `main`.
3. `ANTHROPIC_API_KEY` is already an org secret, no action.

## Verification

- **CI gates:** open a throwaway conventional-title PR; confirm all three
  `build-health` jobs and the title check run and pass, and that a non-conventional
  title fails the title check.
- **Build-once:** merge to main; confirm `:sha-<commit>` + `:main` appear in ghcr
  with a digest in the job summary.
- **Release:** confirm release-please opens a release PR (authored by the App, so
  the checks run on it); merge it; confirm a `vX.Y.Z` tag, the sha image aliased
  to `:vX.Y.Z` + `:latest` (same digest, no rebuild), and a "What's New" section
  on the GitHub release.
- **Provenance:** confirm `:vX.Y.Z` and `:sha-<commit>` resolve to the identical
  digest.

## Risks and notes

- **First release bootstraps from the current version.** `.release-please-manifest.json`
  seeds the starting version from `pyproject.toml`; the first release PR reflects
  commits since the last tag (or repo start).
- **Conventional-commit adoption is a behavior change.** PRs now need a
  conventional title. `pr-title-lint` makes this fail-fast rather than a
  surprise at release time.
- **The App-token trap** (a `GITHUB_TOKEN` PR not triggering checks) is the one
  correctness property that silently breaks the whole loop; it is called out in
  the release-please workflow and mirrored from closet-catalog's hard-won note.
- **Release notes are best-effort.** A narration failure is `continue-on-error`
  and leaves the technical notes intact; it never blocks a release.
