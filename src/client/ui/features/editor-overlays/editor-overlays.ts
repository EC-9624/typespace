import { Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import { isSafeLinkHref } from "../../../editor/commands/mark-commands.ts"

import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  BLOCK_DRAG_MIME,
  BlockKind,
  MarkName,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../../editor/contract.ts"

import { type IconName, renderIcon } from "../../icons.ts"

import {
  MountAutoFocus,
  MountMenuFocus,
  MountScrollActiveOption,
  MountToolbarFocus,
} from "../../mount/a11y-mount.ts"

const SlashGroup = Schema.Literals(["Text", "Modular"])

type SlashGroup = typeof SlashGroup.Type

export interface SlashItem {
  readonly kind: BlockKind
  readonly group: SlashGroup
  readonly label: string
  readonly description: string
  readonly shortcut: string
  readonly keywords: ReadonlyArray<string>
}

export const SLASH_ITEMS: ReadonlyArray<SlashItem> = [
  {
    kind: "paragraph",
    group: "Text",
    label: "Text",
    description: "Plain body paragraph",
    shortcut: "P",
    keywords: ["paragraph", "text", "prose", "body", "p"],
  },
  {
    kind: "heading1",
    group: "Text",
    label: "Heading 1",
    description: "Major section title",
    shortcut: "#",
    keywords: ["h1", "heading", "title", "section"],
  },
  {
    kind: "heading2",
    group: "Text",
    label: "Heading 2",
    description: "Subsection heading",
    shortcut: "##",
    keywords: ["h2", "subheading", "subtitle", "section"],
  },
  {
    kind: "blockquote",
    group: "Text",
    label: "Pull Quote",
    description: "Left-accented quote",
    shortcut: ">",
    keywords: ["quote", "blockquote", "pullquote"],
  },
  {
    kind: "callout",
    group: "Text",
    label: "Callout",
    description: "Highlighted editorial note",
    shortcut: "Note",
    keywords: ["callout", "note", "aside", "info", "tip"],
  },
  {
    kind: "checklist_item",
    group: "Modular",
    label: "Checklist",
    description: "Interactive task item",
    shortcut: "[]",
    keywords: ["checklist", "todo", "task", "checkbox", "list"],
  },
  {
    kind: "code_block",
    group: "Modular",
    label: "Code Block",
    description: "Monospace code snippet",
    shortcut: "```",
    keywords: ["code", "snippet", "pre", "typescript"],
  },
  {
    kind: "horizontal_rule",
    group: "Modular",
    label: "Divider",
    description: "Subtle section rule",
    shortcut: "---",
    keywords: ["divider", "hr", "line", "separator", "rule"],
  },
  {
    kind: "image_block",
    group: "Modular",
    label: "Image",
    description: "Resizable visual frame",
    shortcut: "Img",
    keywords: ["image", "photo", "picture", "media", "figure"],
  },
]

const TURN_INTO_ITEMS: ReadonlyArray<{ readonly kind: BlockKind; readonly label: string }> = [
  { kind: "paragraph", label: "Paragraph" },
  { kind: "heading1", label: "Heading 1" },
  { kind: "heading2", label: "Heading 2" },
  { kind: "checklist_item", label: "Checklist" },
  { kind: "callout", label: "Callout" },
  { kind: "blockquote", label: "Quote" },
  { kind: "code_block", label: "Code Block" },
]

export const EditorOverlaysEvents = UiSchema.TaggedEnum({
  ToggledMark: { mark: MarkName },
  SubmittedLink: { href: Schema.String },
  RemovedLink: {},
  AddedBlock: { blockIndex: Schema.Finite },
  SelectedSlashItem: { kind: BlockKind, from: Schema.Finite, to: Schema.Finite },
  ClosedSlash: {},
  ConvertedBlock: { blockIndex: Schema.Finite, kind: BlockKind },
  MovedBlock: { blockIndex: Schema.Finite, direction: Schema.Literals(["up", "down"]) },
  DuplicatedBlock: { blockIndex: Schema.Finite },
  DeletedBlock: { blockIndex: Schema.Finite },
})

const BLOCK_ICONS: Record<BlockKind, IconName> = {
  paragraph: "paragraph",
  heading1: "heading1",
  heading2: "heading2",
  blockquote: "blockquote",
  callout: "callout",
  checklist_item: "checklist",
  code_block: "code",
  horizontal_rule: "divider",
  image_block: "image",
}

const EditorOverlaysProps = Schema.Struct({
  bubble: Schema.NullOr(SelectionBubbleInfo),
  activeLink: Schema.optionalKey(Schema.NullOr(ActiveLinkInfo)),
  slash: Schema.NullOr(SlashPickerInfo),
  activeBlock: Schema.NullOr(ActiveBlockInfo),
  shortcutsEnabled: Schema.Boolean,
})

const EditorOverlaysModel = Schema.Struct({
  linkBubbleKey: Schema.NullOr(Schema.String),
  linkDraft: Schema.String,
  dismissedBubbleKey: Schema.NullOr(Schema.String),
  dismissedLinkKey: Schema.NullOr(Schema.String),
  slashQueryKey: Schema.NullOr(Schema.String),
  slashActiveIndex: Schema.Finite,
  blockMenuBlockIndex: Schema.NullOr(Schema.Finite),
})

const EditorOverlaysMessage = UiSchema.TaggedEnum({
  PreservedSelection: {},
  ToggledMark: { mark: MarkName },
  OpenedLinkEditor: {},
  OpenedActiveLinkEditor: {},
  ClosedLinkEditor: {},
  ChangedLinkDraft: { value: Schema.String },
  SubmittedLink: { href: Schema.String },
  RemovedLink: {},
  ClickedAddBlock: { blockIndex: Schema.Finite },
  SelectedSlashItem: { kind: BlockKind },
  HoveredSlashItem: { index: Schema.Finite },
  MovedSlashSelection: { delta: Schema.Finite },
  ConfirmedActiveSlashItem: {},
  ClosedSlashPicker: {},
  ToggledBlockMenu: { blockIndex: Schema.Finite },
  ClosedBlockMenu: {},
  ConvertedBlock: { blockIndex: Schema.Finite, kind: BlockKind },
  MovedBlock: { blockIndex: Schema.Finite, direction: Schema.Literals(["up", "down"]) },
  DuplicatedBlock: { blockIndex: Schema.Finite },
  DeletedBlock: { blockIndex: Schema.Finite },
  PressedEscape: {},
})

export const EditorOverlays = Html.component({
  name: "TypespaceEditorOverlays",
  props: EditorOverlaysProps,
  model: EditorOverlaysModel,
  message: EditorOverlaysMessage,
  events: EditorOverlaysEvents,
}).make({
  subscriptions: ({ props, model }) => {
    if (!props.shortcutsEnabled) return []

    const hasSlash = props.slash !== null

    const hasDismissibleOverlay =
      isLinkEditorOpen(props, model) ||
      isActiveLinkEditorOpen(props, model) ||
      isBlockMenuOpen(props, model) ||
      isBubbleVisible(props, model) ||
      isActiveLinkVisible(props, model)

    if (!hasSlash && !hasDismissibleOverlay) return []

    return [
      HtmlSubscription.onDocument(
        "keydown",
        (payload) => {
          if (payload.composing) return undefined

          if (hasSlash) {
            if (payload.key === "ArrowUp") return EditorOverlaysMessage.MovedSlashSelection({ delta: -1 })

            if (payload.key === "ArrowDown") return EditorOverlaysMessage.MovedSlashSelection({ delta: 1 })

            if (payload.key === "Enter") return EditorOverlaysMessage.ConfirmedActiveSlashItem()

            if (payload.key === "Escape") return EditorOverlaysMessage.ClosedSlashPicker()
          }

          if (payload.key === "Escape") return EditorOverlaysMessage.PressedEscape()

          return undefined
        },
        { preventDefault: true, capture: true },
      ),
    ]
  },
  init: () => ({
    linkBubbleKey: null,
    linkDraft: "",
    dismissedBubbleKey: null,
    dismissedLinkKey: null,
    slashQueryKey: null,
    slashActiveIndex: 0,
    blockMenuBlockIndex: null,
  }),
  update: {
    PreservedSelection: ($) => $.model,
    ToggledMark: ($, payload) => $.emit(EditorOverlaysEvents.ToggledMark({ mark: payload.mark })),
    OpenedLinkEditor: ($) =>
      $.evolve({
        linkBubbleKey: bubbleKeyOf($.props.bubble),
        linkDraft: $.props.bubble?.linkHref ?? "",
      }),
    OpenedActiveLinkEditor: ($) =>
      $.evolve({
        linkBubbleKey: activeLinkKeyOf($.props.activeLink ?? null),
        linkDraft: $.props.activeLink?.href ?? "",
      }),
    ClosedLinkEditor: ($) => $.evolve({ linkBubbleKey: null, linkDraft: "" }),
    ChangedLinkDraft: ($, payload) => $.evolve({ linkDraft: payload.value }),
    SubmittedLink: ($, payload) =>
      $.evolve({ linkBubbleKey: null, linkDraft: "" }).emit(
        EditorOverlaysEvents.SubmittedLink({ href: payload.href.trim() }),
      ),
    RemovedLink: ($) =>
      $.evolve({ linkBubbleKey: null, linkDraft: "" }).emit(EditorOverlaysEvents.RemovedLink()),
    ClickedAddBlock: ($, payload) =>
      $.evolve({ blockMenuBlockIndex: null }).emit(
        EditorOverlaysEvents.AddedBlock({ blockIndex: payload.blockIndex }),
      ),
    SelectedSlashItem: ($, payload) => {
      const slash = $.props.slash

      if (slash === null) return $.model

      return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
        EditorOverlaysEvents.SelectedSlashItem({
          kind: payload.kind,
          from: slash.from,
          to: slash.to,
        }),
      )
    },
    HoveredSlashItem: ($, payload) =>
      $.evolve({
        slashQueryKey: slashKeyOf($.props.slash),
        slashActiveIndex: payload.index,
      }),
    MovedSlashSelection: ($, payload) => {
      const slash = $.props.slash

      if (slash === null) return $.model

      const count = filterSlashItems(slash.query).length

      if (count === 0) return $.model

      const currentIndex = resolveSlashActiveIndex($.props, $.model)
      const nextIndex = (currentIndex + payload.delta + count) % count

      return $.evolve({
        slashQueryKey: slashKeyOf(slash),
        slashActiveIndex: nextIndex,
      })
    },
    ConfirmedActiveSlashItem: ($) => {
      const slash = $.props.slash

      if (slash === null) return $.model

      const items = filterSlashItems(slash.query)
      const currentIndex = resolveSlashActiveIndex($.props, $.model)
      const picked = items[currentIndex] ?? items[0]

      if (!picked) {
        return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
          EditorOverlaysEvents.ClosedSlash(),
        )
      }

      return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
        EditorOverlaysEvents.SelectedSlashItem({
          kind: picked.kind,
          from: slash.from,
          to: slash.to,
        }),
      )
    },
    ClosedSlashPicker: ($) =>
      $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(EditorOverlaysEvents.ClosedSlash()),
    ToggledBlockMenu: ($, payload) => {
      if ($.props.activeBlock?.index !== payload.blockIndex) return $.model

      return $.evolve({
        blockMenuBlockIndex:
          $.model.blockMenuBlockIndex === payload.blockIndex ? null : payload.blockIndex,
      })
    },
    ClosedBlockMenu: ($) => $.evolve({ blockMenuBlockIndex: null }),
    ConvertedBlock: ($, payload) =>
      $.evolve({ blockMenuBlockIndex: null }).emit(
        EditorOverlaysEvents.ConvertedBlock({ blockIndex: payload.blockIndex, kind: payload.kind }),
      ),
    MovedBlock: ($, payload) =>
      $.evolve({ blockMenuBlockIndex: null }).emit(
        EditorOverlaysEvents.MovedBlock({
          blockIndex: payload.blockIndex,
          direction: payload.direction,
        }),
      ),
    DuplicatedBlock: ($, payload) =>
      $.evolve({ blockMenuBlockIndex: null }).emit(
        EditorOverlaysEvents.DuplicatedBlock({ blockIndex: payload.blockIndex }),
      ),
    DeletedBlock: ($, payload) =>
      $.evolve({ blockMenuBlockIndex: null }).emit(
        EditorOverlaysEvents.DeletedBlock({ blockIndex: payload.blockIndex }),
      ),
    PressedEscape: ($) => {
      if (isLinkEditorOpen($.props, $.model) || isActiveLinkEditorOpen($.props, $.model)) {
        return $.evolve({ linkBubbleKey: null, linkDraft: "" })
      }

      if (isBlockMenuOpen($.props, $.model)) {
        return $.evolve({ blockMenuBlockIndex: null })
      }

      if ($.props.slash !== null) {
        return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
          EditorOverlaysEvents.ClosedSlash(),
        )
      }

      if (isBubbleVisible($.props, $.model)) {
        return $.evolve({ dismissedBubbleKey: bubbleKeyOf($.props.bubble) })
      }

      if (isActiveLinkVisible($.props, $.model)) {
        return $.evolve({ dismissedLinkKey: activeLinkKeyOf($.props.activeLink ?? null) })
      }

      return $.model
    },
  },
  view: (h, model) => {
    const props = h.props
    const bubbleVisible = isBubbleVisible(props, model)
    const activeLinkVisible = isActiveLinkVisible(props, model)
    const linkOpen = isLinkEditorOpen(props, model)
    const activeLinkEditOpen = isActiveLinkEditorOpen(props, model)
    const blockMenuOpen = isBlockMenuOpen(props, model)
    const slashActiveIndex = resolveSlashActiveIndex(props, model)
    const activeLink = props.activeLink ?? null

    return h.div
      .class("contents")
      .children(
        blockMenuOpen &&
          h.div
            .key("block-menu-backdrop")
            .attr("aria-hidden", "true")
            .class("fixed inset-0 z-40")
            .on("click", () => EditorOverlaysMessage.ClosedBlockMenu()),
        props.activeBlock !== null &&
          props.slash === null &&
          !bubbleVisible &&
          renderBlockGutter(h, props.activeBlock, blockMenuOpen),
        bubbleVisible &&
          props.bubble !== null &&
          renderSelectionBubble(h, props.bubble, linkOpen, model.linkDraft),
        activeLinkVisible &&
          activeLink !== null &&
          renderActiveLinkPill(h, activeLink, activeLinkEditOpen, model.linkDraft),
        props.slash !== null &&
          renderSlashPicker(h, props.slash, slashActiveIndex),
      )
  },
})

