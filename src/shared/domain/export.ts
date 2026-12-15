import { Match } from "effect"
import type { BlockNode, InlineMark, InlineNode, Page } from "./document.ts"
import { isSafeImageUrl, isSafeLinkHref } from "./url.ts"

export function exportPageToMarkdown(page: Page): string {
  const lines: ReadonlyArray<string> = [
    page.title.trim().length > 0 ? `# ${page.title.trim()}` : "# Untitled",
    "",
    ...page.doc.content.map(renderMarkdownBlock),
  ]

  return lines.join("\n\n").replace(/\n{3,}/g, "\n\n").trim()
}

function sanitizeLinkHref(raw: string | undefined): string {
  if (!raw) return ""

  const trimmed = raw.trim()

  return isSafeLinkHref(trimmed) ? trimmed : ""
}

function sanitizeImageSrc(raw: string | undefined): string {
  if (!raw) return ""

  const trimmed = raw.trim()

  return isSafeImageUrl(trimmed) ? trimmed : ""
}

function applyMarkdownMark(text: string, mark: InlineMark): string {
  return Match.value(mark.type).pipe(
    Match.when("bold", () => `**${text}**`),
    Match.when("italic", () => `*${text}*`),
    Match.when("underline", () => `<u>${text}</u>`),
    Match.when("strike", () => `~~${text}~~`),
    Match.when("code", () => `\`${text}\``),
    Match.when("highlight", () => `==${text}==`),
    Match.when("link", () => {
      const safeHref = sanitizeLinkHref(mark.attrs?.href)

      return safeHref.length > 0 ? `[${text}](${safeHref})` : text
    }),
    Match.exhaustive,
  )
}

function renderMarkdownLeaf(leaf: InlineNode): string {
  if (leaf.type === "hard_break") return "\n"

  const marks = leaf.marks ?? []

  if (marks.length === 0) return leaf.text

  return marks.reduce((acc, mark) => applyMarkdownMark(acc, mark), leaf.text)
}

function renderMarkdownInline(node: BlockNode): string {
  return (node.content ?? []).map(renderMarkdownLeaf).join("")
}

function renderMarkdownBlock(node: BlockNode): string {
  const inline = renderMarkdownInline(node)

  return Match.value(node.type).pipe(
    Match.when("paragraph", () => inline.replace(/\n/g, "  \n")),
    Match.when("heading", () => (node.attrs?.level === 2 ? `## ${inline}` : `# ${inline}`)),
    Match.when("blockquote", () =>
      inline
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n"),
    ),
    Match.when("callout", () => {
      const lines = inline.split("\n")
      const first = lines[0] ?? ""
      const head = first.length > 0 ? `> **Note:** ${first}` : "> **Note:**"
      const rest = lines.slice(1).map((line) => (line.length > 0 ? `> ${line}` : ">"))

      return [head, ...rest].join("\n")
    }),
    Match.when("checklist_item", () => `${node.attrs?.checked ? "- [x]" : "- [ ]"} ${inline}`),
    Match.when("code_block", () => {
      const language = node.attrs?.language ?? ""

      return `\`\`\`${language}\n${(node.content ?? []).map((leaf) => (leaf.type === "text" ? leaf.text : "\n")).join("")}\n\`\`\``
    }),
    Match.when("horizontal_rule", () => "---"),
    Match.when("image_block", () => {
      const src = sanitizeImageSrc(node.attrs?.src)
      const caption = node.attrs?.caption ?? "Image"

      return src.length > 0 ? `![${caption}](${src})` : `![${caption}]()`
    }),
    Match.exhaustive,
  )
}
