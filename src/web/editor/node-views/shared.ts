import { Predicate } from "effect"
import { type Transaction } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import { AllowedMediaMime, MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import { isSafeImageUrl } from "../../../shared/domain/url.ts"
import { ICONS, type IconName, type IconOptions, SVG_NS, svgRootAttrs } from "../../../shared/icons.ts"

const ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set(AllowedMediaMime.literals)

export interface InteractiveNodeViewHost {
  readonly state: EditorView["state"]
  readonly dom: Pick<HTMLElement, "addEventListener" | "removeEventListener" | "clientWidth">
  dispatch(tr: Transaction): void
}

export interface NodeViewClients {
  readonly uploadImage: (file: File, signal?: AbortSignal) => Promise<string | null>
}

export interface ImageUploadHandlers {
  readonly onPreview: (dataUrl: string) => void
  readonly onUploaded: (publicUrl: string, previewDataUrl: string) => void
  readonly isStillCurrent?: (previewDataUrl: string) => boolean
  readonly onError?: () => void
  readonly signal?: AbortSignal
}

interface ElOptions<K extends keyof HTMLElementTagNameMap> {
  readonly className?: string
  readonly text?: string
  readonly attrs?: Readonly<Record<string, string>>
  readonly props?: Partial<HTMLElementTagNameMap[K]>
}

export const defaultLocalNodeViewClients: NodeViewClients = {
  uploadImage: async () => null,
}

export function clampImageWidth(widthPct: number): number {
  if (!Number.isFinite(widthPct)) return 100

  const clamped = Math.min(114, Math.max(42, widthPct))

  if (Math.abs(clamped - 100) <= 3) return 100

  return Math.round(clamped)
}

export function createSvgIcon(name: IconName, options?: IconOptions): Element {
  const svg = document.createElementNS(SVG_NS, "svg")

  Object.entries(svgRootAttrs(options)).forEach((entry) => {
    svg.setAttribute(entry[0], entry[1])
  })

  ICONS[name].forEach((primitive) => {
    const child = document.createElementNS(SVG_NS, primitive.tag)

    Object.entries(primitive.attrs).forEach((entry) => {
      child.setAttribute(entry[0], entry[1])
    })

    svg.appendChild(child)
  })

  return svg
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts?: ElOptions<K>,
  ...children: ReadonlyArray<Element>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)

  if (opts?.className !== undefined) node.className = opts.className

  if (opts?.text !== undefined) node.textContent = opts.text

  if (opts?.attrs) {
    Object.entries(opts.attrs).forEach((entry) => {
      node.setAttribute(entry[0], entry[1])
    })
  }

  if (opts?.props) {
    Object.assign(node, opts.props)
  }

  children.forEach((child) => {
    node.appendChild(child)
  })

  return node
}

export function isImeComposingKey(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
  return event.isComposing || event.keyCode === 229
}

export function validateImageFile(file: File): string | null {
  if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
    return "Unsupported image type. Use JPEG, PNG, WebP, AVIF, or GIF."
  }

  if (file.size <= 0) {
    return "Image file is empty."
  }

  if (file.size > MAX_MEDIA_BYTE_SIZE) {
    return "Image exceeds the 10MB upload limit."
  }

  return null
}

export function readFileAsDataUrl(file: File, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Image file read aborted"))

      return
    }

    const reader = new FileReader()

    const onAbort = () => {
      reader.abort()
    }

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort)
    }

    reader.onload = () => {
      cleanup()

      if (Predicate.isString(reader.result)) {
        resolve(reader.result)

        return
      }

      reject(new Error("Failed to read image file"))
    }

    reader.onerror = () => {
      cleanup()
      reject(reader.error ?? new Error("Failed to read image file"))
    }

    reader.onabort = () => {
      cleanup()
      reject(new Error("Image file read aborted"))
    }

    signal?.addEventListener("abort", onAbort, { once: true })
    reader.readAsDataURL(file)
  })
}

export async function uploadImageWithPreview(
  file: File,
  clients: NodeViewClients,
  handlers: ImageUploadHandlers,
): Promise<void> {
  if (handlers.signal?.aborted) return

  const dataUrl = await readFileAsDataUrl(file, handlers.signal).catch(() => null)

  if (handlers.signal?.aborted) return

  if (dataUrl === null) {
    handlers.onError?.()

    return
  }

  if (handlers.isStillCurrent && !handlers.isStillCurrent(dataUrl)) return

  handlers.onPreview(dataUrl)

  if (handlers.signal?.aborted || (handlers.isStillCurrent && !handlers.isStillCurrent(dataUrl))) {
    return
  }

  const publicUrl = await clients.uploadImage(file, handlers.signal).catch(() => null)

  if (publicUrl === null || publicUrl.length === 0 || !isSafeImageUrl(publicUrl)) return

  if (handlers.signal?.aborted || (handlers.isStillCurrent && !handlers.isStillCurrent(dataUrl))) {
    return
  }

  handlers.onUploaded(publicUrl.trim(), dataUrl)
}
