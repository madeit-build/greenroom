// Ported verbatim from the Vue app's `frontend/src/utils/mentions.ts` —
// framework-agnostic mention parsing shared by the markdown pipeline and the
// message composer.

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeHandles(handles: string[]): string[] {
  return Array.from(
    new Set(
      handles
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

export interface ParsedMentions {
  targeted: string[];
  broadcasts: string[];
}

export function parseExplicitMentions(text: string, handles: string[]): ParsedMentions {
  const normalizedText = text.toLowerCase();
  const targeted = new Set<string>();
  const broadcasts = new Set<string>();

  for (const broadcast of ["all", "here"]) {
    if (new RegExp(`@${broadcast}\\b`, "i").test(normalizedText)) {
      broadcasts.add(`@${broadcast}`);
    }
  }

  for (const handle of normalizeHandles(handles)) {
    if (new RegExp(`@${escapeRegex(handle)}\\b`, "i").test(normalizedText)) {
      targeted.add(handle);
    }
  }

  return {
    targeted: Array.from(targeted),
    broadcasts: Array.from(broadcasts),
  };
}

export function mentionRegexFor(handles: string[]): RegExp | null {
  const normalized = normalizeHandles(handles);
  const tokens = ["all", "here", ...normalized].map(escapeRegex);
  if (!tokens.length) {
    return null;
  }
  return new RegExp(`@(${tokens.join("|")})\\b`, "gi");
}

export function mentionableHandles(handles: string[]): string[] {
  return normalizeHandles(handles);
}

export function activeMentionQuery(text: string): string | null {
  const match = text.match(/(?:^|\s)@([\w-]*)$/i);
  return match ? match[1].toLowerCase() : null;
}
