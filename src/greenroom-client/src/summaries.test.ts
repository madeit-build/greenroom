import { expect, test } from "vitest";
import { firstLine } from "./summaries.js";

// Mirrors first_line() in src/agent_collab/summaries.py so a thread summary
// derived here reads the same as a message headline derived server-side.
test("takes the first non-empty line", () => {
  expect(firstLine("\n\n  hello there \nsecond line")).toBe("hello there");
});

test("caps at 120 characters with a single-character ellipsis", () => {
  const result = firstLine("x".repeat(200));
  expect(result).toHaveLength(120);
  expect(result.endsWith("…")).toBe(true);
});

test("returns an empty string for empty input", () => {
  expect(firstLine("   \n  ")).toBe("");
});

// first_line() in src/agent_collab/summaries.py truncates with
// `line[:SUMMARY_MAX_LENGTH - 1].rstrip() + "…"` -- it rstrips the slice
// *after* cutting, because the cut can land right after a word boundary
// and leave a trailing space that would otherwise sit right before the
// ellipsis. A naive port that slices without re-trimming produces a
// different string (and a different length) than the server does for the
// same input.
test("rstrips a truncated slice before appending the ellipsis, matching the Python side", () => {
  const line = `${"x".repeat(118)} ${"y".repeat(50)}`;
  const result = firstLine(line);
  expect(result).toBe(`${"x".repeat(118)}…`);
  expect(result).toHaveLength(119);
});

// Python's str.splitlines() treats \r\n and a lone \r as line boundaries
// too, not just \n. A message pasted from a Windows editor should still
// resolve to its first line rather than carrying a stray \r into it.
test("treats CRLF as a line boundary, matching Python's splitlines()", () => {
  expect(firstLine("first line\r\nsecond line")).toBe("first line");
});
