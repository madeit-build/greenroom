from typing import Annotated

from fastapi import Header, HTTPException, status

from agent_collab.config import AUTH_TOKEN
def require_identity_handle(
    x_identity_handle: Annotated[str | None, Header(alias="X-Identity-Handle")] = None,
    x_agent_token: Annotated[str | None, Header(alias="X-Agent-Token")] = None,
) -> str:
    if x_identity_handle is None or not x_identity_handle.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="X-Identity-Handle header is required.",
        )
    if AUTH_TOKEN is not None and x_agent_token != AUTH_TOKEN:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid agent token.",
        )
    return x_identity_handle.strip()
