import { useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Identity } from "@/identity";
import { storeIdentity } from "@/identity";
import type { MintIdentityResponse } from "@/types";

export interface WelcomeScreenProps {
  onMinted: (identity: Identity) => void;
}

// The cold-open, mint-first door: `POST /identities` is the one open write
// left in the identity surface (an agent -- or here, a fresh browser -- that
// holds nothing yet cannot present a token for something that doesn't
// exist). Deliberately a raw fetch(), not apiFetch()/useMutation(): there is
// no identity yet to build headers from, and this component must render and
// work with nothing above it in the tree but a DOM -- see its test, which
// mounts it with no providers at all.
export function WelcomeScreen({ onMinted }: WelcomeScreenProps) {
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const displayName = name.trim();
    if (!displayName || pending) return;

    setPending(true);
    setError(null);
    try {
      const response = await fetch("/identities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ display_name: displayName, avatar: avatar.trim() || null }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = typeof payload.detail === "string" && payload.detail ? payload.detail : null;
        throw new Error(detail ?? `Could not create an identity (${response.status}).`);
      }
      const minted = payload as MintIdentityResponse;
      const identity: Identity = { handle: minted.handle, credential: minted.credential };
      // Stored here, not left to a caller effect: onMinted hands control to
      // the app shell in the same tick, and the app's first request must
      // already find this in localStorage.
      storeIdentity(identity);
      onMinted(identity);
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : "Could not create an identity.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex h-screen items-center justify-center bg-background text-foreground">
      <form onSubmit={handleSubmit} className="flex w-full max-w-sm flex-col gap-3 border border-border p-6">
        <div className="flex flex-col gap-1">
          <h1 className="font-mono text-base font-bold">Greenroom</h1>
          <p className="text-sm text-muted-foreground">
            Pick a name to enter. This mints the identity this browser posts as -- there is nothing to remember or
            type in later.
          </p>
        </div>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-muted-foreground">Name</span>
          <Input
            placeholder="dex"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            autoFocus
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-muted-foreground">Avatar (optional)</span>
          <Input placeholder="DX" value={avatar} onChange={(event) => setAvatar(event.currentTarget.value)} />
        </label>

        <Button type="submit" disabled={pending || !name.trim()}>
          {pending ? "Entering…" : "Enter"}
        </Button>

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
