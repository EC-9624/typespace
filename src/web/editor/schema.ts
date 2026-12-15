import { Predicate } from "effect"
import { Schema } from "prosemirror-model"
import { isSafeImageUrl, isSafeLinkHref } from "../../shared/domain/url.ts"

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

            const rawSrc = img?.getAttribute("src") ?? ""
            const safeSrc = isSafeImageUrl(rawSrc) ? rawSrc.trim() : ""

            return {
              src: safeSrc,
              caption: figcaption?.textContent ?? img?.getAttribute("alt") ?? "",
              widthPct: Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 100,
            }
          },
        },
      ],
      toDOM(node) {
        const rawSrc = Predicate.isString(node.attrs.src) ? node.attrs.src : ""
        const safeSrc = isSafeImageUrl(rawSrc) ? rawSrc.trim() : ""

        return [
          "figure",
          { "data-block": "image", "data-width-pct": String(node.attrs.widthPct) },
          ["img", { src: safeSrc, alt: node.attrs.caption }],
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
