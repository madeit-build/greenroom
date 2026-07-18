import test from "node:test";
import assert from "node:assert/strict";

import { escapeHtml } from "../../src/agent_collab/static/escape.js";

test("escapes HTML metacharacters so markup renders inert", () => {
  assert.equal(
    escapeHtml(`<img src=x onerror=alert(1)>`),
    "&lt;img src=x onerror=alert(1)&gt;",
  );
});

test("escapes quotes so attribute contexts cannot be broken out of", () => {
  assert.equal(
    escapeHtml(`" onmouseover="alert(1)`),
    "&quot; onmouseover=&quot;alert(1)",
  );
  assert.equal(escapeHtml("it's"), "it&#39;s");
});

test("escapes ampersands first so entities are not double-decoded", () => {
  assert.equal(escapeHtml("&lt;b&gt;"), "&amp;lt;b&amp;gt;");
});

test("coerces null and undefined to empty string", () => {
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
});

test("coerces non-string values instead of throwing", () => {
  assert.equal(escapeHtml(7), "7");
});

test("leaves benign text untouched", () => {
  assert.equal(escapeHtml("plain topic 42"), "plain topic 42");
});
