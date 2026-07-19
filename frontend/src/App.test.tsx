import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import App from "./App";
import { theme } from "./theme/theme";

describe("App shell", () => {
  test("renders the agent-collab brand in the header", () => {
    render(
      <MantineProvider theme={theme}>
        <App />
      </MantineProvider>,
    );
    expect(screen.getByText("agent-collab")).toBeInTheDocument();
  });
});
