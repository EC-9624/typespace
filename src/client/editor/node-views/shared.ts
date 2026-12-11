import { Predicate } from "effect"
import { type Transaction } from "prosemirror-state"
import { EditorView } from "prosemirror-view"

export interface InteractiveNodeViewHost {
  readonly state: EditorView["state"]
  readonly dom: Pick<HTMLElement, "addEventListener" | "removeEventListener" | "clientWidth">
  dispatch(tr: Transaction): void
}

export interface NodeViewClients {
  readonly uploadImage: (file: File) => Promise<string | null>
}

export const defaultLocalNodeViewClients: NodeViewClients = {
  uploadImage: async () => null,
}

export function isImeComposingKey(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
  return event.isComposing || event.keyCode === 229
}

export function isSafeImageUrl(raw: string): boolean {
  const trimmed = raw.trim()

  if (trimmed.length === 0) return false

  const lower = trimmed.toLowerCase()

  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("/") ||
    lower.startsWith("data:image/")
  )
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = () => {
      if (Predicate.isString(reader.result)) {
        resolve(reader.result)

        return
      }

      reject(new Error("Failed to read image file"))
    }

    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image file"))
    reader.readAsDataURL(file)
  })
}
