import { describe, expect, it } from "@effect/vitest"
import { Predicate } from "effect"
import { DOMParser, type ParseRule, type TagParseRule } from "prosemirror-model"
import { proseMirrorSchema } from "./schema.ts"

function isTagParseRule(rule: ParseRule): rule is TagParseRule {
  return "tag" in rule && Predicate.isString(rule.tag)
}

function requireTagParseRule(rule: ParseRule | undefined, label: string): TagParseRule {
  if (!rule || !isTagParseRule(rule)) {
    throw new Error(`Expected tag parse rule for ${label}`)
  }

  return rule
}

function makeFakeAnchor(href: string): HTMLElement {
  return Object.assign(Object.create(null), {
    hasAttribute: () => false,
    getAttribute: (name: string) => (name === "href" ? href : null),
  })
}

function makeFakeFigure(src: string, caption = "", widthPct: string | null = "80"): HTMLElement {
  return Object.assign(Object.create(null), {
    getAttribute: (name: string) => (name === "data-width-pct" ? widthPct : null),
    querySelector: (selector: string) => {
      if (selector === "img") {
        return {
          getAttribute: (name: string) => {
            if (name === "src") return src

            return name === "alt" ? caption : null
          },
        }
      }

      if (selector === "figcaption") {
        return { textContent: caption }
      }

      return null
    },
  })
}

function makeFakeBold(fontWeight: string): HTMLElement {
  return Object.assign(Object.create(null), {
    style: { fontWeight },
  })
}

interface FakeParseNode {
  readonly nodeType: number
  readonly nodeName: string
  readonly textContent: string
  readonly nodeValue?: string
  readonly childNodes: ReadonlyArray<FakeParseNode>
  readonly firstChild: FakeParseNode | null
  nextSibling: FakeParseNode | null
  readonly style?: Readonly<Record<string, string>>
  readonly matches?: (selector: string) => boolean
  readonly getAttribute?: (name: string) => string | null
  readonly hasAttribute?: (name: string) => boolean
}

function fakeText(text: string): FakeParseNode {
  return {
    nodeType: 3,
    nodeName: "#text",
    nodeValue: text,
    textContent: text,
    childNodes: [],
    firstChild: null,
    nextSibling: null,
  }
}

function fakeElement(
  tag: string,
  children: ReadonlyArray<FakeParseNode>,
  options?: {
    readonly attrs?: Readonly<Record<string, string>>
    readonly style?: Readonly<Record<string, string>>
  },
): FakeParseNode {
  const attrs = options?.attrs ?? {}
  const style = options?.style ?? {}

  children.forEach((child, idx) => {
    child.nextSibling = children[idx + 1] ?? null
  })

  return {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    textContent: children.map((child) => child.textContent).join(""),
    childNodes: children,
    firstChild: children[0] ?? null,
    nextSibling: null,
    style,
    getAttribute: (name) => attrs[name] ?? null,
    hasAttribute: (name) => name in attrs,
    matches: (selector) => {
      if (selector === tag) return true

      if (selector === "a[href]") return tag === "a" && "href" in attrs

      return false
    },
  }
}

