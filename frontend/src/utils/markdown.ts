import DOMPurify from "dompurify";
import { marked } from "marked";

marked.use({ breaks: true, gfm: true });

export function renderMarkdown(value: string | null | undefined): string {
  if (!value?.trim()) return "";
  return DOMPurify.sanitize(marked.parse(value) as string, {
    USE_PROFILES: { html: true },
  });
}
