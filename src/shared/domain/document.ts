import { Match, Schema } from "effect"

export const FileKind = Schema.Literals(["note"]).annotate({ identifier: "FileKind" })

export type FileKind = typeof FileKind.Type

export const defaultFileKind: FileKind = "note"

export const DirectoryLayout = Schema.Literals(["list", "grid"]).annotate({
  identifier: "DirectoryLayout",
})

export type DirectoryLayout = typeof DirectoryLayout.Type

export const PageId = Schema.NonEmptyString.pipe(Schema.brand("PageId"))

export type PageId = typeof PageId.Type

export const FolderId = Schema.NonEmptyString.pipe(Schema.brand("FolderId"))

export type FolderId = typeof FolderId.Type

export const WorkspaceId = Schema.NonEmptyString.pipe(Schema.brand("WorkspaceId"))

export type WorkspaceId = typeof WorkspaceId.Type

export const Theme = Schema.Literals(["light", "dark"]).annotate({ identifier: "Theme" })

export type Theme = typeof Theme.Type

const InlineMark = Schema.Struct({
  type: Schema.Literals(["bold", "italic", "underline", "strike", "code", "highlight", "link"]),
  attrs: Schema.optionalKey(
    Schema.Struct({
      href: Schema.optionalKey(Schema.String),
    }),
  ),
})

export interface InlineMark extends Schema.Schema.Type<typeof InlineMark> {}

const TextLeaf = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.NonEmptyString,
  marks: Schema.optionalKey(Schema.Array(InlineMark)),
})

interface TextLeaf extends Schema.Schema.Type<typeof TextLeaf> {}

const HardBreakLeaf = Schema.Struct({
  type: Schema.Literal("hard_break"),
})

interface HardBreakLeaf extends Schema.Schema.Type<typeof HardBreakLeaf> {}

const InlineNode = Schema.Union([TextLeaf, HardBreakLeaf])

export type InlineNode = typeof InlineNode.Type

export const BlockNode = Schema.Struct({
  type: Schema.Literals([
    "paragraph",
    "heading",
    "blockquote",
    "callout",
    "checklist_item",
    "code_block",
    "horizontal_rule",
    "image_block",
  ]),
  attrs: Schema.optionalKey(
    Schema.Struct({
      level: Schema.optionalKey(Schema.Literals([1, 2])),
      checked: Schema.optionalKey(Schema.Boolean),
      src: Schema.optionalKey(Schema.String),
      caption: Schema.optionalKey(Schema.String),
      widthPct: Schema.optionalKey(Schema.Finite),
      language: Schema.optionalKey(Schema.String),
    }),
  ),
  content: Schema.optionalKey(Schema.Array(InlineNode)),
}).annotate({ identifier: "BlockNode" })

export interface BlockNode extends Schema.Schema.Type<typeof BlockNode> {}

export const TypespaceDoc = Schema.Struct({
  type: Schema.Literal("doc"),
  content: Schema.Array(BlockNode).check(Schema.isMinLength(1)),
}).annotate({ identifier: "TypespaceDoc" })

export interface TypespaceDoc extends Schema.Schema.Type<typeof TypespaceDoc> {}

const FolderName = Schema.NonEmptyString.check(Schema.isPattern(/\S/))

export const Folder = Schema.Struct({
  id: FolderId,
  parentId: Schema.NullOr(FolderId),
  name: FolderName,
  isOpen: Schema.Boolean,
}).annotate({ identifier: "Folder" })

export interface Folder extends Schema.Schema.Type<typeof Folder> {}

export const Page = Schema.Struct({
  id: PageId,
  folderId: Schema.NullOr(FolderId),
  kind: FileKind,
  title: Schema.String,
  doc: TypespaceDoc,
}).annotate({ identifier: "Page" })

export interface Page extends Schema.Schema.Type<typeof Page> {}

export const WorkspaceView = Schema.TaggedUnion({
  Directory: { folderId: Schema.NullOr(FolderId) },
  File: { pageId: PageId },
}).annotate({ identifier: "WorkspaceView" })

export type WorkspaceView = typeof WorkspaceView.Type

export function rootDirectoryView(): WorkspaceView {
  return WorkspaceView.cases.Directory.make({ folderId: null })
}

export function directoryView(folderId: FolderId | null): WorkspaceView {
  return WorkspaceView.cases.Directory.make({ folderId })
}

export function fileView(pageId: PageId): WorkspaceView {
  return WorkspaceView.cases.File.make({ pageId })
}

export const isSameWorkspaceView: (a: WorkspaceView, b: WorkspaceView) => boolean =
  Schema.toEquivalence(WorkspaceView)

export function displayPageTitle(title: string): string {
  const trimmed = title.trim()

  return trimmed.length > 0 ? trimmed : "Untitled"
}

