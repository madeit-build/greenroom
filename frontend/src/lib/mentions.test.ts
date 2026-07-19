import { describe, expect, test } from "vitest";
import {
  activeMentionQuery,
  mentionRegexFor,
  mentionableHandles,
  parseExplicitMentions,
} from "./mentions";

describe("parseExplicitMentions", () => {
  test("detects a targeted handle mention", () => {
    const result = parseExplicitMentions("please review @wren", ["wren", "dex"]);
    expect(result.targeted).toEqual(["wren"]);
    expect(result.broadcasts).toEqual([]);
  });

  test("detects @all and @here as broadcasts, not targeted handles", () => {
    const result = parseExplicitMentions("@all please look, cc @here", ["wren"]);
    expect(result.broadcasts.sort()).toEqual(["@all", "@here"]);
    expect(result.targeted).toEqual([]);
  });

  test("is case-insensitive and normalizes handles", () => {
    const result = parseExplicitMentions("@WREN can you check", [" Wren ", "DEX"]);
    expect(result.targeted).toEqual(["wren"]);
  });

  test("does not match a handle that is only a prefix of the mentioned word", () => {
    const result = parseExplicitMentions("@wrendale is not wren", ["wren"]);
    expect(result.targeted).toEqual([]);
  });

  test("returns empty arrays when nothing matches", () => {
    const result = parseExplicitMentions("no mentions here", ["wren"]);
    expect(result.targeted).toEqual([]);
    expect(result.broadcasts).toEqual([]);
  });
});

describe("mentionRegexFor", () => {
  test("always matches @all and @here, even with no handles", () => {
    const regex = mentionRegexFor([]);
    expect(regex).not.toBeNull();
    expect("@all @here".match(regex as RegExp)).toEqual(["@all", "@here"]);
  });

  test("matches @all, @here, and every normalized handle", () => {
    const regex = mentionRegexFor(["Wren", "dex"]);
    expect(regex).not.toBeNull();
    const text = "@all @here @wren @dex @stranger";
    const matches = text.match(regex as RegExp);
    expect(matches).toEqual(["@all", "@here", "@wren", "@dex"]);
  });
});

describe("mentionableHandles", () => {
  test("normalizes, trims, lowercases, and dedupes", () => {
    expect(mentionableHandles([" Wren ", "wren", "DEX", ""])).toEqual(["wren", "dex"]);
  });
});

describe("activeMentionQuery", () => {
  test("extracts the trailing partial handle after an @ at end of string", () => {
    expect(activeMentionQuery("hey @wr")).toBe("wr");
  });

  test("extracts an empty query for a bare trailing @", () => {
    expect(activeMentionQuery("hey @")).toBe("");
  });

  test("requires the @ to be preceded by start-of-string or whitespace", () => {
    expect(activeMentionQuery("email@wr")).toBeNull();
  });

  test("returns null when there is no trailing mention", () => {
    expect(activeMentionQuery("@wren has already sent this")).toBeNull();
  });

  test("returns null for an empty string", () => {
    expect(activeMentionQuery("")).toBeNull();
  });
});
