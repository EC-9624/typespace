import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  ICONS,
  type IconName,
  type IconOptions,
  SvgPrimitive,
  svgRootAttrs,
} from "@typespace/shared/icons/icon-paths"

export type { IconName }

export function renderIcon<Msg>(h: Html.H<Msg>, name: IconName, options?: IconOptions) {
  return h.svg
    .class("shrink-0")
    .attrs(svgRootAttrs(options))
    .children(...ICONS[name].map((primitive) => renderPrimitive(h, primitive)))
}

function renderPrimitive<Msg>(h: Html.H<Msg>, primitive: SvgPrimitive): View.Input<Msg> {
  return SvgPrimitive.$match(primitive, {
    Path: (item) => h.path.attr("d", item.d),
    Line: (item) =>
      h.line.attrs({
        x1: String(item.x1),
        y1: String(item.y1),
        x2: String(item.x2),
        y2: String(item.y2),
      }),
    Rect: (item) =>
      h.rect.attrs({
        x: String(item.x),
        y: String(item.y),
        width: String(item.width),
        height: String(item.height),
        rx: item.rx !== undefined ? String(item.rx) : undefined,
        ry: item.ry !== undefined ? String(item.ry) : undefined,
      }),
    Circle: (item) =>
      h.circle.attrs({
        cx: String(item.cx),
        cy: String(item.cy),
        r: String(item.r),
        fill: item.fill,
      }),
    Polyline: (item) => h.polyline.attr("points", item.points),
  })
}
