import { describe, expect, it } from "@effect/vitest"
import { ICONS, SVG_NS, svgRootAttrs } from "./icons.ts"

const VALID_SVG_TAGS: ReadonlySet<string> = new Set([
  "path",
  "line",
  "rect",
  "circle",
  "polyline",
])

describe("SVG_NS", () => {
  it("exposes the canonical W3C SVG XML namespace", () => {
    expect(SVG_NS).toBe("http://www.w3.org/2000/svg")
  })
})

describe("ICONS", () => {
  it("defines non-empty SVG primitive arrays with valid child tags and string attributes", () => {
    const entries = Object.values(ICONS)

    expect(entries.length).toBeGreaterThan(0)
    expect(entries.every((primitives) => primitives.length > 0)).toBe(true)
    expect(
      entries.every((primitives) =>
        primitives.every(
          (primitive) =>
            VALID_SVG_TAGS.has(primitive.tag) && Object.keys(primitive.attrs).length > 0,
        ),
      ),
    ).toBe(true)
  })
})

describe("svgRootAttrs", () => {
  it("returns default size, stroke width, and accessibility attributes when called without options", () => {
    expect(svgRootAttrs()).toEqual({
      width: "14",
      height: "14",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
  })

  it("overrides size and strokeWidth when custom options are provided", () => {
    const attrs = svgRootAttrs({ size: 20, strokeWidth: 2.2 })

    expect({
      width: attrs.width,
      height: attrs.height,
      strokeWidth: attrs["stroke-width"],
    }).toEqual({
      width: "20",
      height: "20",
      strokeWidth: "2.2",
    })
  })
})
