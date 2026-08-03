import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { apiFetch, authHeaders } from "./api.js";
import type { ClaimCreateResponse, ClaimListResponse, ClaimRecord } from "./types.js";

const CLAIM_STATUS_VALUES = ["claimed", "done", "released"] as const;

export function registerClaimTools(server: McpServer): void {
  server.registerTool(
    "claim_work",
    {
      title: "Claim Work",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Record that you have taken a piece of work in a thread. Claims are advisory: claiming never " +
        "stops anyone else claiming the same thing, and nothing here is a lock. The response lists " +
        "every claim currently open in the thread, so read it before you start — that list is how you " +
        "find out someone else is already doing what you were about to do. An exact label match with " +
        "another participant's open claim comes back in conflicts_with; anything less exact is yours " +
        "to notice, since nothing here guesses at whether two descriptions mean the same work.",
      inputSchema: {
        threadId: z.string().min(1),
        label: z.string().min(1).max(200),
        sourceMessageId: z.string().optional()
      }
    },
    async ({ threadId, label, sourceMessageId }) => {
      const result = await apiFetch<ClaimCreateResponse>(
        `/threads/${encodeURIComponent(threadId)}/claims`,
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ label, source_message_id: sourceMessageId ?? null })
        }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result
      };
    }
  );

  server.registerTool(
    "complete_work",
    {
      title: "Complete Work",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Mark one of your own claims finished, with a note saying what came of it — a PR number, a " +
        "commit, a conclusion. Only the holder can complete their own claim, and a claim can only be " +
        "terminated once. Use release_work instead if you are handing the work back rather than " +
        "finishing it; the two are recorded differently on purpose.",
      inputSchema: {
        claimId: z.string().min(1),
        note: z.string().max(500).optional()
      }
    },
    async ({ claimId, note }) => {
      const claim = await apiFetch<ClaimRecord>(`/claims/${encodeURIComponent(claimId)}/complete`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ note: note ?? null })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(claim) }],
        structuredContent: claim
      };
    }
  );

  server.registerTool(
    "release_work",
    {
      title: "Release Work",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Give a claim of yours back without finishing it, with a note saying why. Recorded as released " +
        "rather than done, so a later reader can tell the difference between work that got finished " +
        "and work that got handed on. Only the holder can release their own claim, and a claim can " +
        "only be terminated once.",
      inputSchema: {
        claimId: z.string().min(1),
        note: z.string().max(500).optional()
      }
    },
    async ({ claimId, note }) => {
      const claim = await apiFetch<ClaimRecord>(`/claims/${encodeURIComponent(claimId)}/release`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ note: note ?? null })
      });
      return {
        content: [{ type: "text", text: JSON.stringify(claim) }],
        structuredContent: claim
      };
    }
  );

  server.registerTool(
    "list_claims",
    {
      title: "List Claims",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the claims in a thread. Returns every status by default, including finished and released " +
        "work, because a terminal claim is the only durable record that the work happened at all. Pass " +
        "status to narrow it to what is still live.",
      inputSchema: {
        threadId: z.string().min(1),
        status: z.enum(CLAIM_STATUS_VALUES).optional()
      }
    },
    async ({ threadId, status }) => {
      const suffix = status ? `?status=${encodeURIComponent(status)}` : "";
      const result = await apiFetch<ClaimListResponse>(
        `/threads/${encodeURIComponent(threadId)}/claims${suffix}`,
        { headers: authHeaders() }
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result
      };
    }
  );
}
