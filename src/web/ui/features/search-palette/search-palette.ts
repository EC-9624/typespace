import { Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html } from "effect/ui/html"

import {
  Folder,
  Page,
  PageId,
  displayPageTitle,
  extractPlainText,
  formatPlainTextSnippet,
} from "../../../../shared/domain/document.ts"

import { getFolderAncestors } from "../../../../shared/domain/filesystem.ts"

import { MountModalTrap, MountScrollActiveOption } from "../../mount/a11y-mount.ts"
import { uiButton } from "../../primitives/button.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"

interface SearchHit {
  readonly page: Page
  readonly folderName: string | null
  readonly snippet: string
  readonly score: number
}

const SearchPaletteProps = Schema.Struct({
  pages: Schema.Array(Page),
  folders: Schema.Array(Folder),
  activePageId: PageId,
})

const SearchPaletteModel = Schema.Struct({
  query: Schema.String,
  activeIndex: Schema.Finite,
})

const SearchPaletteMessage = UiSchema.TaggedEnum({
  ChangedQuery: { query: Schema.String },
  ClearedQuery: {},
  HoveredSelection: { index: Schema.Finite },
  MovedSelection: { delta: Schema.Finite },
  ConfirmedSelection: {},
  ClickedPage: { pageId: PageId },
  ClickedCreatePage: { title: Schema.String },
  ClickedClose: {},
})

export const SearchPaletteEvents = UiSchema.TaggedEnum({
  SelectedPage: { pageId: PageId },
  CreatedPage: { title: Schema.String },
  Closed: {},
})

