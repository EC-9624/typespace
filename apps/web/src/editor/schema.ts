import { prosemirrorSchemaSpec } from "@typespace/shared/domain/prosemirror-spec"
import { Schema } from "prosemirror-model"

const nodes = prosemirrorSchemaSpec.nodes
const marks = prosemirrorSchemaSpec.marks

export const proseMirrorSchema = new Schema({
  nodes: {
    doc: {
      ...nodes.doc,
    },
    paragraph: {
      ...nodes.paragraph,
      parseDOM: [{ tag: "p" }],
      toDOM() {
        return ["p", 0]
      },
    },
    heading: {
      ...nodes.heading,
      parseDOM: [
        {
          tag: "h1",
          getAttrs(dom) {
            return { level: 1, id: dom.getAttribute("data-heading-id") ?? "" }
          },
        },
        {
          tag: "h2",
          getAttrs(dom) {
            return { level: 2, id: dom.getAttribute("data-heading-id") ?? "" }
          },
        },
      ],
      toDOM(node) {
        const tag = node.attrs.level === 2 ? "h2" : "h1"

        return [tag, { "data-heading-id": node.attrs.id }, 0]
      },
    },
    blockquote: {
      ...nodes.blockquote,
      parseDOM: [{ tag: "blockquote" }],
      toDOM() {
        return ["blockquote", 0]
      },
    },
    callout: {
      ...nodes.callout,
      parseDOM: [{ tag: "div[data-block='callout']" }, { tag: "aside[data-block='callout']" }],
      toDOM() {
        return ["div", { "data-block": "callout" }, 0]
      },
    },
    checklist_item: {
      ...nodes.checklist_item,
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
      ...nodes.code_block,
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
      ...nodes.horizontal_rule,
      parseDOM: [{ tag: "hr" }],
      toDOM() {
        return ["hr"]
      },
    },
    image_block: {
      ...nodes.image_block,
      parseDOM: [
        {
          tag: "figure[data-block='image']",
          getAttrs(dom) {
            const img = dom.querySelector("img")
            const figcaption = dom.querySelector("figcaption")
            const rawWidth = Number(dom.getAttribute("data-width-pct"))

            return {
              src: img?.getAttribute("src") ?? "",
              caption: figcaption?.textContent ?? img?.getAttribute("alt") ?? "",
              widthPct: Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 100,
            }
          },
        },
      ],
      toDOM(node) {
        return [
          "figure",
          { "data-block": "image", "data-width-pct": String(node.attrs.widthPct) },
          ["img", { src: node.attrs.src, alt: node.attrs.caption }],
          ["figcaption", node.attrs.caption],
        ]
      },
    },
    hard_break: {
      ...nodes.hard_break,
      parseDOM: [{ tag: "br" }],
      toDOM() {
        return ["br"]
      },
    },
    text: {
      ...nodes.text,
    },
  },
  marks: {
    bold: {
      ...marks.bold,
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM() {
        return ["strong", 0]
      },
    },
    italic: {
      ...marks.italic,
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM() {
        return ["em", 0]
      },
    },
    underline: {
      ...marks.underline,
      parseDOM: [{ tag: "u" }],
      toDOM() {
        return ["u", 0]
      },
    },
    strike: {
      ...marks.strike,
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM() {
        return ["s", 0]
      },
    },
    code: {
      ...marks.code,
      parseDOM: [{ tag: "code" }],
      toDOM() {
        return ["code", 0]
      },
    },
    highlight: {
      ...marks.highlight,
      parseDOM: [{ tag: "mark" }],
      toDOM() {
        return ["mark", 0]
      },
    },
    link: {
      ...marks.link,
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs(dom) {
            if (dom.hasAttribute("data-block")) return false

            return { href: dom.getAttribute("href") ?? "" }
          },
        },
      ],
      toDOM(mark) {
        return ["a", { href: mark.attrs.href, rel: "noopener noreferrer" }, 0]
      },
    },
  },
})
