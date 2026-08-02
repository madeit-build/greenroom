import { expect, test } from "vitest";
import { firstLine } from "./summaries.js";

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

// The cut can land right after a word boundary, leaving a trailing space
// that must not sit before the ellipsis.
test("rstrips a truncated slice before appending the ellipsis, matching the Python side", () => {
  const line = `${"x".repeat(118)} ${"y".repeat(50)}`;
  const result = firstLine(line);
  expect(result).toBe(`${"x".repeat(118)}…`);
  expect(result).toHaveLength(119);
});

test("treats CRLF as a line boundary, matching Python's splitlines()", () => {
  expect(firstLine("first line\r\nsecond line")).toBe("first line");
});
