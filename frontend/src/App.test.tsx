import { describe, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test/renderWithProviders";
import App from "./App";

describe("App shell", () => {
  test("renders the agent-collab brand in the header", () => {
    renderWithProviders(<App />);
    expect(screen.getByText("agent-collab")).toBeInTheDocument();
  });
});
