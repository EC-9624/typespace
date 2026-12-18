import { Schema, Stream } from "effect"

import { Subscription, UiSchema } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import {
  type BlockCategory,
  type BlockDescriptor,
  BlockKind,
  TURN_INTO_BLOCKS,
  filterBlockRegistry,
} from "../../../../shared/domain/blocks.ts"

import { isSafeLinkHref, normalizeLinkHref } from "../../../../shared/domain/url.ts"

import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  BLOCK_DRAG_MIME,
  MarkName,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../../editor/contract.ts"

import {
  MountAutoFocus,
  MountScrollActiveOption,
  MountToolbarFocus,
} from "../../mount/a11y-mount.ts"
import { uiButton } from "../../primitives/button.ts"
import { floatingPill } from "../../primitives/floating-pill.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"
import { menuPopover, menuRow, menuSectionLabel, popoverSurface } from "../../primitives/popover.ts"

const SLASH_CATEGORIES: ReadonlyArray<{
  readonly category: BlockCategory
  readonly title: string
}> = [
  { category: "text", title: "Text" },
  { category: "structure", title: "Structure" },
  { category: "media", title: "Media" },
]

const TEXT_CONVERTIBLE_KINDS: ReadonlySet<BlockKind> = new Set(
  TURN_INTO_BLOCKS.map((entry) => entry.id),
)

const GUTTER_TOP_OFFSETS: Partial<Record<BlockKind, number>> = {
  heading1: 6,
  callout: 12,
  code_block: 12,
  horizontal_rule: -12,
}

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

const EditorOverlaysProps = Schema.Struct({
  bubble: Schema.NullOr(SelectionBubbleInfo),
  activeLink: Schema.NullOr(ActiveLinkInfo),
  slash: Schema.NullOr(SlashPickerInfo),
  activeBlock: Schema.NullOr(ActiveBlockInfo),
  shortcutsEnabled: Schema.Boolean,
})

const EditorOverlaysModel = Schema.Struct({
  linkBubbleKey: Schema.NullOr(Schema.String),
  linkDraft: Schema.String,
  linkInvalid: Schema.Boolean,
  dismissedBubbleKey: Schema.NullOr(Schema.String),
  dismissedLinkKey: Schema.NullOr(Schema.String),
  slashQueryKey: Schema.NullOr(Schema.String),
  slashActiveIndex: Schema.Finite,
  blockMenuBlockIndex: Schema.NullOr(Schema.Finite),
})

const EditorOverlaysMessage = UiSchema.TaggedEnum({
  Dispatched: { event: EditorOverlaysEvents },
  OpenedLinkEditor: {},
  ClosedLinkEditor: {},
  ChangedLinkDraft: { value: Schema.String },
  SubmittedLink: { href: Schema.String },
  RemovedLink: {},
  SelectedSlashItem: { kind: BlockKind },
  HoveredSlashItem: { index: Schema.Finite },
  MovedSlashSelection: { delta: Schema.Finite },
  ConfirmedActiveSlashItem: {},
  ClosedSlashPicker: {},
  ToggledBlockMenu: { blockIndex: Schema.Finite },
  ClosedBlockMenu: {},
  PressedEscape: {},
  ReconciledProps: {},
})

