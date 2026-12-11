import { Schema } from "prosemirror-model"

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
        id: { default: "" },
        level: { default: 1 },
      },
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
      group: "block",
      content: "inline*",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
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
      inline: true,
      group: "inline",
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
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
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