export function filterSlashItems(query: string): ReadonlyArray<SlashItem> {
  const normalized = query.trim().toLowerCase()

  if (normalized.length === 0) return SLASH_ITEMS

  return SLASH_ITEMS.filter(
    (item) =>
      item.label.toLowerCase().includes(normalized) ||
      item.description.toLowerCase().includes(normalized) ||
      item.kind.toLowerCase().includes(normalized) ||
      item.keywords.some((kw) => kw.includes(normalized)),
  )
}

function isTextConvertible(kind: BlockKind): boolean {
  return (
    kind === "paragraph" ||
    kind === "heading1" ||
    kind === "heading2" ||
    kind === "blockquote" ||
    kind === "callout" ||
    kind === "checklist_item" ||
    kind === "code_block"
  )
}

function bubbleKeyOf(bubble: SelectionBubbleInfo | null): string | null {
  return bubble !== null ? `${bubble.from}:${bubble.to}` : null
}

function activeLinkKeyOf(activeLink: ActiveLinkInfo | null): string | null {
  return activeLink !== null ? `link:${activeLink.from}:${activeLink.to}:${activeLink.href}` : null
}

function slashKeyOf(slash: SlashPickerInfo | null): string | null {
  return slash !== null ? `${slash.blockIndex}:${slash.from}:${slash.query}` : null
}

