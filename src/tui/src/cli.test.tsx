import { beforeEach, expect, test, vi } from "vitest";

// Not from the brief -- added in fix round 1. `login` and `doctor` each have
// their own test file exercising `runLogin`/`runDoctor` directly; nothing
// exercised the `run` path at all, which is exactly where a real defect was
// found live (see room.ts's report entry): a bare `render()` call returns as
// soon as the first frame paints, not when the user is done, so
// `process.exit(await main())` would tear the freshly rendered UI down on
// the very next tick. `ink`'s `render` is mocked so nothing actually opens a
// terminal session during the test; `@greenroom/client`'s `readHumanCredential`
// is mocked so this never touches a real identities file on disk.
const renderMock = vi.fn();
const readHumanCredentialMock = vi.fn();

vi.mock("ink", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ink")>();
  return { ...actual, render: renderMock };
});

vi.mock("@greenroom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@greenroom/client")>();
  return {
    ...actual,
    readHumanCredential: readHumanCredentialMock,
    createDiagnostics: () => ({ log: vi.fn(), tail: () => [] }),
  };
});

const { main } = await import("./cli.js");

beforeEach(() => {
  renderMock.mockReset();
  readHumanCredentialMock.mockReset();
});

test("run: exits 1 without ever rendering when there is no stored credential", async () => {
  readHumanCredentialMock.mockReturnValue(null);

  const code = await main(["run"]);

  expect(code).toBe(1);
  expect(renderMock).not.toHaveBeenCalled();
});

test("run: awaits the Ink app's exit instead of resolving as soon as render() returns", async () => {
  readHumanCredentialMock.mockReturnValue({ handle: "h-me", secret: "grt_t" });

  let resolveExit: (() => void) | undefined;
  const waitUntilExit = vi.fn(() => new Promise<void>((resolve) => { resolveExit = resolve; }));
  renderMock.mockReturnValue({ unmount: vi.fn(), waitUntilExit });

  let settled = false;
  const pending = main(["run"]).then((code) => {
    settled = true;
    return code;
  });

  // render() has been called and its instance's waitUntilExit() is pending --
  // if main() awaited it correctly, main()'s own promise cannot have settled
  // yet. This is the assertion that catches a regression to a bare
  // `render(...)` call with no `.waitUntilExit()`: without it, `pending`
  // would already be resolved to 0 by this point.
  await vi.waitFor(() => expect(waitUntilExit).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).toBe(false);

  resolveExit?.();
  const code = await pending;

  expect(settled).toBe(true);
  expect(code).toBe(0);
});
