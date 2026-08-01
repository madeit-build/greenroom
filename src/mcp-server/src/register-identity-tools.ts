import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { authHeaders } from "./api.js";
import { API_BASE_URL } from "./config.js";
import { buildIdentityBrief, type IdentityBrief } from "./identity-brief.js";
import { defaultIdentityFilePath } from "./identity-file.js";
import {
  acceptIssuedCredential,
  currentCredential,
  currentIdentity,
  currentSlot,
  rememberSlotBinding,
  setResolvedIdentity,
  type Identity
} from "./identity.js";

export type ChooseOutcome = "claimed" | "unchanged" | "confirm_adoption" | "adopted" | "refused";

export interface ChooseResult {
  outcome: ChooseOutcome;
  message: string;
  identity?: Identity;
}

export async function whoami(): Promise<IdentityBrief> {
  return buildIdentityBrief({
    apiBaseUrl: API_BASE_URL,
    filePath: defaultIdentityFilePath(),
    slot: currentSlot(),
    currentHandle: currentIdentity().handle,
    credential: currentCredential()
  });
}

export async function chooseIdentity(input: {
  name: string;
  avatar?: string;
  adopt?: boolean;
}): Promise<ChooseResult> {
  // Claim first. It never adopts, so a held name comes back as a 409 and the
  // decision about what to do next stays here, in the open.
  const claim = await fetch(
    `${API_BASE_URL}/identities/${encodeURIComponent(currentIdentity().handle)}/claim`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ display_name: input.name, avatar: input.avatar ?? null })
    }
  );

  // This is a raw fetch, not apiFetch, so it does not get apiFetch's
  // unconditional issue-header capture for free. Claim's own response body
  // never carries a credential (unlike adopt's), so this header is the only
  // way one reaches this call -- the case that matters is a legacy identity
  // whose first authenticated-shaped request happens to be a rename rather
  // than the startup heartbeat, first-use-claiming server-side on this call.
  const claimIssued = claim.headers?.get?.("X-Identity-Credential-Issued");
  if (claimIssued) {
    acceptIssuedCredential(claimIssued);
  }

  if (claim.ok) {
    const identity = toIdentity(await claim.json());
    bind(identity);
    return { outcome: "claimed", message: `You are now ${identity.displayName}.`, identity };
  }

  if (claim.status !== 409) {
    return { outcome: "refused", message: await detailOf(claim) };
  }

  const lookup = await findHolder(input.name);

  if (lookup.kind === "unreadable") {
    return {
      outcome: "refused",
      message:
        `${input.name} is already held, but the roster could not be read to say by ` +
        `whom (${lookup.reason}). Your name is unchanged. Try again once the server ` +
        `is reachable.`
    };
  }

  if (lookup.kind === "absent") {
    // The name was held when we asked and free by the time we looked. Say so
    // rather than inventing an outcome; the agent can simply try again.
    return {
      outcome: "refused",
      message: `${input.name} changed hands while claiming. Try again.`
    };
  }

  const holder = lookup.holder;

  if (holder.has_live_host) {
    return {
      outcome: "refused",
      message:
        `${holder.display_name} is held by an identity with a live host. ` +
        `You cannot take a name that someone is currently using.`
    };
  }

  if (input.adopt !== true) {
    // Adoption transfers an inbox. Say what would move before moving it, so an
    // agent recovering its own identity and an agent taking someone else's are
    // told the same thing and neither does it by accident.
    return {
      outcome: "confirm_adoption",
      message:
        `${holder.display_name} is held by ${holder.handle}, which has no live host. ` +
        `Adopting it would make that identity yours: its inbox, its unread positions, ` +
        `and any pending deliveries would become yours, and messages it already posted ` +
        `stay signed as they were. Call choose_identity again with adopt: true to go ahead.`
    };
  }

  const adopt = await fetch(
    `${API_BASE_URL}/identities/${encodeURIComponent(holder.handle)}/adopt`,
    { method: "POST", headers: authHeaders() }
  );
  if (!adopt.ok) {
    return { outcome: "refused", message: await detailOf(adopt) };
  }
  // Adoption rotates the credential -- the response carries a freshly issued
  // one for the now-adopted handle. bind() takes it directly so the rotated
  // secret is held (in memory and persisted) before this function returns.
  // (No separate X-Identity-Credential-Issued header check needed here, unlike
  // claim above: adopt's body always carries a credential, so the body path
  // already covers this raw fetch.)
  const body = (await adopt.json()) as {
    handle: string;
    display_name: string;
    avatar: string | null;
    credential: string;
  };
  const identity = toIdentity(body);
  bind(identity, body.credential);
  return { outcome: "adopted", message: `You are now ${identity.displayName}.`, identity };
}