function isBubbleVisible(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): boolean {
  const key = bubbleKeyOf(props.bubble)

  return key !== null && model.dismissedBubbleKey !== key
}

function isActiveLinkVisible(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): boolean {
  if (props.bubble !== null || props.slash !== null) return false

  const key = activeLinkKeyOf(props.activeLink ?? null)

  return key !== null && model.dismissedLinkKey !== key
}

function isLinkEditorOpen(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): boolean {
  const key = bubbleKeyOf(props.bubble)

  return key !== null && model.linkBubbleKey === key
}

function isActiveLinkEditorOpen(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): boolean {
  const key = activeLinkKeyOf(props.activeLink ?? null)

  return key !== null && model.linkBubbleKey === key
}

function resolveSlashActiveIndex(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): number {
  const key = slashKeyOf(props.slash)

  return key !== null && model.slashQueryKey === key ? model.slashActiveIndex : 0
}

function isBlockMenuOpen(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
): boolean {
  if (!props.shortcutsEnabled) return false

  return props.activeBlock !== null && model.blockMenuBlockIndex === props.activeBlock.index
}

function gutterTopOffset(kind: BlockKind): number {
  if (kind === "heading1") return 6

  if (kind === "callout" || kind === "code_block") return 12

  if (kind === "horizontal_rule") return -12

  return 2
}

