import type { JSONContent } from "@tiptap/core";

function inlineText(node: JSONContent): string {
  if (node.type === "hardBreak") return "\n";
  return node.text ?? (node.content ?? []).map(inlineText).join("");
}

function blockLines(node: JSONContent): string[] {
  if (node.type !== "bulletList" && node.type !== "orderedList")
    return inlineText(node).split("\n");
  const start = Number(node.attrs?.start ?? 1);
  return (node.content ?? []).flatMap((item, index) => {
    const marker = node.type === "bulletList" ? "- " : `${start + index}. `;
    const indent = " ".repeat(marker.length);
    return (item.content ?? [])
      .flatMap(blockLines)
      .map((line, lineIndex) => `${lineIndex === 0 ? marker : indent}${line}`);
  });
}

/** The key notes as the Markdown an agent reads. */
export function keyNotesMarkdown(doc: JSONContent): string {
  return (doc.content ?? []).flatMap(blockLines).join("\n").trim();
}