export const EditorOverlays = Html.component({
  name: "TypespaceEditorOverlays",
  props: EditorOverlaysProps,
  model: EditorOverlaysModel,
  message: EditorOverlaysMessage,
  events: EditorOverlaysEvents,
}).make({
  subscriptions: (ctx) => {
    const state = deriveOverlayState(ctx.props, ctx.model)
    const hasSlash = ctx.props.slash !== null

    const staleResetSub =
      hasStaleOverlayState(ctx.model, state) &&
      Subscription.make(
        "Typespace.EditorOverlays.ResetStale",
        [
          state.bubbleKey ?? "",
          state.activeLinkKey ?? "",
          state.slashKey ?? "",
          ctx.props.activeBlock?.index ?? -1,
          ctx.props.shortcutsEnabled,
        ],
        () => Stream.make(EditorOverlaysMessage.ReconciledProps()),
      )

    const shouldListenKeydown =
      ctx.props.shortcutsEnabled &&
      (hasSlash ||
        state.linkEditorOpen ||
        state.blockMenuOpen ||
        state.bubbleVisible ||
        state.activeLinkVisible)

    const keydownSub =
      shouldListenKeydown &&
      HtmlSubscription.onDocument(
        "keydown",
        (payload) => {
          if (payload.composing) return undefined

          if (hasSlash) {
            if (payload.key === "ArrowUp") return EditorOverlaysMessage.MovedSlashSelection({ delta: -1 })

            if (payload.key === "ArrowDown") return EditorOverlaysMessage.MovedSlashSelection({ delta: 1 })

            if (payload.key === "Enter") return EditorOverlaysMessage.ConfirmedActiveSlashItem()
          }

          if (payload.key === "Escape") return EditorOverlaysMessage.PressedEscape()

          return undefined
        },
        { preventDefault: true, capture: true },
      )

    return [staleResetSub, keydownSub]
  },
  init: () => ({
    linkBubbleKey: null,
    linkDraft: "",
    linkInvalid: false,
    dismissedBubbleKey: null,
    dismissedLinkKey: null,
    slashQueryKey: null,
    slashActiveIndex: 0,
    blockMenuBlockIndex: null,
  }),
  update: {
    Dispatched: ($, payload) => $.evolve({ blockMenuBlockIndex: null }).emit(payload.event),
    OpenedLinkEditor: ($) => {
      const state = deriveOverlayState($.props, $.model)

      if ($.props.bubble !== null) {
        return $.evolve({
          linkBubbleKey: state.bubbleKey,
          linkDraft: $.props.bubble.linkHref ?? "",
          linkInvalid: false,
        })
      }

      if ($.props.activeLink !== null) {
        return $.evolve({
          linkBubbleKey: state.activeLinkKey,
          linkDraft: $.props.activeLink.href,
          linkInvalid: false,
        })
      }

      return $.model
    },
    ClosedLinkEditor: ($) => $.evolve({ linkBubbleKey: null, linkDraft: "", linkInvalid: false }),
    ChangedLinkDraft: ($, payload) => $.evolve({ linkDraft: payload.value, linkInvalid: false }),
    SubmittedLink: ($, payload) => {
      const normalized = normalizeLinkHref(payload.href)

      if (normalized === null) {
        return $.evolve({ linkInvalid: true })
      }

      return $.evolve({ linkBubbleKey: null, linkDraft: "", linkInvalid: false }).emit(
        EditorOverlaysEvents.SubmittedLink({ href: normalized }),
      )
    },
    RemovedLink: ($) =>
      $.evolve({ linkBubbleKey: null, linkDraft: "", linkInvalid: false }).emit(
        EditorOverlaysEvents.RemovedLink(),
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
        slashQueryKey: deriveOverlayState($.props, $.model).slashKey,
        slashActiveIndex: payload.index,
      }),
    MovedSlashSelection: ($, payload) => {
      const slash = $.props.slash

      if (slash === null) return $.model

      const count = orderedSlashBlocks(slash.query).length

      if (count === 0) return $.model

      const state = deriveOverlayState($.props, $.model)
      const nextIndex = (state.slashActiveIndex + payload.delta + count) % count

      return $.evolve({
        slashQueryKey: state.slashKey,
        slashActiveIndex: nextIndex,
      })
    },
    ConfirmedActiveSlashItem: ($) => {
      const slash = $.props.slash

      if (slash === null) return $.model

      const items = orderedSlashBlocks(slash.query)
      const picked = items[deriveOverlayState($.props, $.model).slashActiveIndex] ?? items[0]

      if (!picked) {
        return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
          EditorOverlaysEvents.ClosedSlash(),
        )
      }

      return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
        EditorOverlaysEvents.SelectedSlashItem({
          kind: picked.id,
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
    PressedEscape: ($) => {
      const state = deriveOverlayState($.props, $.model)

      if (state.linkEditorOpen) {
        return $.evolve({ linkBubbleKey: null, linkDraft: "", linkInvalid: false })
      }

      if (state.blockMenuOpen) {
        return $.evolve({ blockMenuBlockIndex: null })
      }

      if ($.props.slash !== null) {
        return $.evolve({ slashQueryKey: null, slashActiveIndex: 0 }).emit(
          EditorOverlaysEvents.ClosedSlash(),
        )
      }

      if (state.bubbleVisible) {
        return $.evolve({ dismissedBubbleKey: state.bubbleKey })
      }

      if (state.activeLinkVisible) {
        return $.evolve({ dismissedLinkKey: state.activeLinkKey })
      }

      return $.model
    },
    ReconciledProps: ($) => {
      const state = deriveOverlayState($.props, $.model)
      const keepLink = state.linkEditorOpen
      const keepSlash = state.slashKey !== null && $.model.slashQueryKey === state.slashKey

      return $.evolve({
        dismissedBubbleKey:
          state.bubbleKey !== null && $.model.dismissedBubbleKey === state.bubbleKey
            ? $.model.dismissedBubbleKey
            : null,
        dismissedLinkKey:
          state.activeLinkKey !== null && $.model.dismissedLinkKey === state.activeLinkKey
            ? $.model.dismissedLinkKey
            : null,
        linkBubbleKey: keepLink ? $.model.linkBubbleKey : null,
        linkDraft: keepLink ? $.model.linkDraft : "",
        linkInvalid: keepLink ? $.model.linkInvalid : false,
        blockMenuBlockIndex: state.blockMenuOpen ? $.model.blockMenuBlockIndex : null,
        slashQueryKey: keepSlash ? $.model.slashQueryKey : null,
        slashActiveIndex: keepSlash ? $.model.slashActiveIndex : 0,
      })
    },
  },
  view: (h, model) => {
    const props = h.props
    const state = deriveOverlayState(props, model)

    return h.div
      .class("contents")
      .children(
        state.blockMenuOpen &&
          h.div
            .key("block-menu-backdrop")
            .attr("data-testid", "block-menu-backdrop")
            .attr("aria-hidden", "true")
            .class("fixed inset-0 z-40")
            .on("click", () => EditorOverlaysMessage.ClosedBlockMenu()),
        props.activeBlock !== null &&
          props.slash === null &&
          !state.bubbleVisible &&
          renderBlockGutter(h, props.activeBlock, state.blockMenuOpen),
        state.bubbleVisible &&
          props.bubble !== null &&
          renderSelectionBubble(
            h,
            props.bubble,
            state.bubbleLinkEditorOpen,
            model.linkDraft,
            model.linkInvalid,
          ),
        state.activeLinkVisible &&
          props.activeLink !== null &&
          renderActiveLinkPill(
            h,
            props.activeLink,
            state.activeLinkEditorOpen,
            model.linkDraft,
            model.linkInvalid,
          ),
        props.slash !== null && renderSlashPicker(h, props.slash, state.slashActiveIndex),
      )
  },
})

function deriveOverlayState(
  props: typeof EditorOverlaysProps.Type,
  model: typeof EditorOverlaysModel.Type,
) {
  const bubbleKey = props.bubble !== null ? `${props.bubble.from}:${props.bubble.to}` : null

  const activeLinkKey =
    props.activeLink !== null
      ? `link:${props.activeLink.from}:${props.activeLink.to}:${props.activeLink.href}`
      : null

  const slashKey =
    props.slash !== null ? `${props.slash.blockIndex}:${props.slash.from}:${props.slash.query}` : null

  const bubbleVisible = bubbleKey !== null && model.dismissedBubbleKey !== bubbleKey

  const activeLinkVisible =
    props.bubble === null &&
    props.slash === null &&
    activeLinkKey !== null &&
    model.dismissedLinkKey !== activeLinkKey

  const bubbleLinkEditorOpen =
    props.shortcutsEnabled &&
    bubbleVisible &&
    bubbleKey !== null &&
    model.linkBubbleKey === bubbleKey

  const activeLinkEditorOpen =
    props.shortcutsEnabled &&
    activeLinkVisible &&
    activeLinkKey !== null &&
    model.linkBubbleKey === activeLinkKey

  return {
    bubbleKey,
    activeLinkKey,
    slashKey,
    bubbleVisible,
    activeLinkVisible,
    bubbleLinkEditorOpen,
    activeLinkEditorOpen,
    linkEditorOpen: bubbleLinkEditorOpen || activeLinkEditorOpen,
    blockMenuOpen:
      props.shortcutsEnabled &&
      props.slash === null &&
      !bubbleVisible &&
      props.activeBlock !== null &&
      model.blockMenuBlockIndex === props.activeBlock.index,
    slashActiveIndex:
      slashKey !== null && model.slashQueryKey === slashKey ? model.slashActiveIndex : 0,
  }
}

function hasStaleOverlayState(
  model: typeof EditorOverlaysModel.Type,
  state: ReturnType<typeof deriveOverlayState>,
): boolean {
  if (model.dismissedBubbleKey !== null && model.dismissedBubbleKey !== state.bubbleKey) {
    return true
  }

  if (model.dismissedLinkKey !== null && model.dismissedLinkKey !== state.activeLinkKey) {
    return true
  }

  if (model.linkBubbleKey !== null && !state.linkEditorOpen) {
    return true
  }

  if (model.blockMenuBlockIndex !== null && !state.blockMenuOpen) {
    return true
  }

  if (model.slashQueryKey !== null && model.slashQueryKey !== state.slashKey) {
    return true
  }

  return false
}

function orderedSlashBlocks(query: string): ReadonlyArray<BlockDescriptor> {
  const matched = filterBlockRegistry(query)

  return SLASH_CATEGORIES.flatMap((section) =>
    matched.filter((entry) => entry.category === section.category),
  )
}

function formatDisplayHref(href: string): string {
  const stripped = href.replace(/^https?:\/\//i, "").replace(/\/$/, "")

  return stripped.length > 0 ? stripped : href
}

function floatingAnchor(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  options: {
    readonly role: "toolbar" | "group"
    readonly label: string
    readonly x: number
    readonly y: number
    readonly placement: "above" | "below"
  },
) {
  return h.div
    .attr("role", options.role)
    .attr("aria-label", options.label)
    .class("absolute z-40 flex flex-col items-center gap-1.5")
    .style({
      left: `${options.x}px`,
      top: `${options.y}px`,
      transform: options.placement === "below" ? "translate(-50%, 0)" : "translate(-50%, -100%)",
    })
}

function renderInlineLinkForm(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  linkDraft: string,
  hasLink: boolean,
  linkInvalid: boolean,
) {
  return h.div
    .class("flex flex-col items-center gap-1")
    .children(
      floatingPill(h, { className: "gap-1.5 px-2 py-1.5" })
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .children(
          h.input
            .attr("type", "url")
            .attr("placeholder", "https://...")
            .attr("aria-label", "Link URL")
            .attr("aria-invalid", linkInvalid ? "true" : undefined)
            .attr("aria-describedby", linkInvalid ? "typespace-link-error" : undefined)
            .class(
              "w-36 sm:w-48 max-w-[calc(100vw-1rem)] h-6 px-2 rounded bg-[var(--ed-bubble-hover)] text-xs text-[var(--ed-bubble-ink)] placeholder:text-[var(--ed-bubble-ink)]/45 border focus:outline-none",
              linkInvalid
                ? "border-[var(--ed-warning)]"
                : "border-[var(--ed-bubble-border)] focus:border-[var(--ed-accent)]",
            )
            .onMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
            .value(linkDraft)
            .on("mousedown", () => undefined)
            .on("input", (payload) => EditorOverlaysMessage.ChangedLinkDraft({ value: payload.value }))
            .on(
              "keydown",
              (payload) => {
                if (payload.composing) return undefined

                if (payload.key === "Enter") {
                  return EditorOverlaysMessage.SubmittedLink({ href: linkDraft })
                }

                if (payload.key === "Escape") return EditorOverlaysMessage.ClosedLinkEditor()

                return undefined
              },
              { preventDefault: true },
            ),
          uiButton(h, {
            variant: "accent",
            size: "xs",
            onClick: EditorOverlaysMessage.SubmittedLink({ href: linkDraft }),
          }).children("Apply"),
          hasLink &&
            h.button
              .attr("type", "button")
              .class(
                "h-6 px-2 rounded text-xs text-[var(--ed-bubble-ink)]/75 hover:bg-[var(--ed-bubble-hover)] cursor-pointer",
              )
              .on("click", EditorOverlaysMessage.RemovedLink())
              .children("Unlink"),
          iconButton(h, {
            icon: "close",
            iconOptions: { size: 12 },
            label: "Close link editor",
            size: "sm",
            tone: "bubble",
            onClick: EditorOverlaysMessage.ClosedLinkEditor(),
          }),
        ),
      linkInvalid &&
        h.div
          .attr("id", "typespace-link-error")
          .attr("role", "alert")
          .class(
            "px-2.5 py-1 rounded-md text-[11px] border border-[var(--ed-bubble-border)] bg-[var(--ed-bubble-bg)] text-[var(--ed-warning)] shadow-[var(--ed-shadow-pop)]",
          )
          .children("Enter a valid URL (e.g. https://example.com)"),
    )
}

function renderSelectionBubble(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  bubble: SelectionBubbleInfo,
  linkEditorOpen: boolean,
  linkDraft: string,
  linkInvalid: boolean,
) {
  const isMarkActive = (mark: MarkName) => bubble.marks.includes(mark)
  const hasLink = bubble.linkHref !== null && bubble.linkHref.length > 0

  const markButtonClass = (active: boolean) =>
    active
      ? "h-6 min-w-6 px-1.5 rounded-md inline-flex items-center justify-center text-xs font-medium bg-[var(--ed-bubble-hover)] text-[var(--ed-accent)] cursor-pointer transition-colors"
      : "h-6 min-w-6 px-1.5 rounded-md inline-flex items-center justify-center text-xs font-medium text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors"

  const renderMarkButton = (
    mark: MarkName,
    glyph: string,
    ariaLabel: string,
    title: string,
    extraClass: string,
  ) =>
    h.button
      .key(mark)
      .attr("type", "button")
      .attr("aria-label", ariaLabel)
      .attr("title", title)
      .attr("aria-pressed", isMarkActive(mark) ? "true" : "false")
      .class(markButtonClass(isMarkActive(mark)), extraClass)
      .on("click", EditorOverlaysMessage.Dispatched({ event: EditorOverlaysEvents.ToggledMark({ mark }) }))
      .children(glyph)

  return floatingAnchor(h, {
    role: "toolbar",
    label: "Selection formatting",
    x: bubble.x,
    y: bubble.y,
    placement: bubble.placement ?? "above",
  }).children(
    floatingPill(h, { className: "gap-0.5 px-1.5 py-1" })
      .onMount(MountToolbarFocus({}))
      .on("mousedown", () => undefined, { preventDefault: "always" })
      .children(
        renderMarkButton("bold", "B", "Bold", "Bold (⌘B)", "font-bold"),
        renderMarkButton("italic", "I", "Italic", "Italic (⌘I)", "italic"),
        renderMarkButton("underline", "U", "Underline", "Underline (⌘U)", "underline"),
        renderMarkButton("strike", "S", "Strikethrough", "Strikethrough", "line-through"),
        h.span.attr("aria-hidden", "true").class("w-px h-3.5 bg-[var(--ed-bubble-border)] mx-0.5"),
        renderMarkButton("code", "</>", "Inline code", "Inline code", "font-mono text-[11px]"),
        h.button
          .key("highlight")
          .attr("type", "button")
          .attr("aria-label", "Highlight")
          .attr("title", "Highlight")
          .attr("aria-pressed", isMarkActive("highlight") ? "true" : "false")
          .class(markButtonClass(isMarkActive("highlight")), "w-6 px-0")
          .on(
            "click",
            EditorOverlaysMessage.Dispatched({
              event: EditorOverlaysEvents.ToggledMark({ mark: "highlight" }),
            }),
          )
          .children(
            h.span
              .attr("aria-hidden", "true")
              .class(
                "w-2.5 h-2.5 rounded-full bg-[var(--ed-highlight)] border border-[var(--ed-bubble-ink)]/30",
              ),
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
        }).key("link"),
      ),
    linkEditorOpen && renderInlineLinkForm(h, linkDraft, hasLink, linkInvalid),
  )
}

function renderActiveLinkPill(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  activeLink: ActiveLinkInfo,
  editing: boolean,
  linkDraft: string,
  linkInvalid: boolean,
) {
  const safeHref = isSafeLinkHref(activeLink.href)

  return floatingAnchor(h, {
    role: "group",
    label: "Link actions",
    x: activeLink.x,
    y: activeLink.y,
    placement: activeLink.placement ?? "below",
  }).children(
    editing
      ? renderInlineLinkForm(h, linkDraft, true, linkInvalid)
      : floatingPill(h, { className: "gap-1 pl-2.5 pr-1 py-1 text-xs" })
          .on("mousedown", () => undefined, { preventDefault: "always" })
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
                  .on("mousedown", () => undefined)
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
              onClick: EditorOverlaysMessage.OpenedLinkEditor(),
            }),
            iconButton(h, {
              icon: "unlink",
              iconOptions: { size: 12 },
              label: "Remove link",
              title: "Remove link",
              size: "sm",
              tone: "bubble",
              className: "hover:text-[var(--ed-accent)]!",
              onClick: EditorOverlaysMessage.RemovedLink(),
            }),
          ),
  )
}

