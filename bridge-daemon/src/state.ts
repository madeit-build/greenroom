import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface BridgeStateSnapshot {
  agent_name: string;
  status: "connecting" | "connected" | "disconnected" | "error";
  websocket_url: string;
  app_base_url: string;
  event_log_path: string;
  config_path: string;
  state_path: string;
  notify_mode: string;
  poke_mode: string;
  notification_cooldown_ms: number;
  poke_cooldown_ms: number;
  direct_mention_names: string[];
  last_seen_at: string;
  last_event_at: string | null;
  last_event_type: string | null;
  last_signal: string | null;
  last_reason: string | null;
  last_title: string | null;
  last_poke_delivery_status: string | null;
  last_thread_url: string | null;
  error: string | null;
}

export async function writeStateSnapshot(path: string, snapshot: BridgeStateSnapshot): Promise<void> {
  const dir = dirname(path);
  const tempPath = join(
    dir,
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  await mkdir(dir, { recursive: true });
  await writeFile(tempPath, JSON.stringify(snapshot, null, 2), "utf8");
  await rename(tempPath, path);
}
