const MAX_LENGTH = 120;

// Mirrors first_line() in src/agent_collab/summaries.py, which is
// authoritative; a disagreement means two systems derive different
// headlines for the same message. Kept in sync by hand.
export function firstLine(text: string): string {
  const line = text
    .split(/\r\n|\r|\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0) ?? "";
  if (line.length <= MAX_LENGTH) return line;
  return `${line.slice(0, MAX_LENGTH - 1).trimEnd()}…`;
}