function renderSlashPicker(
  h: Html.H<typeof EditorOverlaysMessage.Type>,
  slash: SlashPickerInfo,
  activeIndex: number,
) {
  const items = orderedSlashBlocks(slash.query)
  const indexed = items.map((item, idx) => ({ item, idx }))
  const placeAbove = slash.placement === "above"

  const renderItemRow = (entry: { readonly item: BlockDescriptor; readonly idx: number }) =>
    menuRow(h, {
      label: entry.item.label,
      description: entry.item.description,
      icon: entry.item.icon,
      iconBox: true,
      role: "option",
      active: entry.idx === activeIndex,
      hint: entry.item.shortcutHint,
      onClick: EditorOverlaysMessage.SelectedSlashItem({ kind: entry.item.id }),
      onPointerEnter: EditorOverlaysMessage.HoveredSlashItem({ index: entry.idx }),
    }).key(entry.item.id)

  const renderGroupSection = (
    title: string,
    entries: ReadonlyArray<{ readonly item: BlockDescriptor; readonly idx: number }>,
  ) => {
    if (entries.length === 0) return false

    return h.div
      .key(title)
      .attr("role", "group")
      .attr("aria-label", title)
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
    .on("mousedown", () => undefined, { preventDefault: "always" })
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
          }).attr("tabindex", "-1"),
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
          ...SLASH_CATEGORIES.map((section) =>
            renderGroupSection(
              section.title,
              indexed.filter((entry) => entry.item.category === section.category),
            ),
          ),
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
      top: `${activeBlock.top + (GUTTER_TOP_OFFSETS[activeBlock.kind] ?? 2)}px`,
      left: `${activeBlock.left - 48}px`,
    })
    .children(
      iconButton(h, {
        icon: "plus",
        label: "Add block",
        title: "Add text block below",
        size: "sm",
        tone: "muted",
        onClick: EditorOverlaysMessage.Dispatched({
          event: EditorOverlaysEvents.AddedBlock({ blockIndex }),
        }),
      }).on("mousedown", () => undefined, { preventDefault: "always" }),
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
        menuPopover(h, {
          label: "Block actions",
          className:
            "origin-top-left absolute left-0 top-7 w-52 max-h-[70vh] overflow-y-auto typespace-scroll overscroll-contain p-1.5 z-50",
          onClose: () => EditorOverlaysMessage.ClosedBlockMenu(),
        })
          .on("mousedown", () => undefined, { preventDefault: "always" })
          .children(
            TEXT_CONVERTIBLE_KINDS.has(activeBlock.kind) &&
              h.div
                .attr("role", "group")
                .attr("aria-label", "Turn into")
                .class("pb-1.5 mb-1.5 border-b border-[var(--ed-border)]")
                .children(
                  menuSectionLabel(h, "Turn into"),
                  h.div
                    .class("space-y-0.5")
                    .children(
                      ...TURN_INTO_BLOCKS.map((item) =>
                        menuRow(h, {
                          label: item.shortLabel,
                          icon: item.icon,
                          role: "menuitemradio",
                          checked: item.id === activeBlock.kind,
                          onClick: EditorOverlaysMessage.Dispatched({
                            event: EditorOverlaysEvents.ConvertedBlock({ blockIndex, kind: item.id }),
                          }),
                        }).key(item.id),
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
                  onClick: EditorOverlaysMessage.Dispatched({
                    event: EditorOverlaysEvents.MovedBlock({ blockIndex, direction: "up" }),
                  }),
                }),
                menuRow(h, {
                  label: "Move down",
                  icon: "arrowDown",
                  disabled: !canMoveDown,
                  onClick: EditorOverlaysMessage.Dispatched({
                    event: EditorOverlaysEvents.MovedBlock({ blockIndex, direction: "down" }),
                  }),
                }),
                menuRow(h, {
                  label: "Duplicate",
                  icon: "duplicate",
                  onClick: EditorOverlaysMessage.Dispatched({
                    event: EditorOverlaysEvents.DuplicatedBlock({ blockIndex }),
                  }),
                }),
              ),
            h.div
              .class("mt-1.5 pt-1.5 border-t border-[var(--ed-border)]")
              .children(
                menuRow(h, {
                  label: "Delete",
                  icon: "trash",
                  destructive: true,
                  onClick: EditorOverlaysMessage.Dispatched({
                    event: EditorOverlaysEvents.DeletedBlock({ blockIndex }),
                  }),
                }),
              ),
          ),
    )
}