export const SearchPalette = Html.component({
  name: "TypespaceSearchPalette",
  props: SearchPaletteProps,
  model: SearchPaletteModel,
  message: SearchPaletteMessage,
  events: SearchPaletteEvents,
}).make({
  init: () => ({ query: "", activeIndex: 0 }),
  update: {
    ChangedQuery: (_$, payload) => ({ query: payload.query, activeIndex: 0 }),
    ClearedQuery: () => ({ query: "", activeIndex: 0 }),
    HoveredSelection: ($, payload) =>
      $.model.activeIndex === payload.index ? $.model : { ...$.model, activeIndex: payload.index },
    MovedSelection: ($, payload) => {
      const hits = searchPages($.props.pages, $.props.folders, $.model.query)

      if (hits.length === 0) return $.model

      const currentIndex = clampActiveIndex($.model.activeIndex, hits.length)
      const nextIndex = (currentIndex + payload.delta + hits.length) % hits.length

      return { ...$.model, activeIndex: nextIndex }
    },
    ConfirmedSelection: ($) => {
      const hits = searchPages($.props.pages, $.props.folders, $.model.query)
      const chosen = hits[clampActiveIndex($.model.activeIndex, hits.length)]

      if (chosen) {
        return $.emit(SearchPaletteEvents.SelectedPage({ pageId: chosen.page.id }))
      }

      const trimmed = $.model.query.trim()

      if (trimmed.length > 0) {
        return $.emit(SearchPaletteEvents.CreatedPage({ title: trimmed }))
      }

      return $.emit(SearchPaletteEvents.Closed())
    },
    ClickedPage: ($, payload) => $.emit(SearchPaletteEvents.SelectedPage({ pageId: payload.pageId })),
    ClickedCreatePage: ($, payload) => $.emit(SearchPaletteEvents.CreatedPage({ title: payload.title })),
    ClickedClose: ($) => $.emit(SearchPaletteEvents.Closed()),
  },
  view: (h, model) => {
    const hits = searchPages(h.props.pages, h.props.folders, model.query)
    const clampedIndex = clampActiveIndex(model.activeIndex, hits.length)
    const activeHit = hits[clampedIndex]
    const trimmedQuery = model.query.trim()
    const hasQuery = trimmedQuery.length > 0

    const activeOptionId = activeHit
      ? `typespace-search-opt-${activeHit.page.id}`
      : hasQuery
        ? "typespace-search-opt-create"
        : undefined

    return h.div
      .attr("data-testid", "search-palette-backdrop")
      .class(
        "typespace-fade fixed inset-0 z-[60] flex items-start justify-center pt-[14vh] px-4 bg-[var(--ed-scrim)] overscroll-contain",
      )
      .on("click", () => SearchPaletteMessage.ClickedClose())
      .children(
        h.div
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-label", "Search workspace")
          .attr("tabindex", "-1")
          .class(
            "typespace-pop w-full max-w-[520px] rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] shadow-[var(--ed-shadow-pop)] overflow-hidden overscroll-contain",
          )
          .onMount(MountModalTrap({}))
          .on("click", () => undefined)
          .on(
            "keydown",
            (payload) => {
              if (payload.composing) return undefined

              if (payload.key === "Escape") return SearchPaletteMessage.ClickedClose()

              return undefined
            },
            { preventDefault: true },
          )
          .children(
            h.div
              .class("flex items-center gap-2.5 h-12 px-3.5 border-b border-[var(--ed-border)]")
              .children(
                h.span
                  .class("text-[var(--ed-ink-muted)] shrink-0 inline-flex items-center")
                  .children(renderIcon(h, "search", { size: 15 })),
                h.input
                  .attr("type", "text")
                  .attr("role", "combobox")
                  .attr("aria-autocomplete", "list")
                  .attr("aria-expanded", "true")
                  .attr("aria-controls", "typespace-search-results")
                  .attr("aria-activedescendant", activeOptionId)
                  .attr("placeholder", "Search notes…")
                  .attr("aria-label", "Search pages")
                  .attr("data-autofocus", "true")
                  .class(
                    "flex-1 min-w-0 bg-transparent text-[14px] text-[var(--ed-ink)] placeholder:text-[var(--ed-ink-muted)] caret-[var(--ed-accent)] focus:outline-none",
                  )
                  .value(model.query)
                  .on("input", (payload) => SearchPaletteMessage.ChangedQuery({ query: payload.value }))
                  .on(
                    "keydown",
                    (payload) => {
                      if (payload.composing) return undefined

                      if (payload.key === "ArrowUp") return SearchPaletteMessage.MovedSelection({ delta: -1 })

                      if (payload.key === "ArrowDown") return SearchPaletteMessage.MovedSelection({ delta: 1 })

                      if (payload.key === "Enter") return SearchPaletteMessage.ConfirmedSelection()

                      if (payload.key === "Escape") return SearchPaletteMessage.ClickedClose()

                      return undefined
                    },
                    { preventDefault: true },
                  ),
                hasQuery &&
                  uiButton(h, {
                    variant: "ghost",
                    size: "xs",
                    label: "Clear search",
                    className: "shrink-0",
                    onClick: () => SearchPaletteMessage.ClearedQuery(),
                  })
                    .attr("tabindex", "-1")
                    .on("mousedown", () => undefined, { preventDefault: "always" })
                    .children("Clear"),
                iconButton(h, {
                  icon: "close",
                  label: "Close search",
                  title: "Close (Esc)",
                  size: "sm",
                  tone: "muted",
                  onClick: () => SearchPaletteMessage.ClickedClose(),
                }),
              ),
            h.div
              .attr("aria-live", "polite")
              .attr("aria-atomic", "true")
              .class("sr-only")
              .children(hasQuery ? formatMatchAnnouncement(hits.length) : ""),
            h.div
              .attr("id", "typespace-search-results")
              .attr("role", "listbox")
              .attr("aria-label", "Search results")
              .class("max-h-[340px] overflow-y-auto typespace-scroll p-1.5 space-y-0.5")
              .onMount(MountScrollActiveOption({ activeIndex: clampedIndex }))
              .children(
                hits.length === 0
                  ? h.div
                      .class("px-2 py-4 space-y-2 text-center")
                      .children(
                        h.div
                          .class("text-xs text-[var(--ed-ink-muted)]")
                          .children("No matching pages"),
                        hasQuery &&
                          h.button
                            .key("create-from-query")
                            .attr("id", "typespace-search-opt-create")
                            .attr("type", "button")
                            .attr("role", "option")
                            .attr("tabindex", "-1")
                            .attr("aria-selected", "true")
                            .class(
                              "w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2.5 text-left bg-[var(--ed-subtle-hover)]/75 text-[var(--ed-ink)] transition-colors cursor-pointer",
                            )
                            .on("click", () =>
                              SearchPaletteMessage.ClickedCreatePage({ title: trimmedQuery }),
                            )
                            .children(
                              h.span
                                .class("inline-flex items-center gap-2 min-w-0 text-xs font-medium")
                                .children(
                                  h.span
                                    .class("text-[var(--ed-accent)] shrink-0")
                                    .children(renderIcon(h, "plus")),
                                  h.span
                                    .class("truncate")
                                    .children(`Create "${trimmedQuery}"`),
                                ),
                              h.span
                                .attr("aria-hidden", "true")
                                .class("text-[11px] text-[var(--ed-ink-muted)] shrink-0")
                                .children("↵"),
                            ),
                      )
                  : false,
                ...hits.map((hit, idx) => {
                  const selected = idx === clampedIndex
                  const isCurrent = hit.page.id === h.props.activePageId
                  const displayTitle = displayPageTitle(hit.page.title)

                  return h.button
                    .key(hit.page.id)
                    .attr("id", `typespace-search-opt-${hit.page.id}`)
                    .attr("type", "button")
                    .attr("role", "option")
                    .attr("tabindex", "-1")
                    .attr("aria-selected", selected ? "true" : "false")
                    .class(
                      "w-full px-2.5 py-2 rounded-lg flex items-start gap-2.5 text-left transition-colors cursor-pointer",
                      selected ? "bg-[var(--ed-subtle-hover)]/75 text-[var(--ed-ink)]" : "text-[var(--ed-ink-2)]",
                    )
                    .on("pointerenter", () => SearchPaletteMessage.HoveredSelection({ index: idx }))
                    .on("click", () => SearchPaletteMessage.ClickedPage({ pageId: hit.page.id }))
                    .children(
                      h.span
                        .class(
                          "mt-[2px] shrink-0 transition-colors",
                          selected ? "text-[var(--ed-ink-2)]" : "text-[var(--ed-ink-muted)]",
                        )
                        .children(renderIcon(h, "file")),
                      h.div
                        .class("min-w-0 flex-1 space-y-0.5")
                        .children(
                          h.div
                            .class("flex items-center gap-1.5 min-w-0")
                            .children(
                              h.span
                                .class("text-[13px] font-medium leading-snug text-[var(--ed-ink)] truncate")
                                .children(renderMatchSegments(h, displayTitle, trimmedQuery, false)),
                              isCurrent &&
                                h.span
                                  .attr("role", "img")
                                  .attr("aria-label", "Current note")
                                  .attr("title", "Current note")
                                  .class("w-1.5 h-1.5 rounded-full bg-[var(--ed-accent)]/75 shrink-0"),
                            ),
                          hit.snippet.length > 0 &&
                            h.div
                              .class("text-[11.5px] leading-snug text-[var(--ed-ink-muted)] truncate")
                              .children(renderMatchSegments(h, hit.snippet, trimmedQuery, true)),
                        ),
                      h.div
                        .class("flex items-center gap-2 shrink-0 self-center pl-2")
                        .children(
                          hit.folderName !== null &&
                            h.span
                              .class("text-[11px] text-[var(--ed-ink-muted)] truncate max-w-[140px]")
                              .children(renderMatchSegments(h, hit.folderName, trimmedQuery, true)),
                          h.span
                            .attr("aria-hidden", "true")
                            .class(
                              "text-[11px] text-[var(--ed-ink-muted)] transition-opacity",
                              selected ? "opacity-100" : "opacity-0",
                            )
                            .children("↵"),
                        ),
                    )
                }),
              ),
          ),
      )
  },
})