function formatDisplayHref(href: string): string {
  const stripped = href.replace(/^https?:\/\//i, "").replace(/\/$/, "")

  return stripped.length > 0 ? stripped : href
}

function renderInlineLinkForm(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  linkDraft: string,
  hasLink: boolean,
) {
  return h.div
    .class(
      "typespace-pop flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]",
    )
    .children(
      h.input
        .attr("type", "url")
        .attr("placeholder", "https://...")
        .attr("aria-label", "Link URL")
        .class(
          "w-48 h-6 px-2 rounded bg-white/10 text-xs text-[var(--ed-bubble-ink)] placeholder:text-white/40 border border-white/10 focus:outline-none focus:border-[var(--ed-accent)]",
        )
        .onMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .value(linkDraft)
        .on("input", (payload) => EditorOverlaysMessage.ChangedLinkDraft({ value: payload.value }))
        .on(
          "keydown",
          (payload) => {
            if (payload.composing) return undefined

            if (payload.key === "Enter") return EditorOverlaysMessage.SubmittedLink({ href: linkDraft })

            if (payload.key === "Escape") return EditorOverlaysMessage.ClosedLinkEditor()

            return undefined
          },
          { preventDefault: true },
        ),
      h.button
        .attr("type", "button")
        .class("h-6 px-2 rounded text-xs font-medium bg-[var(--ed-accent)] text-white hover:opacity-90 cursor-pointer")
        .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
        .on("click", EditorOverlaysMessage.SubmittedLink({ href: linkDraft }))
        .children("Apply"),
      hasLink &&
        h.button
          .attr("type", "button")
          .class("h-6 px-2 rounded text-xs text-white/75 hover:bg-[var(--ed-bubble-hover)] cursor-pointer")
          .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
          .on("click", EditorOverlaysMessage.RemovedLink())
          .children("Unlink"),
      h.button
        .attr("type", "button")
        .attr("aria-label", "Close link editor")
        .class("h-6 w-6 rounded text-xs text-white/60 hover:bg-[var(--ed-bubble-hover)] cursor-pointer")
        .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
        .on("click", EditorOverlaysMessage.ClosedLinkEditor())
        .children("×"),
    )
}

function renderSelectionBubble(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  bubble: SelectionBubbleInfo,
  linkEditorOpen: boolean,
  linkDraft: string,
) {
  const isMarkActive = (mark: MarkName) => bubble.marks.includes(mark)
  const hasLink = bubble.linkHref !== null && bubble.linkHref.length > 0
  const placeBelow = bubble.placement === "below"

  const markButtonClass = (active: boolean) =>
    active
      ? "h-6 min-w-6 px-1.5 rounded-md inline-flex items-center justify-center text-xs font-medium bg-[var(--ed-bubble-hover)] text-[var(--ed-accent)] cursor-pointer transition-colors"
      : "h-6 min-w-6 px-1.5 rounded-md inline-flex items-center justify-center text-xs font-medium text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors"

  const renderMarkButton = (mark: MarkName, label: string, extraClass: string) =>
    h.button
      .key(mark)
      .attr("type", "button")
      .attr("aria-pressed", isMarkActive(mark) ? "true" : "false")
      .class(markButtonClass(isMarkActive(mark)), extraClass)
      .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
      .on("click", EditorOverlaysMessage.ToggledMark({ mark }))
      .children(label)

  return h.div
    .attr("role", "toolbar")
    .attr("aria-label", "Selection formatting")
    .class("absolute z-40 flex flex-col items-center gap-1.5")
    .style({
      left: `${bubble.x}px`,
      top: `${bubble.y}px`,
      transform: placeBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
    })
    .children(
      h.div
        .class(
          "typespace-pop flex items-center gap-0.5 px-1.5 py-1 rounded-lg bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]",
        )
        .onMount(MountToolbarFocus({}))
        .children(
          renderMarkButton("bold", "B", "font-bold"),
          renderMarkButton("italic", "I", "italic"),
          renderMarkButton("underline", "U", "underline"),
          renderMarkButton("strike", "S", "line-through"),
          h.span.attr("aria-hidden", "true").class("w-px h-3.5 bg-[var(--ed-bubble-border)] mx-0.5"),
          renderMarkButton("code", "</>", "font-mono text-[11px]"),
          h.button
            .key("highlight")
            .attr("type", "button")
            .attr("aria-label", "Highlight")
            .attr("title", "Highlight")
            .attr("aria-pressed", isMarkActive("highlight") ? "true" : "false")
            .class(markButtonClass(isMarkActive("highlight")), "w-6 px-0")
            .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
            .on("click", EditorOverlaysMessage.ToggledMark({ mark: "highlight" }))
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("w-2.5 h-2.5 rounded-full bg-[var(--ed-highlight)] border border-white/30"),
            ),
          h.button
            .key("link")
            .attr("type", "button")
            .attr("aria-label", "Link")
            .attr("title", hasLink ? "Edit link" : "Add link")
            .attr("aria-pressed", hasLink || linkEditorOpen ? "true" : "false")
            .class(markButtonClass(hasLink || linkEditorOpen), "w-6 px-0")
            .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
            .on(
              "click",
              linkEditorOpen
                ? EditorOverlaysMessage.ClosedLinkEditor()
                : EditorOverlaysMessage.OpenedLinkEditor(),
            )
            .children(renderIcon(h, "link", { size: 13 })),
        ),
      linkEditorOpen && renderInlineLinkForm(h, linkDraft, hasLink),
    )
}