export function formatPlainTextSnippet(plainText: string, maxLength = 104): string {
  if (maxLength <= 0) return ""

  const collapsed = plainText.replace(/\s+/g, " ").trim()

  if (collapsed.length <= maxLength) return collapsed

  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`
}

export function defaultEmptyDoc(): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph" }],
  })
}

export function extractPlainText(doc: TypespaceDoc): string {
  return doc.content
    .flatMap((node) => {
      const text = blockText(node)

      return text.length > 0 ? [text] : []
    })
    .join("\n")
}

function blockText(node: BlockNode): string {
  const inlineText = (node.content ?? [])
    .map((leaf) => (leaf.type === "text" ? leaf.text : "\n"))
    .join("")
    .trim()

  return Match.value(node.type).pipe(
    Match.when("image_block", () => node.attrs?.caption?.trim() ?? ""),
    Match.when("horizontal_rule", () => ""),
    Match.orElse(() => inlineText),
  )
}

export const defaultWorkspaceId = WorkspaceId.make("00000000-0000-4000-8000-000000000001")

export const seedFolders: ReadonlyArray<Folder> = [
  Folder.make({ id: FolderId.make("fld-notes"), parentId: null, name: "Notes", isOpen: true }),
  Folder.make({ id: FolderId.make("fld-projects"), parentId: null, name: "Projects", isOpen: true }),
]

export const seedPages: ReadonlyArray<Page> = [
  Page.make({
    id: PageId.make("page-1"),
    folderId: FolderId.make("fld-notes"),
    kind: defaultFileKind,
    title: "Welcome to Typespace",
    doc: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "A quiet space for notes, checklists, and ideas. Select any phrase to " },
            { type: "text", text: "format", marks: [{ type: "bold" }] },
            { type: "text", text: " it, " },
            { type: "text", text: "highlight", marks: [{ type: "highlight" }] },
            { type: "text", text: " key thoughts, or add " },
            { type: "text", text: "inline code", marks: [{ type: "code" }] },
            { type: "text", text: " — controls stay out of your way until you reach for them." },
          ],
        },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Try a few things" }],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [
            { type: "text", text: "Type " },
            { type: "text", text: "/", marks: [{ type: "code" }] },
            { type: "text", text: " on a new line to insert a heading, callout, code block, or image" },
          ],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [
            { type: "text", text: "Press " },
            { type: "text", text: "⌘K", marks: [{ type: "code" }] },
            { type: "text", text: " to search notes — or type a new name to create one" },
          ],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [
            { type: "text", text: "Drag this item by its left " },
            { type: "text", text: "⋮⋮", marks: [{ type: "code" }] },
            { type: "text", text: " handle to reorder blocks" },
          ],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [
            { type: "text", text: "Paste a screenshot (" },
            { type: "text", text: "⌘V", marks: [{ type: "code" }] },
            { type: "text", text: ") or drop an image onto the canvas" },
          ],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [
            { type: "text", text: "Press " },
            { type: "text", text: "⌘\\", marks: [{ type: "code" }] },
            { type: "text", text: " to hide the sidebar and focus" },
          ],
        },
        {
          type: "callout",
          content: [
            { type: "text", text: "Markdown shortcuts", marks: [{ type: "bold" }] },
            { type: "text", text: " — Start a line with " },
            { type: "text", text: "# ", marks: [{ type: "code" }] },
            { type: "text", text: " or " },
            { type: "text", text: "## ", marks: [{ type: "code" }] },
            { type: "text", text: " for headings, " },
            { type: "text", text: "> ", marks: [{ type: "code" }] },
            { type: "text", text: " for a quote, " },
            { type: "text", text: "[] ", marks: [{ type: "code" }] },
            { type: "text", text: " for a checklist, " },
            { type: "text", text: "---", marks: [{ type: "code" }] },
            { type: "text", text: " for a divider, or " },
            { type: "text", text: "```", marks: [{ type: "code" }] },
            { type: "text", text: " for a code block." },
          ],
        },
        {
          type: "blockquote",
          content: [
            {
              type: "text",
              text: "Good notes start messy — capture first, organize into folders whenever it clicks.",
            },
          ],
        },
        {
          type: "horizontal_rule",
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Jump to " },
            { type: "text", text: "Scratchpad", marks: [{ type: "bold" }] },
            { type: "text", text: " in the sidebar to start writing, or delete this note anytime from its " },
            { type: "text", text: "···", marks: [{ type: "code" }] },
            { type: "text", text: " menu." },
          ],
        },
      ],
    },
  }),
  Page.make({
    id: PageId.make("page-2"),
    folderId: FolderId.make("fld-projects"),
    kind: defaultFileKind,
    title: "Project Brief",
    doc: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Goals & Milestones" }],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Keep specs, checklists, and links together in one place. Click any link like ",
            },
            {
              type: "text",
              text: "Markdown Guide",
              marks: [{ type: "link", attrs: { href: "https://www.markdownguide.org/basic-syntax/" } }],
            },
            {
              type: "text",
              text: " to open or edit it directly, or ",
            },
            { type: "text", text: "⌘+Click", marks: [{ type: "code" }] },
            { type: "text", text: " to jump straight to it." },
          ],
        },
        {
          type: "checklist_item",
          attrs: { checked: true },
          content: [{ type: "text", text: "Outline core scope and timeline" }],
        },
        {
          type: "checklist_item",
          attrs: { checked: false },
          content: [{ type: "text", text: "Collect reference links and screenshots" }],
        },
        {
          type: "horizontal_rule",
        },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Quick Snippet" }],
        },
        {
          type: "code_block",
          attrs: { language: "Shell" },
          content: [
            {
              type: "text",
              text: "# Copy any note as clean Markdown from its ··· menu\n# Press Tab inside code blocks to indent, or ⌘+Enter to exit",
            },
          ],
        },
      ],
    },
  }),
  Page.make({
    id: PageId.make("page-3"),
    folderId: null,
    kind: defaultFileKind,
    title: "Scratchpad",
    doc: {
      type: "doc",
      content: [{ type: "paragraph" }],
    },
  }),
]
