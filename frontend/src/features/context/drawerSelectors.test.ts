import { describe, expect, test } from "vitest";
import type { MessageRecord } from "@/types";
import { decisionLensOptions, drawerArtifacts } from "./drawerSelectors";

function message(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: "m1",
    thread_id: "t1",
    author: "wren",
    author_avatar: null,
    summary: "Short note",
    details: null,
    action_requested: null,
    artifacts: [],
    intent: "fyi",
    created_at: "2026-07-18T00:00:00.000Z",
    ...overrides,
  };
}

describe("drawerArtifacts", () => {
  test("dedups repeated artifact values within the same message", () => {
    const messages = [
      message({ id: "m1", artifacts: ["file.png", "file.png", "notes.md"] }),
    ];
    const artifacts = drawerArtifacts(messages);
    expect(artifacts).toEqual([
      { value: "file.png", author: "wren", createdAt: "2026-07-18T00:00:00.000Z" },
      { value: "notes.md", author: "wren", createdAt: "2026-07-18T00:00:00.000Z" },
    ]);
  });

  test("keeps the same artifact value across different messages", () => {
    const messages = [
      message({ id: "m1", artifacts: ["shared.png"], created_at: "2026-07-18T00:00:00.000Z" }),
      message({ id: "m2", artifacts: ["shared.png"], author: "dex", created_at: "2026-07-18T01:00:00.000Z" }),
    ];
    const artifacts = drawerArtifacts(messages);
    expect(artifacts).toHaveLength(2);
    expect(artifacts[1]).toEqual({ value: "shared.png", author: "dex", createdAt: "2026-07-18T01:00:00.000Z" });
  });

  test("returns an empty list when no messages carry artifacts", () => {
    expect(drawerArtifacts([message({ artifacts: [] })])).toEqual([]);
  });
});

describe("decisionLensOptions", () => {
  test("counts messages per lens", () => {
    const messages = [
      // open-ask only: an action_requested
      message({ id: "m2", summary: "ask", action_requested: "please review" }),
      // artifact only
      message({ id: "m3", summary: "", artifacts: ["a.png"] }),
      // neither lens applies
      message({ id: "m5", summary: "No summary", details: "x".repeat(200) }),
    ];

    const options = decisionLensOptions(messages);

    expect(options).toEqual([
      { key: "all", label: "All", count: 3 },
      { key: "open-asks", label: "Open asks", count: 1 },
      { key: "artifacts", label: "Artifacts", count: 1 },
    ]);
  });

  test("counts are all zero for an empty thread", () => {
    expect(decisionLensOptions([])).toEqual([
      { key: "all", label: "All", count: 0 },
      { key: "open-asks", label: "Open asks", count: 0 },
      { key: "artifacts", label: "Artifacts", count: 0 },
    ]);
  });
});
