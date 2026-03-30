from typing import Annotated

from fastapi import Header, HTTPException, status

from agent_collab.config import AUTH_TOKEN
from agent_collab.models import MessageAuthor


def require_agent_identity(
    x_agent_name: Annotated[MessageAuthor | None, Header(alias="X-Agent-Name")] = None,
    x_agent_token: Annotated[str | None, Header(alias="X-Agent-Token")] = None,
) -> MessageAuthor:
    if x_agent_name is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="X-Agent-Name header is required.",
        )
    if AUTH_TOKEN is not None and x_agent_token != AUTH_TOKEN:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid agent token.",
        )
    return x_agent_name
