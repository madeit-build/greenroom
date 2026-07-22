FROM node:22-slim AS frontend-builder

WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json /app/frontend/
RUN npm ci

COPY frontend /app/frontend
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
COPY src /app/src
COPY frontend/package.json /app/frontend/package.json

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
COPY src /app/src
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist
COPY README.md /app/README.md

EXPOSE 8060

CMD ["python", "-m", "uvicorn", "agent_collab.main:app", "--host", "0.0.0.0", "--port", "8060"]
