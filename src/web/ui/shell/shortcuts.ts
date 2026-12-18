import { HtmlSubscription } from "effect/ui/html"
import { AppMessage, type AppModel } from "./app-model.ts"

export function appShellShortcuts(model: AppModel) {
  return HtmlSubscription.onDocument(
    "keydown",
    (payload) => {
      if (payload.composing || payload.repeat) return undefined

      if (payload.key === "Escape") {
        if (model.searchOpen) return AppMessage.ClosedSearchPalette()

        if (model.mobileViewport && model.sidebarOpen) {
          return AppMessage.ClickedToggleSidebar()
        }

        return undefined
      }

      const hasPrimaryModifier = (payload.meta || payload.ctrl) && !payload.alt && !payload.shift

      if (!hasPrimaryModifier) return undefined

      const key = payload.key.toLowerCase()

      if (key === "k") {
        return model.searchOpen
          ? AppMessage.ClosedSearchPalette()
          : AppMessage.OpenedSearchPalette()
      }

      if (model.searchOpen) return undefined

      if (payload.key === "\\") {
        return AppMessage.ClickedToggleSidebar()
      }

      if (key === "s") {
        return AppMessage.RequestedSaveNow()
      }

      return undefined
    },
    { preventDefault: true, capture: true },
  )
}
