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

import { uiButton } from "../../primitives/button.ts"

import { floatingPill } from "../../primitives/floating-pill.ts"

import { iconButton } from "../../primitives/icon-button.ts"

import { menuRow, menuSectionLabel, popoverSurface } from "../../primitives/popover.ts"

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
  return floatingPill(h, { className: "gap-1.5 px-2 py-1.5" }).children(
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
    uiButton(h, {
      variant: "accent",
      size: "xs",
      onClick: EditorOverlaysMessage.SubmittedLink({ href: linkDraft }),
    })
      .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
      .children("Apply"),
    hasLink &&
      h.button
        .attr("type", "button")
        .class("h-6 px-2 rounded text-xs text-white/75 hover:bg-[var(--ed-bubble-hover)] cursor-pointer")
        .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })
        .on("click", EditorOverlaysMessage.RemovedLink())
        .children("Unlink"),
    iconButton(h, {
      icon: "close",
      iconOptions: { size: 12 },
      label: "Close link editor",
      size: "sm",
      tone: "bubble",
      onClick: EditorOverlaysMessage.ClosedLinkEditor(),
    }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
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
      floatingPill(h, { className: "gap-0.5 px-1.5 py-1" })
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
          iconButton(h, {
            icon: "link",
            iconOptions: { size: 13 },
            label: "Link",
            title: hasLink ? "Edit link" : "Add link",
            size: "sm",
            tone: "bubble",
            active: hasLink || linkEditorOpen,
            pressed: hasLink || linkEditorOpen,
            onClick: linkEditorOpen
              ? EditorOverlaysMessage.ClosedLinkEditor()
              : EditorOverlaysMessage.OpenedLinkEditor(),
          })
            .key("link")
            .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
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
        : floatingPill(h, { className: "gap-1 pl-2.5 pr-1 py-1 text-xs" }).children(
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
            iconButton(h, {
              icon: "edit",
              iconOptions: { size: 12 },
              label: "Edit link",
              title: "Edit link",
              size: "sm",
              tone: "bubble",
              onClick: EditorOverlaysMessage.OpenedActiveLinkEditor(),
            }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
            iconButton(h, {
              icon: "unlink",
              iconOptions: { size: 12 },
              label: "Remove link",
              title: "Remove link",
              size: "sm",
              tone: "bubbleDanger",
              onClick: EditorOverlaysMessage.RemovedLink(),
            }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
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

  const renderItemRow = (entry: { readonly item: SlashItem; readonly idx: number }) =>
    menuRow(h, {
      label: entry.item.label,
      description: entry.item.description,
      icon: BLOCK_ICONS[entry.item.kind],
      iconBox: true,
      role: "option",
      active: entry.idx === activeIndex,
      hint: entry.item.shortcut,
      onClick: EditorOverlaysMessage.SelectedSlashItem({ kind: entry.item.kind }),
      onPointerEnter: EditorOverlaysMessage.HoveredSlashItem({ index: entry.idx }),
    })
      .key(entry.item.kind)
      .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true })

  const renderGroupSection = (
    title: string,
    entries: ReadonlyArray<{ readonly item: SlashItem; readonly idx: number }>,
  ) => {
    if (entries.length === 0) return false

    return h.div
      .key(title)
      .class("py-1")
      .children(menuSectionLabel(h, title, "px-2.5 py-1"), ...entries.map(renderItemRow))
  }

  return popoverSurface(h, {
    className: placeAbove
      ? "absolute z-40 w-64 overflow-hidden origin-bottom-left"
      : "absolute z-40 w-64 overflow-hidden origin-top-left",
  })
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
          iconButton(h, {
            icon: "close",
            iconOptions: { size: 12 },
            label: "Close slash picker",
            title: "Close (Esc)",
            size: "xs",
            tone: "muted",
            onClick: EditorOverlaysMessage.ClosedSlashPicker(),
          })
            .attr("tabindex", "-1")
            .on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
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
      iconButton(h, {
        icon: "plus",
        label: "Add block",
        title: "Add text block below",
        size: "sm",
        tone: "muted",
        onClick: EditorOverlaysMessage.ClickedAddBlock({ blockIndex }),
      }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
      iconButton(h, {
        icon: "grip",
        label: "Block options",
        title: "Drag to reorder · Click for options",
        size: "sm",
        tone: "muted",
        active: menuOpen,
        cursor: "grab",
        onClick: EditorOverlaysMessage.ToggledBlockMenu({ blockIndex }),
      })
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", menuOpen ? "true" : "false")
        .draggable({ [BLOCK_DRAG_MIME]: String(blockIndex) }, { effectAllowed: "move" })
        .on(
          "keydown",
          (payload) =>
            !menuOpen && payload.key === "ArrowDown"
              ? EditorOverlaysMessage.ToggledBlockMenu({ blockIndex })
              : undefined,
          { preventDefault: true },
        ),
      menuOpen &&
        popoverSurface(h, {
          role: "menu",
          label: "Block actions",
          className:
            "origin-top-left absolute left-0 top-7 w-52 max-h-[70vh] overflow-y-auto typespace-scroll overscroll-contain p-1.5 z-50",
        })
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
                  menuSectionLabel(h, "Turn into"),
                  h.div
                    .class("space-y-0.5")
                    .children(
                      ...TURN_INTO_ITEMS.map((item) =>
                        menuRow(h, {
                          label: item.label,
                          icon: BLOCK_ICONS[item.kind],
                          iconOptions: { size: 13 },
                          role: "menuitemradio",
                          checked: item.kind === activeBlock.kind,
                          onClick: EditorOverlaysMessage.ConvertedBlock({ blockIndex, kind: item.kind }),
                        })
                          .key(item.kind)
                          .on("mousedown", EditorOverlaysMessage.PreservedSelection(), {
                            preventDefault: true,
                          }),
                      ),
                    ),
                ),
            h.div
              .class("space-y-0.5")
              .children(
                menuRow(h, {
                  label: "Move up",
                  icon: "arrowUp",
                  disabled: !canMoveUp,
                  onClick: () =>
                    canMoveUp
                      ? EditorOverlaysMessage.MovedBlock({ blockIndex, direction: "up" })
                      : undefined,
                }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
                menuRow(h, {
                  label: "Move down",
                  icon: "arrowDown",
                  disabled: !canMoveDown,
                  onClick: () =>
                    canMoveDown
                      ? EditorOverlaysMessage.MovedBlock({ blockIndex, direction: "down" })
                      : undefined,
                }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
                menuRow(h, {
                  label: "Duplicate",
                  icon: "duplicate",
                  onClick: EditorOverlaysMessage.DuplicatedBlock({ blockIndex }),
                }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
              ),
            h.div
              .class("mt-1.5 pt-1.5 border-t border-[var(--ed-border)]")
              .children(
                menuRow(h, {
                  label: "Delete",
                  icon: "trash",
                  destructive: true,
                  onClick: EditorOverlaysMessage.DeletedBlock({ blockIndex }),
                }).on("mousedown", EditorOverlaysMessage.PreservedSelection(), { preventDefault: true }),
              ),
          ),
    )
}