function renderActiveLinkPill(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  activeLink: ActiveLinkInfo,
  editing: boolean,
  linkDraft: string,
) {
  const placeAbove = activeLink.placement === "above"
  const safeHref = isSafeLinkHref(activeLink.href)

  return h.div
    .attr("role", "group")
    .attr("aria-label", "Link actions")
    .class("absolute z-40 flex flex-col items-center gap-1.5")
    .style({
      left: `${activeLink.x}px`,
      top: `${activeLink.y}px`,
      transform: placeAbove ? "translate(-50%, -100%)" : "translate(-50%, 0)",
    })
    .children(
      editing
        ? renderInlineLinkForm(h, linkDraft, true)
        : h.div
            .class(
              "typespace-pop flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-lg bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)] text-xs",
            )
            .children(
              safeHref
                ? h.a
                    .attr("href", activeLink.href)
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer")
                    .attr("title", `Open ${activeLink.href}`)
                    .class(
                      "inline-flex items-center gap-1.5 max-w-[200px] text-[11.5px] text-[var(--ed-bubble-ink)] hover:text-[var(--ed-accent)] transition-colors",
                    )
                    .children(
                      h.span.class("truncate").children(formatDisplayHref(activeLink.href)),
                      renderIcon(h, "externalLink", { size: 11 }),
                    )
                : h.span
                    .class("max-w-[200px] truncate text-[11.5px] text-[var(--ed-bubble-ink)]/70")
                    .children(formatDisplayHref(activeLink.href)),
              h.span.attr("aria-hidden", "true").class("w-px h-3.5 bg-[var(--ed-bubble-border)] mx-0.5"),
              h.button
                .attr("type", "button")
                .attr("aria-label", "Edit link")
                .attr("title", "Edit link")
                .class(
                  "w-6 h-6 rounded-md inline-flex items-center justify-center text-[var(--ed-bubble-ink)]/80 hover:text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors",
                )
                .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                .on("click", EditorOverlaysMessage.OpenedActiveLinkEditor())
                .children(renderIcon(h, "edit", { size: 12 })),
              h.button
                .attr("type", "button")
                .attr("aria-label", "Remove link")
                .attr("title", "Remove link")
                .class(
                  "w-6 h-6 rounded-md inline-flex items-center justify-center text-[var(--ed-bubble-ink)]/80 hover:text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors",
                )
                .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                .on("click", EditorOverlaysMessage.RemovedLink())
                .children(renderIcon(h, "unlink", { size: 12 })),
            ),
    )
}

