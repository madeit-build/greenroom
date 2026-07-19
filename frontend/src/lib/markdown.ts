// Ported verbatim from the Vue app's `frontend/src/utils/markdown.ts` — the
// markdown -> sanitized HTML -> mention-highlighted HTML pipeline shared by
// MessageCard's Details/Action Requested blocks.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { mentionRegexFor } from "./mentions";

marked.use({ breaks: true, gfm: true });

function highlightMentions(html: string, handles: string[]): string {
  const regex = mentionRegexFor(handles);
  if (!regex) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest("code, pre, a")) continue;
    if (!regex.test(node.textContent || "")) continue;
    regex.lastIndex = 0;
    textNodes.push(node);
  }

  for (const node of textNodes) {
    const text = node.textContent || "";
    regex.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (start > lastIndex) {
        fragment.append(document.createTextNode(text.slice(lastIndex, start)));
      }
      const span = document.createElement("span");
      const token = match[0].toLowerCase();
      span.className = `mention-token ${token === "@all" || token === "@here" ? "broadcast" : "targeted"}`;
      span.textContent = match[0];
      fragment.append(span);
      lastIndex = end;
    }

    if (lastIndex < text.length) {
      fragment.append(document.createTextNode(text.slice(lastIndex)));
    }

    node.parentNode?.replaceChild(fragment, node);
  }

  return template.innerHTML;
}

export function renderMarkdown(value: string | null | undefined, handles: string[] = []): string {
  if (!value?.trim()) return "";
  const sanitized = DOMPurify.sanitize(marked.parse(value) as string, {
    USE_PROFILES: { html: true },
  });
  return highlightMentions(sanitized, handles);
}
