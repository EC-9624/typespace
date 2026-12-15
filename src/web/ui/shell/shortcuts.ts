import { HtmlSubscription } from "effect/ui/html"
import { AppMessage, type AppModel } from "./app-model.ts"

export function appShellShortcuts(model: AppModel) {
  return HtmlSubscription.onDocument(
    "keydown",
    (payload) => {
      if (payload.composing) return undefined

      if (payload.key === "Escape" && model.searchOpen) {
        return AppMessage.ClosedSearchPalette()
      }

      if ((payload.meta || payload.ctrl) && !payload.shift && payload.key.toLowerCase() === "k") {
        return model.searchOpen
          ? AppMessage.ClosedSearchPalette()
          : AppMessage.OpenedSearchPalette()
      }

      if ((payload.meta || payload.ctrl) && payload.key === "\\") {
        return AppMessage.ClickedToggleSidebar()
      }

      if ((payload.meta || payload.ctrl) && !payload.shift && payload.key.toLowerCase() === "s") {
        return AppMessage.RequestedSaveNow()
      }

      return undefined
    },
    { preventDefault: true, capture: true },
  )
}
