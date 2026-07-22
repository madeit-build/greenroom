#!/usr/bin/env bash
set -euo pipefail

MARKER_BEGIN="<!-- whats-new:begin -->"
MARKER_END="<!-- whats-new:end -->"

# Idempotency: a re-run must replace the prior section, not append a second one.
strip_whats_new() {
  local body="$1"
  awk -v b="${MARKER_BEGIN}" -v e="${MARKER_END}" '
    { line=$0; sub(/\r$/,"",line) }
    line==b {skip=1; next}
    line==e {skip=0; next}
    skip!=1 {print}
  ' <<<"${body}"
}

# Compose a new body: fresh What's New section, then the technical notes.
compose_body() {
  local whats_new="$1" technical="$2"
  printf '%s\n## ✨ What'"'"'s New\n\n%s\n%s\n\n%s' \
    "${MARKER_BEGIN}" "${whats_new}" "${MARKER_END}" "${technical}"
}

# Ask Claude to rewrite technical notes into a user-facing section. Non-fatal on
# any failure: prints nothing and returns 1 so the caller can skip the edit
# without failing the release.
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

# Allow a test harness to source only the functions.
if [ "${ENDUSERIFY_LIB_ONLY:-0}" != "1" ]; then
  main "$@"
fi
