import { describe, expect, it } from "@effect/vitest"
import { Predicate } from "effect"
import type { ParseRule, TagParseRule } from "prosemirror-model"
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

function makeFakeAnchor(href: string, hasDataBlock = false): HTMLElement {
  return Object.assign(Object.create(null), {
    hasAttribute: (name: string) => name === "data-block" && hasDataBlock,
    getAttribute: (name: string) => (name === "href" ? href : null),
  })
}

function makeFakeFigure(src: string, caption = ""): HTMLElement {
  return Object.assign(Object.create(null), {
    getAttribute: (name: string) => (name === "data-width-pct" ? "80" : null),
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

describe("proseMirrorSchema", () => {
  it("drops unsafe href schemes in link parseDOM and omits unsafe href in toDOM", () => {
    const linkSpec = proseMirrorSchema.marks.link!.spec
    const parseRule = requireTagParseRule(linkSpec.parseDOM?.[0], "link mark")
    const safeMark = proseMirrorSchema.marks.link!.create({ href: "https://typespace.dev" })
    const unsafeMark = proseMirrorSchema.marks.link!.create({ href: "javascript:alert(1)" })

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

  it("sanitizes unsafe image_block src values in parseDOM and toDOM", () => {
    const imageSpec = proseMirrorSchema.nodes.image_block!.spec
    const parseRule = requireTagParseRule(imageSpec.parseDOM?.[0], "image_block node")

    const unsafeNode = proseMirrorSchema.nodes.image_block!.create({
      src: "data:image/svg+xml;base64,PHN2Zz4=",
      caption: "Untrusted",
      widthPct: 75,
    })

    const safeNode = proseMirrorSchema.nodes.image_block!.create({
      src: "/media/ws-1/pic.png",
      caption: "Trusted",
      widthPct: 75,
    })

    expect({
      parsedSvg: parseRule.getAttrs?.(makeFakeFigure("data:image/svg+xml,<svg/>", "SVG")),
      parsedSafe: parseRule.getAttrs?.(makeFakeFigure("/media/ws-1/pic.png", "OK")),
    }).toEqual({
      parsedSvg: { src: "", caption: "SVG", widthPct: 80 },
      parsedSafe: { src: "/media/ws-1/pic.png", caption: "OK", widthPct: 80 },
    })

    expect(imageSpec.toDOM?.(unsafeNode)).toEqual([
      "figure",
      { "data-block": "image", "data-width-pct": "75" },
      ["img", { src: "", alt: "Untrusted" }],
      ["figcaption", "Untrusted"],
    ])
    expect(imageSpec.toDOM?.(safeNode)).toEqual([
      "figure",
      { "data-block": "image", "data-width-pct": "75" },
      ["img", { src: "/media/ws-1/pic.png", alt: "Trusted" }],
      ["figcaption", "Trusted"],
    ])
  })
})
