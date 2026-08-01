import { describe, expect, test } from "vitest";
import { reducer, initialState } from "./reducer";
import type { WorkspaceState } from "./state";

test("SELECT_THREAD clears that thread's unread and resets lens", () => {
  const s = { ...initialState, unread: { T1: 3 }, decisionLens: "open-asks" as const };
  const next = reducer(s, { type: "SELECT_THREAD", threadId: "T1", messageId: null });
  expect(next.currentThreadId).toBe("T1");
  expect(next.unread.T1).toBeUndefined();
  expect(next.decisionLens).toBe("all");
});

test("TOGGLE_THEME cycles system -> dark -> light -> system", () => {
  let s: WorkspaceState = { ...initialState, themePreference: "system" };
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("dark");
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("light");
  s = reducer(s, { type: "TOGGLE_THEME" }); expect(s.themePreference).toBe("system");
});

describe("additional load-bearing transitions", () => {
  test("BUMP_UNREAD increments the thread's unread count", () => {
    const s = reducer(initialState, { type: "BUMP_UNREAD", threadId: "T2" });
    expect(s.unread.T2).toBe(1);
    const s2 = reducer(s, { type: "BUMP_UNREAD", threadId: "T2" });
    expect(s2.unread.T2).toBe(2);
  });

  test("SET_VIEW to archive forces drawerTab to insights", () => {
    const s = reducer(initialState, { type: "SET_VIEW", view: "archive" });
    expect(s.currentView).toBe("archive");
    expect(s.drawerTab).toBe("insights");
  });

  test("SET_VIEW to a non-archive view leaves drawerTab untouched", () => {
    const withTab = { ...initialState, drawerTab: "bridge" as const };
    const s = reducer(withTab, { type: "SET_VIEW", view: "recent" });
    expect(s.currentView).toBe("recent");
    expect(s.drawerTab).toBe("bridge");
  });

  test("SET_IDENTITY_HANDLE stores the resolved handle", () => {
    const s = reducer(initialState, { type: "SET_IDENTITY_HANDLE", value: "agt_1111111111111111" });
    expect(s.identityHandle).toBe("agt_1111111111111111");
  });

  test("SET_IDENTITY_CREDENTIAL stores the issued or minted credential", () => {
    const s = reducer(initialState, { type: "SET_IDENTITY_CREDENTIAL", value: "grt_abc" });
    expect(s.identityCredential).toBe("grt_abc");
  });

  test("CLEAR_IDENTITY drops both the handle and the credential together", () => {
    const authenticated = {
      ...initialState,
      identityHandle: "agt_1111111111111111",
      identityCredential: "grt_dead",
    };
    const s = reducer(authenticated, { type: "CLEAR_IDENTITY" });
    expect(s.identityHandle).toBeNull();
    expect(s.identityCredential).toBeNull();
  });

  test("OPEN_FOLLOW_UP sets followUpContext, prefills the form, and opens the modal", () => {
    const followUpContext = {
      parentThreadId: "T1",
      parentTopic: "Original topic",
      sourceMessageId: "M1",
      sourceMessageLabel: "source message",
      parentDecided: false,
    };
    const prefill = {
      topic: "Follow-up: source message",
      summary: "Split from Original topic",
      repo: "repo-a",
      branch: "main",
      tags: "",
      initialSummary: "source message",
      initialDetails: "",
      initialAction: "",
      initialArtifacts: "",
    };
    const s = reducer(initialState, { type: "OPEN_FOLLOW_UP", followUpContext, prefill });
    expect(s.followUpContext).toEqual(followUpContext);
    expect(s.newThreadForm).toEqual(prefill);
    expect(s.showNewThreadModal).toBe(true);
  });
});
