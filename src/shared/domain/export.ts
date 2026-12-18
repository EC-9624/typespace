import { Match } from "effect"
import {
  type BlockNode,
  type InlineMark,
  type InlineNode,
  type Page,
  displayPageTitle,
} from "./document.ts"
import { isSafeImageUrl, isSafeLinkHref } from "./url.ts"

export function exportPageToMarkdown(page: Page): string {
  const title = `# ${displayPageTitle(page.title).replace(/\r\n|\r|\n/g, " ")}`

  const blocks = page.doc.content.flatMap((node) => {
    const rendered = renderMarkdownBlock(node)

    return rendered.length > 0 ? [rendered] : []
  })

  return [title, ...blocks].join("\n\n")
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

function longestBacktickRun(text: string): number {
  const matches = text.match(/`+/g)

  if (matches === null) return 0

  return matches.reduce((max, run) => Math.max(max, run.length), 0)
}

function formatInlineCode(text: string): string {
  const fence = "`".repeat(longestBacktickRun(text) + 1)

  const needsPadding =
    text.length > 0 &&
    (text.startsWith("`") ||
      text.endsWith("`") ||
      (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0))

  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

function escapeMarkdownDestination(url: string): string {
  return url.replace(/[()<>\s]/g, (ch) =>
    Match.value(ch).pipe(
      Match.when("(", () => "%28"),
      Match.when(")", () => "%29"),
      Match.when("<", () => "%3C"),
      Match.when(">", () => "%3E"),
      Match.orElse(() => encodeURIComponent(ch)),
    ),
  )
}

function escapeBracketText(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/([[\]])/g, "\\$1")
}

function markPriority(mark: InlineMark): number {
  return Match.value(mark.type).pipe(
    Match.when("code", () => 0),
    Match.when("link", () => 2),
    Match.orElse(() => 1),
  )
}

function applyMarkdownMark(text: string, mark: InlineMark, hasCode: boolean): string {
  return Match.value(mark.type).pipe(
    Match.when("bold", () => `**${text}**`),
    Match.when("italic", () => `*${text}*`),
    Match.when("underline", () => `<u>${text}</u>`),
    Match.when("strike", () => `~~${text}~~`),
    Match.when("code", () => formatInlineCode(text)),
    Match.when("highlight", () => `==${text}==`),
    Match.when("link", () => {
      const safeHref = sanitizeLinkHref(mark.attrs?.href)

      if (safeHref.length === 0) return text

      const label = hasCode ? text : escapeBracketText(text)

      return `[${label}](${escapeMarkdownDestination(safeHref)})`
    }),
    Match.exhaustive,
  )
}

function renderMarkdownLeaf(leaf: InlineNode): string {
  if (leaf.type === "hard_break") return "\n"

  const marks = leaf.marks ?? []

  if (marks.length === 0) return leaf.text

  const hasCode = marks.some((mark) => mark.type === "code")
  const ordered = marks.toSorted((a, b) => markPriority(a) - markPriority(b))

  return ordered.reduce((acc, mark) => applyMarkdownMark(acc, mark, hasCode), leaf.text)
}

function renderMarkdownInline(node: BlockNode): string {
  return (node.content ?? []).map(renderMarkdownLeaf).join("")
}

function renderMarkdownBlock(node: BlockNode): string {
  const inline = renderMarkdownInline(node)

  return Match.value(node.type).pipe(
    Match.when("paragraph", () => inline.replace(/\n/g, "  \n")),
    Match.when("heading", () => {
      const headingText = inline.replace(/\n/g, " ")

      return node.attrs?.level === 2 ? `## ${headingText}` : `# ${headingText}`
    }),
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
    Match.when("checklist_item", () => {
      const prefix = node.attrs?.checked ? "- [x]" : "- [ ]"

      return inline.length > 0 ? `${prefix} ${inline.replace(/\n/g, "  \n  ")}` : prefix
    }),
    Match.when("code_block", () => {
      const body = (node.content ?? [])
        .map((leaf) => (leaf.type === "text" ? leaf.text : "\n"))
        .join("")

      const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1))
      const language = (node.attrs?.language ?? "").replace(/[\r\n`]/g, "").trim()

      return `${fence}${language}\n${body}\n${fence}`
    }),
    Match.when("horizontal_rule", () => "---"),
    Match.when("image_block", () => {
      const src = sanitizeImageSrc(node.attrs?.src)
      const rawCaption = (node.attrs?.caption ?? "").trim()
      const caption = escapeBracketText(rawCaption.length > 0 ? rawCaption : "Image")

      return src.length > 0
        ? `![${caption}](${escapeMarkdownDestination(src)})`
        : `![${caption}]()`
    }),
    Match.exhaustive,
  )
}
