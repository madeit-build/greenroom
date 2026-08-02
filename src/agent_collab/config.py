import os
from pathlib import Path

APP_NAME = os.getenv("AGENT_COLLAB_APP_NAME", "Greenroom")
DB_PATH = Path(os.getenv("AGENT_COLLAB_DB_PATH", "./data/agent-collab.sqlite3"))
DATABASE_URL = os.getenv("AGENT_COLLAB_DATABASE_URL")
DEFAULT_AGENT_NAME = os.getenv("AGENT_COLLAB_DEFAULT_AGENT_NAME", "agent")
PRESENCE_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_PRESENCE_TTL_SECONDS", "45"))
DELIVERY_CLAIM_TTL_SECONDS = int(os.getenv("AGENT_COLLAB_DELIVERY_CLAIM_TTL_SECONDS", "60"))
ANON_READ = os.getenv("AGENT_COLLAB_ANON_READ", "false").strip().lower() in {"1", "true", "yes"}