describe("proseMirrorSchema", () => {
  it("drops unsafe href schemes in link parseDOM and omits unsafe href in toDOM", () => {
    const linkMark = proseMirrorSchema.marks.link
    const linkSpec = linkMark.spec
    const parseRule = requireTagParseRule(linkSpec.parseDOM?.[0], "link mark")
    const safeMark = linkMark.create({ href: "https://typespace.dev" })
    const unsafeMark = linkMark.create({ href: "javascript:alert(1)" })

    expect({
      parsedSafe: parseRule.getAttrs?.(makeFakeAnchor("https://typespace.dev")),
      parsedUnsafe: parseRule.getAttrs?.(makeFakeAnchor("javascript:alert(1)")),
      parsedProtocolRelative: parseRule.getAttrs?.(makeFakeAnchor("//evil.example.com")),
    }).toEqual({
      parsedSafe: { href: "https://typespace.dev" },
      parsedUnsafe: false,
      parsedProtocolRelative: false,
    })

    expect(linkSpec.toDOM?.(safeMark, true)).toEqual([
      "a",
      { href: "https://typespace.dev", rel: "noopener noreferrer" },
      0,
    ])
    expect(linkSpec.toDOM?.(unsafeMark, true)).toEqual(["a", { rel: "noopener noreferrer" }, 0])
  })

  it("sanitizes unsafe image_block src values and omits empty src in toDOM", () => {
    const imageNode = proseMirrorSchema.nodes.image_block
    const imageSpec = imageNode.spec
    const parseRule = requireTagParseRule(imageSpec.parseDOM?.[0], "image_block node")

    const unsafeNode = imageNode.create({
      src: "data:image/svg+xml;base64,PHN2Zz4=",
      caption: "Untrusted",
      widthPct: 75,
    })

    const safeNode = imageNode.create({
      src: "/media/ws-1/pic.png",
      caption: "Trusted",
      widthPct: 75,
    })

    expect({
      parsedSvg: parseRule.getAttrs?.(makeFakeFigure("data:image/svg+xml,<svg/>", "SVG")),
      parsedJs: parseRule.getAttrs?.(makeFakeFigure("javascript:alert(1)", "JS")),
      parsedSafe: parseRule.getAttrs?.(makeFakeFigure("/media/ws-1/pic.png", "OK")),
    }).toEqual({
      parsedSvg: { src: "", caption: "SVG", widthPct: 80 },
      parsedJs: { src: "", caption: "JS", widthPct: 80 },
      parsedSafe: { src: "/media/ws-1/pic.png", caption: "OK", widthPct: 80 },
    })

    expect(imageSpec.toDOM?.(unsafeNode)).toEqual([
      "figure",
      { "data-block": "image", "data-width-pct": "75" },
      ["img", { alt: "Untrusted" }],
      ["figcaption", "Untrusted"],
    ])
    expect(imageSpec.toDOM?.(safeNode)).toEqual([
      "figure",
      { "data-block": "image", "data-width-pct": "75" },
      ["img", { src: "/media/ws-1/pic.png", alt: "Trusted" }],
      ["figcaption", "Trusted"],
    ])
  })

  it("clamps image_block data-width-pct into [42, 114] and defaults invalid values to 100", () => {
    const imageSpec = proseMirrorSchema.nodes.image_block.spec
    const parseRule = requireTagParseRule(imageSpec.parseDOM?.[0], "image_block node")

    expect({
      tooNarrow: parseRule.getAttrs?.(makeFakeFigure("/media/a.png", "", "12")),
      tooWide: parseRule.getAttrs?.(makeFakeFigure("/media/a.png", "", "240")),
      missing: parseRule.getAttrs?.(makeFakeFigure("/media/a.png", "", null)),
      zero: parseRule.getAttrs?.(makeFakeFigure("/media/a.png", "", "0")),
    }).toEqual({
      tooNarrow: { src: "/media/a.png", caption: "", widthPct: 42 },
      tooWide: { src: "/media/a.png", caption: "", widthPct: 114 },
      missing: { src: "/media/a.png", caption: "", widthPct: 100 },
      zero: { src: "/media/a.png", caption: "", widthPct: 100 },
    })
  })

  it("ignores Google Docs normal-weight <b> wrappers while matching real bold <b> tags", () => {
    const boldSpec = proseMirrorSchema.marks.bold.spec
    const bRule = requireTagParseRule(boldSpec.parseDOM?.[1], "bold b tag")

    expect({
      normalWeight: bRule.getAttrs?.(makeFakeBold("normal")),
      boldWeight: bRule.getAttrs?.(makeFakeBold("bold")),
      unsetWeight: bRule.getAttrs?.(makeFakeBold("")),
    }).toEqual({
      normalWeight: false,
      boldWeight: null,
      unsetWeight: null,
    })
  })

  it("flattens nested paragraphs inside pasted blockquotes with hard_break separators", () => {
    const parser = DOMParser.fromSchema(proseMirrorSchema)

    const root: globalThis.Node = Object.assign(
      Object.create(null),
      fakeElement("div", [
        fakeElement("blockquote", [
          fakeElement("p", [fakeText("Hello "), fakeElement("strong", [fakeText("there")])]),
          fakeElement("p", [fakeText("World")]),
        ]),
      ]),
    )

    const doc = parser.parse(root)
    const quote = doc.child(0)

    expect(doc.childCount).toBe(1)
    expect(quote.type.name).toBe("blockquote")
    expect(
      quote.content.content.map((child) => ({
        type: child.type.name,
        text: child.text,
        marks: child.marks.map((mark) => mark.type.name),
      })),
    ).toEqual([
      { type: "text", text: "Hello ", marks: [] },
      { type: "text", text: "there", marks: ["bold"] },
      { type: "hard_break", text: undefined, marks: [] },
      { type: "text", text: "World", marks: [] },
    ])
  })

  it("disallows inline marks on hard_break nodes", () => {
    expect(proseMirrorSchema.nodes.hard_break.spec.marks).toBe("")
    expect(proseMirrorSchema.nodes.hard_break.allowsMarkType(proseMirrorSchema.marks.bold)).toBe(false)
  })
})
