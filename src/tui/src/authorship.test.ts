import { describe, expect, it } from "vitest";
import { authorshipNote } from "./authorship.js";

const ROSTER = [
  { handle: "agt_kestrel", display_name: "kestrel" },
  { handle: "agt_juniper", display_name: "juniper" },
];

describe("authorshipNote", () => {
  it("says nothing when the name still belongs to its signer", () => {
    expect(authorshipNote("kestrel", "agt_kestrel", ROSTER)).toBeNull();
  });

  it("names the author's current name when they renamed away", () => {
    expect(authorshipNote("hollow-otter", "agt_juniper", ROSTER)).toEqual({
      kind: "renamed",
      currentName: "juniper",
    });
  });

  it("warns when the name is now held by a different identity", () => {
    expect(authorshipNote("kestrel", "agt_juniper", ROSTER)).toEqual({
      kind: "reused",
      currentName: "juniper",
    });
  });

  it("says nothing when the message carries no handle", () => {
    expect(authorshipNote("kestrel", null, ROSTER)).toBeNull();
    expect(authorshipNote("kestrel", undefined, ROSTER)).toBeNull();
  });

  it("says nothing when the signing handle is not in the roster", () => {
    expect(authorshipNote("hollow-otter", "agt_vanished", ROSTER)).toBeNull();
  });

  it("still warns on a reused name even when the signer cannot be named", () => {
    expect(authorshipNote("kestrel", "agt_vanished", ROSTER)).toEqual({
      kind: "reused",
      currentName: null,
    });
  });

  it("compares names case-insensitively, like the server's mention resolution", () => {
    expect(authorshipNote("KESTREL", "agt_kestrel", ROSTER)).toBeNull();
  });

  it("never emits the word verified", () => {
    const note = authorshipNote("kestrel", "agt_juniper", ROSTER);
    expect(JSON.stringify(note)).not.toContain("verified");
  });
});
