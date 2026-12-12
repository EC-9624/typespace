/**
 * Canonical, framework-agnostic ProseMirror schema specification shared across
 * all Typespace clients (Web JS ProseMirror and Native Rust `prosemirror-rs`).
 *
 * Exported to `contracts/prosemirror-schema.json` by `bun run contracts:generate`.
 */
export const prosemirrorSchemaSpec = {
  nodes: {
    doc: {
      content: "block+",
    },
    paragraph: {
      group: "block",
      content: "inline*",
    },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        id: { default: "" },
        level: { default: 1 },
      },
    },
    blockquote: {
      group: "block",
      content: "inline*",
      defining: true,
    },
    callout: {
      group: "block",
      content: "inline*",
      defining: true,
    },
    checklist_item: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        checked: { default: false },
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
    },
    horizontal_rule: {
      group: "block",
    },
    image_block: {
      group: "block",
      atom: true,
      attrs: {
        src: { default: "" },
        caption: { default: "" },
        widthPct: { default: 100 },
      },
    },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
    },
    text: {
      group: "inline",
    },
  },
  marks: {
    bold: {},
    italic: {},
    underline: {},
    strike: {},
    code: {
      code: true,
    },
    highlight: {},
    link: {
      inclusive: false,
      attrs: {
        href: { default: "" },
      },
    },
  },
}
