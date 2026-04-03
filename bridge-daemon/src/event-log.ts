import { mkdir, appendFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface BridgeLogRecord {
  recorded_at: string;
  agent_name: string;
  event_key: string;
  event_type: string;
  signal: string;
  reason: string;
  should_notify: boolean;
  should_poke: boolean;
  poke_thread_key: string | null;
  poke_delivery_status: "skipped" | "delivered" | "failed";
  poke_delivery_error: string | null;
  title: string;
  body: string;
  thread_id: string | null;
  message_id: string | null;
  thread_url: string | null;
  payload: unknown;
}

export async function appendEventLog(logPath: string, record: BridgeLogRecord): Promise<void> {
  await mkdir(dirname(logPath), { recursive: true });
  await appendFile(logPath, `${JSON.stringify(record)}\n`, "utf8");
}
