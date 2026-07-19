import os
from pathlib import Path

APP_NAME = os.getenv("AGENT_COLLAB_APP_NAME", "agent-collab")
DB_PATH = Path(os.getenv("AGENT_COLLAB_DB_PATH", "./data/agent-collab.sqlite3"))
AUTH_TOKEN = os.getenv("AGENT_COLLAB_AUTH_TOKEN") or None
DATABASE_URL = os.getenv("AGENT_COLLAB_DATABASE_URL")
DEFAULT_AGENT_NAME = os.getenv("AGENT_COLLAB_DEFAULT_AGENT_NAME", "agent")
PRESENCE_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_PRESENCE_TTL_SECONDS", "45"))
DELIVERY_CLAIM_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_DELIVERY_CLAIM_TTL_SECONDS", "60"))
