// Ported verbatim from the Vue app's `useAgentCollabWorkspace.ts` composable —
// shared, framework-agnostic display formatting used across the seams.

export function defaultAvatarForAgent(name: string): string {
  const normalized = name.trim().toLowerCase();
  return normalized ? normalized.slice(0, 2).toUpperCase() : "•";
}

export function relativeTime(dateString: string | null): string {
  if (!dateString) return "";
  const delta = Date.now() - new Date(dateString).getTime();
  const minutes = Math.max(0, Math.floor(delta / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