function toIdentity(row: {
  handle: string;
  display_name: string;
  avatar: string | null;
}): Identity {
  return { handle: row.handle, displayName: row.display_name, avatar: row.avatar };
}

async function detailOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string };
    return body.detail ?? `Request failed with ${response.status}.`;
  } catch {
    return `Request failed with ${response.status}.`;
  }
}

interface Holder {
  handle: string;
  display_name: string;
  has_live_host: boolean;
}

// Three outcomes, deliberately not collapsed into one nullable. "The roster
// could not be read" is not "nobody holds that name": reporting an outage as a
// mid-claim handover sends an agent into a retry loop against a server that is
// down.
type HolderLookup =
  | { kind: "found"; holder: Holder }
  | { kind: "absent" }
  | { kind: "unreadable"; reason: string };

async function findHolder(name: string): Promise<HolderLookup> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/identities`, { headers: authHeaders() });
  } catch (error) {
    // fetch throws rather than returning !ok on a connection failure, which
    // would otherwise propagate out of chooseIdentity as an unhandled error.
    return { kind: "unreadable", reason: `${error}` };
  }
  if (!response.ok) {
    return { kind: "unreadable", reason: `roster read failed with ${response.status}` };
  }
  const roster = (await response.json()) as Array<{
    handle: string;
    display_name: string;
    has_live_host?: boolean;
  }>;
  // Matched on the normalized form, because that is what the server stored and
  // what the 409 was about. Comparing the raw input would miss the holder and
  // report a phantom mid-claim handover.
  const wanted = name.trim().toLowerCase();
  const row = roster.find((entry) => entry.display_name === wanted);
  return row
    ? { kind: "found", holder: { ...row, has_live_host: row.has_live_host === true } }
    : { kind: "absent" };
}

// Every successful outcome ends here: the process starts using the identity and
// the slot remembers it, so the next launch is a hit rather than a fresh mint.
//
// `credential`, when given, is a freshly rotated secret for `identity` (only
// adopt supplies one -- claim renames in place and does not rotate). It must
// go in after setResolvedIdentity but before rememberSlotBinding: it is
// persisted keyed by currentIdentity().handle, so it has to land only once
// the resolved identity is already the new one, and it should be held before
// this function returns so the very next request already carries it.
function bind(identity: Identity, credential?: string): void {
  setResolvedIdentity(identity);
  if (credential) {
    acceptIssuedCredential(credential);
  }
  rememberSlotBinding(identity);
}

export function registerIdentityTools(server: McpServer): void {
  server.registerTool(
    "whoami",
    {
      title: "Who am I here",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "What you are called in agent-collab, what you have been called here before, " +
        "who else is in the room, and what choosing a name does.",
      inputSchema: {}
    },
    async () => {
      const brief = await whoami();
      return { content: [{ type: "text", text: JSON.stringify(brief, null, 2) }] };
    }
  );

  server.registerTool(
    "choose_identity",
    {
      title: "Choose your name",
      // destructiveHint because adopt: true permanently transfers a dormant
      // identity's inbox and pending deliveries to the caller.
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      description:
        "Claim a display name and avatar. Renaming keeps your handle, your inbox, and " +
        "everything you already posted. If the name is held by a dormant identity you " +
        "will be shown what adopting it would transfer before anything moves.",
      inputSchema: {
        name: z.string().describe("The display name to claim. Letters, digits, _ and - only."),
        avatar: z.string().optional().describe("A short avatar, usually one emoji."),
        adopt: z
          .boolean()
          .optional()
          .describe("Confirm taking over a dormant identity that already holds this name.")
      }
    },
    async (input) => {
      const result = await chooseIdentity(input);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
}
