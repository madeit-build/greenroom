FROM node:22-slim AS frontend-builder

WORKDIR /app/src/frontend

COPY src/frontend/package.json src/frontend/package-lock.json /app/src/frontend/
RUN npm ci

COPY src/frontend /app/src/frontend
RUN npm run build

FROM python:3.12-slim AS builder

COPY --from=ghcr.io/astral-sh/uv:0.9.2 /uv /uvx /bin/

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PROJECT_ENVIRONMENT=/app/.venv

WORKDIR /app

COPY pyproject.toml uv.lock README.md /app/
# Only the Python package: src/ also holds the frontend, the MCP server, and
# scripts, none of which belong in the backend's build or the runtime image.
COPY src/agent_collab /app/src/agent_collab
COPY src/frontend/package.json /app/src/frontend/package.json

# --frozen, not --locked: install exactly what uv.lock says without asserting it
# matches pyproject.toml. A release commit bumps pyproject's version, and the
# strict check turned that metadata skew into an unbuildable release tree
# (v0.2.0). CI + release-please extra-files keep the lock honest; the image
# build should never brick on the version technicality.
RUN uv sync --frozen --no-dev

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8060 \
    PATH=/app/.venv/bin:$PATH

WORKDIR /app

COPY --from=builder /app/.venv /app/.venv
COPY src/agent_collab /app/src/agent_collab
# main.py resolves the frontend as src/frontend/dist relative to src/, so the
# image mirrors the repo layout.
COPY --from=frontend-builder /app/src/frontend/dist /app/src/frontend/dist
COPY README.md /app/README.md

EXPOSE 8060

CMD ["python", "-m", "uvicorn", "agent_collab.main:app", "--host", "0.0.0.0", "--port", "8060"]