function renderSlashPicker(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  slash: SlashPickerInfo,
  activeIndex: number,
) {
  const items = filterSlashItems(slash.query)
  const indexed = items.map((item, idx) => ({ item, idx }))
  const textEntries = indexed.flatMap((entry) => (entry.item.group === "Text" ? [entry] : []))
  const modularEntries = indexed.flatMap((entry) => (entry.item.group === "Modular" ? [entry] : []))
  const placeAbove = slash.placement === "above"

  const renderItemRow = (entry: { readonly item: SlashItem; readonly idx: number }) => {
    const active = entry.idx === activeIndex

    return h.button
      .key(entry.item.kind)
      .attr("type", "button")
      .attr("role", "option")
      .attr("tabindex", "-1")
      .attr("aria-selected", active ? "true" : "false")
      .class(
        active
          ? "w-full px-2 py-1.5 rounded-lg flex items-center gap-2.5 text-left bg-[var(--ed-subtle-hover)]/75 text-[var(--ed-ink)] cursor-pointer transition-colors"
          : "w-full px-2 py-1.5 rounded-lg flex items-center gap-2.5 text-left text-[var(--ed-ink-2)] cursor-pointer transition-colors",
      )
      .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
      .on("click", EditorOverlaysMessage.SelectedSlashItem({ kind: entry.item.kind }))
      .on("pointerenter", EditorOverlaysMessage.HoveredSlashItem({ index: entry.idx }))
      .children(
        h.span
          .class(
            "w-6 h-6 rounded-md shrink-0 flex items-center justify-center border border-[var(--ed-border)] transition-colors",
            active
              ? "bg-[var(--ed-elevated)] text-[var(--ed-ink)]"
              : "bg-[var(--ed-subtle)]/50 text-[var(--ed-ink-2)]",
          )
          .children(renderIcon(h, BLOCK_ICONS[entry.item.kind])),
        h.div
          .class("flex-1 min-w-0")
          .children(
            h.div.class("text-xs font-medium leading-tight text-[var(--ed-ink)] truncate").children(entry.item.label),
            h.div.class("text-[11px] leading-tight text-[var(--ed-ink-muted)] truncate").children(entry.item.description),
          ),
        h.span
          .class("text-[11px] font-mono text-[var(--ed-ink-muted)] shrink-0 pr-0.5")
          .children(entry.item.shortcut),
      )
  }

  const renderGroupSection = (
    title: string,
    entries: ReadonlyArray<{ readonly item: SlashItem; readonly idx: number }>,
  ) => {
    if (entries.length === 0) return false

    return h.div
      .key(title)
      .class("py-1")
      .children(
        h.div
          .class("px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ed-ink-muted)]")
          .children(title),
        ...entries.map(renderItemRow),
      )
  }

  return h.div
    .class(
      "typespace-pop absolute z-40 w-64 rounded-xl bg-[var(--ed-elevated)] border border-[var(--ed-border)] shadow-[var(--ed-shadow-pop)] overflow-hidden",
      placeAbove ? "origin-bottom-left" : "origin-top-left",
    )
    .style({
      left: `${slash.x}px`,
      top: `${slash.y}px`,
      transform: placeAbove ? "translateY(-100%)" : undefined,
    })
    .children(
      h.div
        .class("px-3 py-1.5 border-b border-[var(--ed-border)] flex items-center justify-between")
        .children(
          h.span
            .class("text-[11px] font-mono text-[var(--ed-ink-2)]")
            .children(`/${slash.query}`),
          h.button
            .attr("type", "button")
            .attr("tabindex", "-1")
            .attr("aria-label", "Close slash picker")
            .attr("title", "Close (Esc)")
            .class(
              "w-5 h-5 rounded-md inline-flex items-center justify-center text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer transition-colors",
            )
            .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
            .on("click", EditorOverlaysMessage.ClosedSlashPicker())
            .children(renderIcon(h, "close", { size: 12 })),
        ),
      h.div
        .attr("aria-live", "polite")
        .attr("aria-atomic", "true")
        .class("sr-only")
        .children(
          items.length === 0
            ? "No matching blocks"
            : `${items[activeIndex]?.label ?? items[0]?.label ?? ""} selected, ${items.length} options`,
        ),
      h.div
        .attr("role", "listbox")
        .attr("aria-label", "Insert block")
        .class("max-h-72 overflow-y-auto typespace-scroll overscroll-contain p-1.5")
        .onMount(MountScrollActiveOption({ activeIndex }))
        .children(
          items.length === 0
            ? h.div.class("px-2.5 py-4 text-center text-xs text-[var(--ed-ink-muted)]").children("No matching blocks")
            : false,
          renderGroupSection("Text", textEntries),
          renderGroupSection("Modular", modularEntries),
        ),
    )
}

