import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  ICONS,
  type IconName,
  type IconOptions,
  type SvgPrimitive,
  describeSvgPrimitive,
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
  const described = describeSvgPrimitive(primitive)

  return h[described.tag].attrs(described.attrs)
}