export function searchPages(
  pages: ReadonlyArray<Page>,
  folders: ReadonlyArray<Folder>,
  query: string,
): ReadonlyArray<SearchHit> {
  const normalized = query.trim().toLowerCase()

  const folderPathById = new Map(
    folders.map((folder) => [
      folder.id,
      getFolderAncestors(folders, folder.id)
        .map((ancestor) => ancestor.name)
        .join(" / "),
    ]),
  )

  const hits = pages.flatMap((page): ReadonlyArray<SearchHit> => {
    const title = displayPageTitle(page.title)
    const folderName = page.folderId !== null ? (folderPathById.get(page.folderId) ?? null) : null
    const bodyText = extractPlainText(page.doc)

    if (normalized.length === 0) {
      return [
        {
          page,
          folderName,
          snippet: formatPlainTextSnippet(bodyText),
          score: 1,
        },
      ]
    }

    const titleMatch = title.toLowerCase().includes(normalized)
    const folderMatch = folderName !== null && folderName.toLowerCase().includes(normalized)
    const bodyIndex = bodyText.toLowerCase().indexOf(normalized)
    const bodyMatch = bodyIndex >= 0

    if (!titleMatch && !folderMatch && !bodyMatch) {
      return []
    }

    const score = titleMatch ? 3 : folderMatch ? 2 : 1

    const snippet = bodyMatch
      ? buildExcerpt(bodyText, bodyIndex, normalized.length)
      : formatPlainTextSnippet(bodyText)

    return [{ page, folderName, snippet, score }]
  })

  return hits.sort((a, b) => b.score - a.score)
}

function clampActiveIndex(index: number, count: number): number {
  if (count <= 0) return 0

  return Math.min(Math.max(index, 0), count - 1)
}

function renderMatchSegments(
  h: Html.H<typeof SearchPaletteMessage.Type>,
  text: string,
  query: string,
  emphasizeColor: boolean,
) {
  if (query.length === 0) return text

  const matchIndex = text.toLowerCase().indexOf(query.toLowerCase())

  if (matchIndex < 0) return text

  const before = text.slice(0, matchIndex)
  const matched = text.slice(matchIndex, matchIndex + query.length)
  const after = text.slice(matchIndex + query.length)

  return h.span.children(
    before,
    h.span
      .class(emphasizeColor ? "text-[var(--ed-ink)] font-medium" : "text-[var(--ed-accent)]")
      .children(matched),
    after,
  )
}

function formatMatchAnnouncement(count: number): string {
  if (count === 0) return "No matching pages"

  if (count === 1) return "1 matching page"

  return `${count} matching pages`
}

function buildExcerpt(text: string, matchIndex: number, matchLength: number): string {
  const start = Math.max(0, matchIndex - 28)
  const end = Math.min(text.length, matchIndex + matchLength + 64)
  const prefix = start > 0 ? "…" : ""
  const suffix = end < text.length ? "…" : ""

  const normalized = text
    .slice(start, end)
    .replace(/\n+/g, " · ")
    .replace(/[ \t]+/g, " ")
    .trim()

  return `${prefix}${normalized}${suffix}`
}
