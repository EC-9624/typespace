import { Predicate } from "effect"
import { DOMParser, Fragment, Schema } from "prosemirror-model"
import { isSafeImageUrl, isSafeLinkHref } from "../../shared/domain/url.ts"

const MIN_IMAGE_WIDTH_PCT = 42
const MAX_IMAGE_WIDTH_PCT = 114

export const proseMirrorSchema = new Schema({
  nodes: {
    doc: {
      content: "block+",
    },
    paragraph: {
      group: "block",
      content: "inline*",
      parseDOM: [{ tag: "p" }],
      toDOM() {
        return ["p", 0]
      },
    },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        level: { default: 1 },
      },
      parseDOM: [
        { tag: "h1", attrs: { level: 1 } },
        { tag: "h2", attrs: { level: 2 } },
      ],
      toDOM(node) {
        return [node.attrs.level === 2 ? "h2" : "h1", 0]
      },
    },
    blockquote: {
      group: "block",
      content: "inline*",
      defining: true,
      parseDOM: [
        {
          tag: "blockquote",
          getContent(dom, schema) {
            return flattenBlockquoteContent(dom, schema)
          },
        },
      ],
      toDOM() {
        return ["blockquote", 0]
      },
    },
    callout: {
      group: "block",
      content: "inline*",
      defining: true,
      parseDOM: [{ tag: "div[data-block='callout']" }, { tag: "aside[data-block='callout']" }],
      toDOM() {
        return ["div", { "data-block": "callout" }, 0]
      },
    },
    checklist_item: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        checked: { default: false },
      },
      parseDOM: [
        {
          tag: "div[data-block='checklist']",
          getAttrs(dom) {
            return {
              checked: dom.getAttribute("data-checked") === "true",
            }
          },
        },
      ],
      toDOM(node) {
        return [
          "div",
          {
            "data-block": "checklist",
            "data-checked": node.attrs.checked ? "true" : "false",
          },
          0,
        ]
      },
    },
    code_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      attrs: {
        language: { default: "TypeScript" },
      },
      parseDOM: [
        {
          tag: "pre",
          preserveWhitespace: "full",
          getAttrs(dom) {
            return { language: dom.getAttribute("data-language") ?? "TypeScript" }
          },
        },
      ],
      toDOM(node) {
        return ["pre", { "data-language": node.attrs.language }, ["code", 0]]
      },
    },
    horizontal_rule: {
      group: "block",
      parseDOM: [{ tag: "hr" }],
      toDOM() {
        return ["hr"]
      },
    },
    image_block: {
      group: "block",
      atom: true,
      attrs: {
        src: { default: "" },
        caption: { default: "" },
        widthPct: { default: 100 },
      },
      parseDOM: [
        {
          tag: "figure[data-block='image']",
          getAttrs(dom) {
            const img = dom.querySelector("img")
            const figcaption = dom.querySelector("figcaption")
            const rawWidthAttr = dom.getAttribute("data-width-pct")

            const rawWidth =
              rawWidthAttr !== null && rawWidthAttr.trim().length > 0 ? Number(rawWidthAttr) : Number.NaN

            const rawSrc = img?.getAttribute("src") ?? ""
            const safeSrc = isSafeImageUrl(rawSrc) ? rawSrc.trim() : ""

            const widthPct =
              Number.isFinite(rawWidth) && rawWidth > 0
                ? Math.min(MAX_IMAGE_WIDTH_PCT, Math.max(MIN_IMAGE_WIDTH_PCT, rawWidth))
                : 100

            return {
              src: safeSrc,
              caption: figcaption?.textContent ?? img?.getAttribute("alt") ?? "",
              widthPct,
            }
          },
        },
      ],
      toDOM(node) {
        const rawSrc = Predicate.isString(node.attrs.src) ? node.attrs.src : ""
        const safeSrc = isSafeImageUrl(rawSrc) ? rawSrc.trim() : ""

        const imgAttrs =
          safeSrc.length > 0 ? { src: safeSrc, alt: node.attrs.caption } : { alt: node.attrs.caption }

        return [
          "figure",
          { "data-block": "image", "data-width-pct": String(node.attrs.widthPct) },
          ["img", imgAttrs],
          ["figcaption", node.attrs.caption],
        ]
      },
    },
    hard_break: {
      inline: true,
      group: "inline",
      marks: "",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM() {
        return ["br"]
      },
    },
    text: {
      group: "inline",
    },
  },
  marks: {
    bold: {
      parseDOM: [
        { tag: "strong" },
        {
          tag: "b",
          getAttrs(dom) {
            return dom.style.fontWeight !== "normal" && null
          },
        },
      ],
      toDOM() {
        return ["strong", 0]
      },
    },
    italic: {
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM() {
        return ["em", 0]
      },
    },
    underline: {
      parseDOM: [{ tag: "u" }],
      toDOM() {
        return ["u", 0]
      },
    },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM() {
        return ["s", 0]
      },
    },
    code: {
      code: true,
      parseDOM: [{ tag: "code" }],
      toDOM() {
        return ["code", 0]
      },
    },
    highlight: {
      parseDOM: [{ tag: "mark" }],
      toDOM() {
        return ["mark", 0]
      },
    },
    link: {
      inclusive: false,
      attrs: {
        href: { default: "" },
      },
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs(dom) {
            if (dom.hasAttribute("data-block")) return false

            const rawHref = dom.getAttribute("href") ?? ""

            if (!isSafeLinkHref(rawHref)) return false

            return { href: rawHref.trim() }
          },
        },
      ],
      toDOM(mark) {
        const rawHref = Predicate.isString(mark.attrs.href) ? mark.attrs.href : ""

        if (!isSafeLinkHref(rawHref)) {
          return ["a", { rel: "noopener noreferrer" }, 0]
        }

        return ["a", { href: rawHref.trim(), rel: "noopener noreferrer" }, 0]
      },
    },
  },
})

function flattenBlockquoteContent(dom: globalThis.Node, schema: Schema): Fragment {
  const parsedDoc = DOMParser.fromSchema(schema).parse(dom)
  const hardBreakType = schema.nodes.hard_break

  const nonEmptyBlocks = parsedDoc.content.content.filter(
    (block) => block.isTextblock && block.content.size > 0,
  )

  const inlineNodes = nonEmptyBlocks.flatMap((block, index) => {
    const children = block.content.content

    if (index === 0 || !hardBreakType) return children

    return [hardBreakType.create(), ...children]
  })

  return Fragment.fromArray(inlineNodes)
}
