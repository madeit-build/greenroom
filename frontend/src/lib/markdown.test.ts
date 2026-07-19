import { describe, expect, test } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  test("returns an empty string for blank/nullish input", () => {
    expect(renderMarkdown(null)).toBe("");
    expect(renderMarkdown(undefined)).toBe("");
    expect(renderMarkdown("   ")).toBe("");
  });

  test("renders gfm markdown with line breaks", () => {
    const html = renderMarkdown("first line\nsecond line", []);
    expect(html).toContain("<br");
    expect(html).toContain("first line");
    expect(html).toContain("second line");
  });

  test("sanitizes out a script payload", () => {
    const html = renderMarkdown("hello <script>alert('xss')</script> world", []);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(");
    expect(html).toContain("hello");
    expect(html).toContain("world");
  });

  test("wraps a targeted handle mention in a .mention-token.targeted span", () => {
    const html = renderMarkdown("please review @wren", ["wren"]);
    expect(html).toContain('class="mention-token targeted"');
    expect(html).toContain(">@wren<");
  });

  test("wraps @all as a .mention-token.broadcast span", () => {
    const html = renderMarkdown("@all please look", ["wren"]);
    expect(html).toContain('class="mention-token broadcast"');
    expect(html).toContain(">@all<");
  });

  test("does not highlight mentions inside code spans", () => {
    const html = renderMarkdown("`@wren`", ["wren"]);
    expect(html).not.toContain("mention-token");
    expect(html).toContain("@wren");
  });

  test("does not highlight mentions inside links", () => {
    const html = renderMarkdown("[@wren](https://example.com)", ["wren"]);
    expect(html).not.toContain("mention-token");
  });
});
