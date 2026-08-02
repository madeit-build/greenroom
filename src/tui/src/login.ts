import { ApiError, mintIdentity, readHumanCredential, writeHumanCredential } from "@greenroom/client";

export interface LoginDeps {
  apiBaseUrl: string;
  identityFilePath: string;
  prompt(question: string): Promise<string>;
  mint(apiBaseUrl: string, displayName: string): Promise<{ handle: string; credential: string }>;
  write(line: string): void;
}

export async function runLogin(deps: LoginDeps, options: { force: boolean }): Promise<number> {
  const existing = readHumanCredential(deps.identityFilePath, deps.apiBaseUrl);
  if (existing && !options.force) {
    deps.write(`Already logged in as ${existing.handle}. Use --force to mint a new identity.`);
    return 1;
  }

  const name = (await deps.prompt("What should we call you? ")).trim();
  if (!name) {
    deps.write("A name is required.");
    return 1;
  }

  let minted: { handle: string; credential: string };
  try {
    minted = await deps.mint(deps.apiBaseUrl, name);
  } catch (error) {
    deps.write(error instanceof ApiError ? String(error.detail) : `Could not reach ${deps.apiBaseUrl}.`);
    return 1;
  }

  try {
    writeHumanCredential(deps.identityFilePath, deps.apiBaseUrl, {
      handle: minted.handle,
      secret: minted.credential,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.write(
      `Minted ${minted.handle} on the server but could not save the credential: ${reason}. `
        + `Nothing was written to ${deps.identityFilePath} -- fix that and run 'greenroom login' again.`
    );
    return 1;
  }

  // Only the handle is logged; the credential is already on disk at 0600 and
  // printing it would leak it into scrollback or a screen recording.
  deps.write(`Logged in as ${name} (${minted.handle}).`);
  return 0;
}

export function realLoginDeps(config: { apiBaseUrl: string; identityFilePath: string }): LoginDeps {
  return {
    ...config,
    prompt: async (question) => {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(question); } finally { rl.close(); }
    },
    mint: mintIdentity,
    write: (line) => console.log(line),
  };
}
