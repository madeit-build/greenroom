import { describe, expect, test, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import { LineagePanel } from "./LineagePanel";

const lineage = {
  ancestors: [
    { id: "t_root", topic: "original call", status: "resolved", decision_message_id: "m_1", supersedes: true },
  ],
  children: [
    { id: "t_child", topic: "revisited", status: "open", decision_message_id: null, supersedes: true },
    { id: "t_aside", topic: "a tangent", status: "open", decision_message_id: null, supersedes: false },
  ],
};

vi.mock("@/lib/api/queries", () => ({
  useThreadLineage: () => ({ data: lineage, isLoading: false }),
}));

describe("LineagePanel", () => {
  test("labels a superseding child and does not label a tangent", () => {
    renderWithProviders(<LineagePanel threadId="t_me" />);
    const superseding = screen.getByText("revisited").closest("li");
    const tangent = screen.getByText("a tangent").closest("li");
    expect(superseding?.textContent?.toLowerCase()).toContain("supersedes");
    // The distinction is the whole point: if every split reads as a
    // supersession the panel is lying about the graph.
    expect(tangent?.textContent?.toLowerCase()).not.toContain("supersedes");
  });

  test("renders the ancestor chain", () => {
    renderWithProviders(<LineagePanel threadId="t_me" />);
    expect(screen.getByText("original call")).toBeInTheDocument();
  });
});
