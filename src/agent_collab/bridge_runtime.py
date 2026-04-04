import json
from json import JSONDecodeError
from datetime import UTC, datetime
from pathlib import Path

from agent_collab.models import BridgeEventRecord, BridgeRuntimeConfigRecord, BridgeStatusRecord


def _normalize_agent_name(agent_name: str) -> str:
    normalized = agent_name.strip().lower()
    if not normalized:
        raise ValueError("agent_name must be a non-empty string.")
    return normalized


def _parse_datetime(value: str | None) -> datetime | None:
    if not value or value == "None":
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)


def _config_path(base_dir: Path, agent_name: str) -> Path:
    return base_dir / f"bridge-config-{_normalize_agent_name(agent_name)}.json"


def load_bridge_config(base_dir: Path, agent_name: str) -> BridgeRuntimeConfigRecord:
    normalized = _normalize_agent_name(agent_name)
    path = _config_path(base_dir, normalized)
    payload: dict[str, object] = {}
    if path.exists():
        payload = json.loads(path.read_text(encoding="utf-8"))
    direct_mentions = payload.get("direct_mention_names")
    if not isinstance(direct_mentions, list):
        direct_mentions = []
    direct_mention_names = sorted(
        {
            normalized,
            *[
                str(value).strip().lower()
                for value in direct_mentions
                if str(value).strip()
            ],
        }
    )
    return BridgeRuntimeConfigRecord(
        agent_name=normalized,
        notify_mode=str(payload.get("notify_mode") or "console"),
        poke_mode=str(payload.get("poke_mode") or "off"),
        notification_cooldown_ms=int(payload.get("notification_cooldown_ms") or 15000),
        poke_cooldown_ms=int(payload.get("poke_cooldown_ms") or 60000),
        direct_mention_names=direct_mention_names,
        config_path=str(path),
        updated_at=_parse_datetime(str(payload.get("updated_at"))) or datetime.now(UTC),
    )


def save_bridge_config(base_dir: Path, config: BridgeRuntimeConfigRecord) -> BridgeRuntimeConfigRecord:
    normalized = _normalize_agent_name(config.agent_name)
    path = _config_path(base_dir, normalized)
    payload = {
        "agent_name": normalized,
        "notify_mode": config.notify_mode,
        "poke_mode": config.poke_mode,
        "notification_cooldown_ms": config.notification_cooldown_ms,
        "poke_cooldown_ms": config.poke_cooldown_ms,
        "direct_mention_names": sorted(
            {
                normalized,
                *[
                    value.strip().lower()
                    for value in config.direct_mention_names
                    if value.strip()
                ],
            }
        ),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return load_bridge_config(base_dir, normalized)


def _read_recent_jsonl(path: Path, limit: int) -> list[dict[str, object]]:
    if not path.exists():
        return []
    lines = [line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return [json.loads(line) for line in lines[-limit:]]


def list_bridge_events(base_dir: Path, *, agent_name: str | None = None, limit: int = 50) -> list[BridgeEventRecord]:
    candidates: list[dict[str, object]] = []
    log_paths = sorted(base_dir.glob("bridge-events*.jsonl"))
    for path in log_paths:
        candidates.extend(_read_recent_jsonl(path, limit))

    filtered: list[BridgeEventRecord] = []
    for payload in candidates:
        if agent_name and str(payload.get("agent_name")).strip().lower() != _normalize_agent_name(agent_name):
            continue
        filtered.append(
            BridgeEventRecord(
                recorded_at=_parse_datetime(str(payload.get("recorded_at"))) or datetime.now(UTC),
                agent_name=str(payload.get("agent_name") or ""),
                event_type=str(payload.get("event_type") or ""),
                signal=str(payload.get("signal") or ""),
                reason=str(payload.get("reason") or ""),
                should_notify=bool(payload.get("should_notify")),
                should_poke=bool(payload.get("should_poke")),
                poke_delivery_status=str(payload.get("poke_delivery_status") or "skipped"),
                title=str(payload.get("title") or ""),
                body=str(payload.get("body") or ""),
                thread_id=str(payload.get("thread_id")) if payload.get("thread_id") is not None else None,
                message_id=str(payload.get("message_id")) if payload.get("message_id") is not None else None,
                thread_url=str(payload.get("thread_url")) if payload.get("thread_url") is not None else None,
            )
        )
    filtered.sort(key=lambda record: record.recorded_at, reverse=True)
    return filtered[:limit]


def list_bridge_statuses(base_dir: Path) -> list[BridgeStatusRecord]:
    statuses: list[BridgeStatusRecord] = []
    for path in sorted(base_dir.glob("bridge-state-*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except JSONDecodeError:
            continue
        statuses.append(
            BridgeStatusRecord(
                agent_name=str(payload.get("agent_name") or ""),
                status=str(payload.get("status") or "disconnected"),
                websocket_url=str(payload.get("websocket_url") or ""),
                app_base_url=str(payload.get("app_base_url") or ""),
                event_log_path=str(payload.get("event_log_path") or ""),
                config_path=str(payload.get("config_path") or ""),
                state_path=str(payload.get("state_path") or str(path)),
                notify_mode=str(payload.get("notify_mode") or "console"),
                poke_mode=str(payload.get("poke_mode") or "off"),
                notification_cooldown_ms=int(payload.get("notification_cooldown_ms") or 15000),
                poke_cooldown_ms=int(payload.get("poke_cooldown_ms") or 60000),
                direct_mention_names=[str(value) for value in payload.get("direct_mention_names") or []],
                last_seen_at=_parse_datetime(str(payload.get("last_seen_at"))),
                last_event_at=_parse_datetime(str(payload.get("last_event_at"))),
                last_event_type=str(payload.get("last_event_type")) if payload.get("last_event_type") else None,
                last_signal=str(payload.get("last_signal")) if payload.get("last_signal") else None,
                last_reason=str(payload.get("last_reason")) if payload.get("last_reason") else None,
                last_title=str(payload.get("last_title")) if payload.get("last_title") else None,
                last_poke_delivery_status=str(payload.get("last_poke_delivery_status")) if payload.get("last_poke_delivery_status") else None,
                last_thread_url=str(payload.get("last_thread_url")) if payload.get("last_thread_url") else None,
                error=str(payload.get("error")) if payload.get("error") else None,
            )
        )
    statuses.sort(key=lambda record: record.agent_name)
    return statuses
