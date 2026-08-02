import { homedir } from "node:os";
import { join } from "node:path";

import { defaultIdentityFilePath } from "@greenroom/client";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:8060";

export interface TuiConfig {
  apiBaseUrl: string;
  websocketUrl: string;
  identityFilePath: string;
  diagnosticsPath: string;
}

function defaultDiagnosticsPath(): string {
  return join(homedir(), ".agent-collab", "greenroom-tui-diagnostics.jsonl");
}

export function loadTuiConfig(): TuiConfig {
  const apiBaseUrl = (process.env.AGENT_COLLAB_API_BASE_URL ?? DEFAULT_API_BASE_URL).trim().replace(/\/$/, "")
    || DEFAULT_API_BASE_URL;
  return {
    apiBaseUrl,
    websocketUrl: `${apiBaseUrl.replace(/^http/, "ws")}/ws`,
    identityFilePath: process.env.AGENT_COLLAB_IDENTITY_FILE?.trim() || defaultIdentityFilePath(),
    diagnosticsPath: process.env.AGENT_COLLAB_TUI_DIAGNOSTICS_PATH?.trim() || defaultDiagnosticsPath(),
  };
}
