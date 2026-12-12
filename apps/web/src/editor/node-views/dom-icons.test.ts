import { describe, expect, it } from "@effect/vitest"
import { type SvgDomFactory, createSvgIcon } from "./dom-icons.ts"

interface FakeSvgNode {
  readonly ns: string
  readonly tag: string
  readonly attrs: Record<string, string>
  readonly children: Array<FakeSvgNode>
  setAttribute(name: string, value: string): void
  appendChild(child: FakeSvgNode): FakeSvgNode
}

function makeFakeSvgDom(): SvgDomFactory<FakeSvgNode> {
  return {
    createElementNS(ns, tag) {
      const node: FakeSvgNode = {
        ns,
        tag,
        attrs: {},
        children: [],
        setAttribute(name, value) {
          node.attrs[name] = value
        },
        appendChild(child) {
          node.children.push(child)

          return child
        },
      }

      return node
    },
  }
}

describe("createSvgIcon", () => {
  it("builds a namespaced SVG DOM tree with custom size and strokeWidth", () => {
    const svg = createSvgIcon("check", { size: 11, strokeWidth: 2.5 }, makeFakeSvgDom())

    expect({ ns: svg.ns, tag: svg.tag, width: svg.attrs.width, strokeWidth: svg.attrs["stroke-width"] }).toEqual({
      ns: "http://www.w3.org/2000/svg",
      tag: "svg",
      width: "11",
      strokeWidth: "2.5",
    })
    expect(svg.children.map((child) => ({ ns: child.ns, tag: child.tag, attrs: child.attrs }))).toEqual([
      {
        ns: "http://www.w3.org/2000/svg",
        tag: "path",
        attrs: { d: "M20 6 9 17l-5-5" },
      },
    ])
  })

  it("creates namespaced DOM nodes for all five SVG primitive types", () => {
    const dom = makeFakeSvgDom()
    const checklist = createSvgIcon("checklist", undefined, dom)
    const more = createSvgIcon("more", undefined, dom)

    expect(checklist.children.map((child) => child.tag)).toEqual([
      "rect",
      "polyline",
      "line",
      "rect",
      "line",
    ])
    expect(more.children[0]?.attrs).toEqual({ cx: "12", cy: "12", r: "1", fill: "currentColor" })
  })
})