function renderBlockGutter(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  activeBlock: ActiveBlockInfo,
  menuOpen: boolean,
) {
  const blockIndex = activeBlock.index
  const canMoveUp = blockIndex > 0
  const canMoveDown = blockIndex < activeBlock.blockCount - 1

  return h.div
    .attr("data-block-gutter", "true")
    .class(
      "typespace-gutter absolute flex items-center gap-0.5 pr-2 select-none",
      menuOpen ? "z-50" : "z-30",
    )
    .style({
      top: `${activeBlock.top + gutterTopOffset(activeBlock.kind)}px`,
      left: `${activeBlock.left - 48}px`,
    })
    .children(
      h.button
        .attr("type", "button")
        .attr("aria-label", "Add block")
        .attr("title", "Add text block below")
        .class(
          "w-6 h-6 rounded-md flex items-center justify-center text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer transition-colors",
        )
        .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
        .on("click", EditorOverlaysMessage.ClickedAddBlock({ blockIndex }))
        .children(renderIcon(h, "plus")),
      h.button
        .attr("type", "button")
        .attr("aria-label", "Block options")
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", menuOpen ? "true" : "false")
        .attr("title", "Drag to reorder · Click for options")
        .class(
          menuOpen
            ? "w-6 h-6 rounded-md flex items-center justify-center text-[var(--ed-ink)] bg-[var(--ed-subtle-hover)] cursor-grab active:cursor-grabbing transition-colors"
            : "w-6 h-6 rounded-md flex items-center justify-center text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-grab active:cursor-grabbing transition-colors",
        )
        .draggable({ [BLOCK_DRAG_MIME]: String(blockIndex) }, { effectAllowed: "move" })
        .on("click", EditorOverlaysMessage.ToggledBlockMenu({ blockIndex }))
        .on(
          "keydown",
          (payload) =>
            !menuOpen && payload.key === "ArrowDown"
              ? EditorOverlaysMessage.ToggledBlockMenu({ blockIndex })
              : undefined,
          { preventDefault: true },
        )
        .children(renderIcon(h, "grip")),
      menuOpen &&
        h.div
          .attr("role", "menu")
          .attr("aria-label", "Block actions")
          .class(
            "typespace-pop origin-top-left absolute left-0 top-7 w-52 max-h-[70vh] overflow-y-auto typespace-scroll overscroll-contain rounded-xl bg-[var(--ed-elevated)] border border-[var(--ed-border)] shadow-[var(--ed-shadow-pop)] p-1.5 z-50",
          )
          .onMount(MountMenuFocus({}))
          .on("keydown", (payload) =>
            payload.key === "Tab" ? EditorOverlaysMessage.PressedEscape() : undefined,
          )
          .children(
            isTextConvertible(activeBlock.kind) &&
              h.div
                .attr("role", "group")
                .attr("aria-label", "Turn into")
                .class("pb-1.5 mb-1.5 border-b border-[var(--ed-border)]")
                .children(
                  h.div
                    .class("px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ed-ink-muted)]")
                    .children("Turn into"),
                  h.div
                    .class("space-y-0.5")
                    .children(
                      ...TURN_INTO_ITEMS.map((item) => {
                        const active = item.kind === activeBlock.kind

                        return h.button
                          .key(item.kind)
                          .attr("type", "button")
                          .attr("role", "menuitemradio")
                          .attr("aria-checked", active ? "true" : "false")
                          .class(
                            "w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-left text-xs hover:bg-[var(--ed-subtle-hover)] cursor-pointer transition-colors",
                            active
                              ? "text-[var(--ed-ink)] font-medium"
                              : "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)]",
                          )
                          .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                          .on("click", EditorOverlaysMessage.ConvertedBlock({ blockIndex, kind: item.kind }))
                          .children(
                            h.span
                              .class("flex items-center gap-2 min-w-0")
                              .children(
                                renderIcon(h, BLOCK_ICONS[item.kind], { size: 13 }),
                                h.span.class("truncate").children(item.label),
                              ),
                            active &&
                              h.span
                                .class("text-[var(--ed-accent)] shrink-0")
                                .children(renderIcon(h, "check", { size: 12 })),
                          )
                      }),
                    ),
                ),
            h.div
              .class("space-y-0.5")
              .children(
                h.button
                  .attr("type", "button")
                  .attr("role", "menuitem")
                  .disabled(!canMoveUp)
                  .class(
                    canMoveUp
                      ? "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-ink-2)] hover:bg-[var(--ed-subtle-hover)] hover:text-[var(--ed-ink)] cursor-pointer"
                      : "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-ink-muted)] opacity-45 cursor-not-allowed",
                  )
                  .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                  .on("click", () =>
                    canMoveUp
                      ? EditorOverlaysMessage.MovedBlock({ blockIndex, direction: "up" })
                      : undefined,
                  )
                  .children(renderIcon(h, "arrowUp"), "Move up"),
                h.button
                  .attr("type", "button")
                  .attr("role", "menuitem")
                  .disabled(!canMoveDown)
                  .class(
                    canMoveDown
                      ? "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-ink-2)] hover:bg-[var(--ed-subtle-hover)] hover:text-[var(--ed-ink)] cursor-pointer"
                      : "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-ink-muted)] opacity-45 cursor-not-allowed",
                  )
                  .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                  .on("click", () =>
                    canMoveDown
                      ? EditorOverlaysMessage.MovedBlock({ blockIndex, direction: "down" })
                      : undefined,
                  )
                  .children(renderIcon(h, "arrowDown"), "Move down"),
                h.button
                  .attr("type", "button")
                  .attr("role", "menuitem")
                  .class(
                    "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-ink-2)] hover:bg-[var(--ed-subtle-hover)] hover:text-[var(--ed-ink)] cursor-pointer",
                  )
                  .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                  .on("click", EditorOverlaysMessage.DuplicatedBlock({ blockIndex }))
                  .children(renderIcon(h, "duplicate"), "Duplicate"),
              ),
            h.div
              .class("mt-1.5 pt-1.5 border-t border-[var(--ed-border)]")
              .children(
                h.button
                  .attr("type", "button")
                  .attr("role", "menuitem")
                  .class(
                    "w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs text-[var(--ed-accent)] hover:bg-[var(--ed-accent-soft)] cursor-pointer",
                  )
                  .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
                  .on("click", EditorOverlaysMessage.DeletedBlock({ blockIndex }))
                  .children(renderIcon(h, "trash"), "Delete"),
              ),
          ),
    )
}
