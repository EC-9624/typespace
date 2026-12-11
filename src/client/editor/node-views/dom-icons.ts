import {
  ICONS,
  type IconName,
  type IconOptions,
  SVG_NS,
  type SvgPrimitive,
  describeSvgPrimitive,
  svgRootAttrs,
} from "../../../shared/icons/icon-paths.ts"

export interface SvgDomNode<Self> {
  setAttribute(name: string, value: string): void
  appendChild(child: Self): Self
}

export interface SvgDomFactory<Node extends SvgDomNode<Node>> {
  createElementNS(ns: string, tag: string): Node
}

export function createSvgIcon(name: IconName, options?: IconOptions): Element
export function createSvgIcon<Node extends SvgDomNode<Node>>(
  name: IconName,
  options: IconOptions | undefined,
  dom: SvgDomFactory<Node>,
): Node
export function createSvgIcon(
  name: IconName,
  options?: IconOptions,
  dom: SvgDomFactory<Element> = document,
): Element {
  const svg = dom.createElementNS(SVG_NS, "svg")
  applyAttrs(svg, svgRootAttrs(options))

  ICONS[name].forEach((primitive) => {
    svg.appendChild(createPrimitiveElement(dom, primitive))
  })

  return svg
}

function createPrimitiveElement<Node extends SvgDomNode<Node>>(
  dom: SvgDomFactory<Node>,
  primitive: SvgPrimitive,
): Node {
  const spec = describeSvgPrimitive(primitive)
  const element = dom.createElementNS(SVG_NS, spec.tag)

  applyAttrs(element, spec.attrs)

  return element
}

function applyAttrs<Node extends SvgDomNode<Node>>(
  element: Node,
  attrs: Record<string, string | undefined>,
) {
  Object.entries(attrs).forEach((entry) => {
    if (entry[1] !== undefined) element.setAttribute(entry[0], entry[1])
  })
}
