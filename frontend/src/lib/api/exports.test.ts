import { describe, expect, test } from "vitest";
import * as queries from "./queries";
import * as mutations from "./mutations";

describe("api hook surface", () => {
  test("query hooks exist", () => {
    for (const name of ["useSessionConfig","useThreads","useThread","usePresence","useBridgeStatus","useBridgeConfig","useBridgeEvents"])
      expect(typeof (queries as Record<string, unknown>)[name]).toBe("function");
  });
  test("mutation hooks exist", () => {
    for (const name of ["useCreateThread","useSendMessage","useDecideThread","useMarkRead","useSaveBridgeConfig","useHeartbeatPresence","useHeartbeatHost","useClaimIdentity","useClaimDelivery","useAckDelivery","useReleaseDelivery"])
      expect(typeof (mutations as Record<string, unknown>)[name]).toBe("function");
  });

  test("useResolveThread is retired from the browser", () => {
    expect((mutations as Record<string, unknown>).useResolveThread).toBeUndefined();
  });
});
