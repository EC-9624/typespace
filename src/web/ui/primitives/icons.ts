import type { Html } from "effect/ui/html"
import { ICONS, type IconName, type IconOptions, svgRootAttrs } from "../../../shared/icons.ts"

export type { IconName }

export function renderIcon<Msg>(h: Html.H<Msg>, name: IconName, options?: IconOptions) {
  return h.svg
    .class("shrink-0")
    .attrs(svgRootAttrs(options))
    .children(...ICONS[name].map((primitive) => h[primitive.tag].attrs(primitive.attrs)))
}
