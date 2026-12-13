import { Data } from "effect"
import { DESIGN_TOKENS } from "../design/tokens.ts"

export const SVG_NS = "http://www.w3.org/2000/svg"
const DEFAULT_SIZE = DESIGN_TOKENS.layout.iconSize
const DEFAULT_STROKE_WIDTH = DESIGN_TOKENS.layout.iconStrokeWidth

export type SvgPrimitive = Data.TaggedEnum<{
  Path: { readonly d: string }
  Line: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
  Rect: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly rx?: number | undefined
    readonly ry?: number | undefined
  }
  Circle: {
    readonly cx: number
    readonly cy: number
    readonly r: number
    readonly fill?: string | undefined
  }
  Polyline: { readonly points: string }
}>

export const SvgPrimitive = Data.taggedEnum<SvgPrimitive>()

export const ICONS = {
  // Navigation & chrome
  sidebar: [rect(3, 3, 18, 18, 2), path("M9 3v18")],
  chevronRight: [path("m9 18 6-6-6-6")],
  chevronDown: [path("m6 9 6 6 6-6")],
  more: [
    circle(12, 12, 1, "currentColor"),
    circle(19, 12, 1, "currentColor"),
    circle(5, 12, 1, "currentColor"),
  ],
  grip: [
    circle(9, 6, 1),
    circle(15, 6, 1),
    circle(9, 12, 1),
    circle(15, 12, 1),
    circle(9, 18, 1),
    circle(15, 18, 1),
  ],
  list: [
    path("M3 6h.01"),
    path("M3 12h.01"),
    path("M3 18h.01"),
    path("M8 6h13"),
    path("M8 12h13"),
    path("M8 18h13"),
  ],
  grid: [
    rect(3, 3, 7, 7, 1),
    rect(14, 3, 7, 7, 1),
    rect(14, 14, 7, 7, 1),
    rect(3, 14, 7, 7, 1),
  ],

  // Files & folders
  folder: [
    path(
      "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    ),
  ],
  folderPlus: [
    path("M12 10v6"),
    path("M9 13h6"),
    path(
      "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
    ),
  ],
  folderOpen: [
    path(
      "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
    ),
  ],
  file: [
    path("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"),
    path("M14 2v4a2 2 0 0 0 2 2h4"),
    path("M10 13h4"),
    path("M10 17h4"),
  ],

  // Actions
  search: [circle(11, 11, 8), path("m21 21-4.3-4.3")],
  plus: [path("M12 5v14"), path("M5 12h14")],
  close: [path("M18 6 6 18"), path("m6 6 12 12")],
  check: [path("M20 6 9 17l-5-5")],
  undo: [path("M3 7v6h6"), path("M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13")],
  arrowUp: [line(12, 19, 12, 5), polyline("5 12 12 5 19 12")],
  arrowDown: [line(12, 5, 12, 19), polyline("19 12 12 19 5 12")],
  link: [
    path("M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"),
    path("M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"),
  ],
  unlink: [
    path("m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"),
    path("m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"),
    line(8, 2, 8, 5),
    line(2, 8, 5, 8),
    line(16, 19, 16, 22),
    line(19, 16, 22, 16),
  ],
  externalLink: [
    path("M15 3h6v6"),
    path("M10 14 21 3"),
    path("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
  ],
  edit: [
    path("M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"),
    path(
      "M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",
    ),
  ],
  copy: [
    rect(8, 2, 8, 4, 1, 1),
    path("M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"),
  ],
  duplicate: [
    rect(9, 9, 13, 13, 2, 2),
    path("M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"),
  ],
  trash: [
    path("M3 6h18"),
    path("M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"),
    path("M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"),
  ],

  // Theme
  sun: [
    circle(12, 12, 4),
    path("M12 2v2"),
    path("M12 20v2"),
    path("m4.93 4.93 1.41 1.41"),
    path("m17.66 17.66 1.41 1.41"),
    path("M2 12h2"),
    path("M20 12h2"),
    path("m6.34 17.66-1.41 1.41"),
    path("m19.07 4.93-1.41 1.41"),
  ],
  moon: [path("M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z")],

  // Editor blocks
  paragraph: [line(4, 6, 20, 6), line(4, 12, 18, 12), line(4, 18, 14, 18)],
  heading1: [path("M4 6v12"), path("M12 6v12"), path("M4 12h8"), path("M17 10l2-2v10")],
  heading2: [
    path("M4 6v12"),
    path("M11 6v12"),
    path("M4 12h7"),
    path("M15 10a2.5 2.5 0 0 1 5 0c0 2-5 4-5 8h5"),
  ],
  blockquote: [path("M6 5v14"), line(11, 8, 20, 8), line(11, 13, 18, 13), line(11, 18, 16, 18)],
  callout: [rect(3, 4, 18, 16, 3), line(12, 11, 12, 16), circle(12, 8, 0.75)],
  checklist: [
    rect(3, 5, 6, 6, 1.5),
    polyline("4.5 8 5.5 9 7.5 6.8"),
    line(12, 8, 21, 8),
    rect(3, 14, 6, 6, 1.5),
    line(12, 17, 21, 17),
  ],
  code: [polyline("8 8 4 12 8 16"), polyline("16 8 20 12 16 16"), line(13.5, 6, 10.5, 18)],
  divider: [line(3, 12, 21, 12)],
  image: [rect(3, 4, 18, 16, 2.5), circle(8.5, 9, 1.5), polyline("21 15 16 10 5 20")],
} as const satisfies Record<string, ReadonlyArray<SvgPrimitive>>

export type IconName = keyof typeof ICONS

export interface IconOptions {
  readonly size?: number | undefined
  readonly strokeWidth?: number | undefined
}

export function svgRootAttrs(options?: IconOptions) {
  const size = String(options?.size ?? DEFAULT_SIZE)
  const strokeWidth = String(options?.strokeWidth ?? DEFAULT_STROKE_WIDTH)

  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": strokeWidth,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  } as const
}

type SvgChildTag = "path" | "line" | "rect" | "circle" | "polyline"

export function describeSvgPrimitive(primitive: SvgPrimitive): {
  readonly tag: SvgChildTag
  readonly attrs: Record<string, string | undefined>
} {
  return SvgPrimitive.$match(primitive, {
    Path: (item) => ({ tag: "path" as const, attrs: { d: item.d } }),
    Line: (item) => ({
      tag: "line" as const,
      attrs: {
        x1: String(item.x1),
        y1: String(item.y1),
        x2: String(item.x2),
        y2: String(item.y2),
      },
    }),
    Rect: (item) => ({
      tag: "rect" as const,
      attrs: {
        x: String(item.x),
        y: String(item.y),
        width: String(item.width),
        height: String(item.height),
        rx: item.rx !== undefined ? String(item.rx) : undefined,
        ry: item.ry !== undefined ? String(item.ry) : undefined,
      },
    }),
    Circle: (item) => ({
      tag: "circle" as const,
      attrs: {
        cx: String(item.cx),
        cy: String(item.cy),
        r: String(item.r),
        fill: item.fill,
      },
    }),
    Polyline: (item) => ({ tag: "polyline" as const, attrs: { points: item.points } }),
  })
}

function path(d: string) {
  return SvgPrimitive.Path({ d })
}

function line(x1: number, y1: number, x2: number, y2: number) {
  return SvgPrimitive.Line({ x1, y1, x2, y2 })
}

function rect(
  x: number,
  y: number,
  width: number,
  height: number,
  rx?: number,
  ry?: number,
) {
  return SvgPrimitive.Rect({ x, y, width, height, rx, ry })
}

function circle(cx: number, cy: number, r: number, fill?: string) {
  return SvgPrimitive.Circle({ cx, cy, r, fill })
}

function polyline(points: string) {
  return SvgPrimitive.Polyline({ points })
}
