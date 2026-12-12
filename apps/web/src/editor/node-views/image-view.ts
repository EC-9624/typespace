import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { TextSelection } from "prosemirror-state"
import { type NodeView } from "prosemirror-view"
import { AllowedMediaMime, MAX_MEDIA_BYTE_SIZE } from "@typespace/shared/api/contracts"
import { clampImageWidth } from "../commands/media-commands.ts"
import { proseMirrorSchema } from "../schema.ts"
import { createSvgIcon } from "./dom-icons.ts"
import {
  type InteractiveNodeViewHost,
  type NodeViewClients,
  defaultLocalNodeViewClients,
  isImeComposingKey,
  isSafeImageUrl,
  readFileAsDataUrl,
} from "./shared.ts"

const ALLOWED_IMAGE_MIMES: ReadonlySet<string> = new Set(AllowedMediaMime.literals)

const ALLOWED_IMAGE_ACCEPT = AllowedMediaMime.literals.join(",")

const RESIZE_KEY_TRANSFORMS = new Map<string, (width: number) => number>([
  ["ArrowLeft", (width) => width - 5],
  ["ArrowDown", (width) => width - 5],
  ["ArrowRight", (width) => width + 5],
  ["ArrowUp", (width) => width + 5],
  ["Home", () => 42],
  ["End", () => 114],
  ["0", () => 100],
  ["Enter", () => 100],
])

interface ImageAttrPatch {
  readonly src?: string
  readonly caption?: string
  readonly widthPct?: number
}

interface ImageDragState {
  active: boolean
  side: "left" | "right"
  startX: number
  startWidth: number
  currentWidth: number
  abort: AbortController | null
}

export function createImageNodeView(
  initialNode: Node,
  view: InteractiveNodeViewHost,
  getPos: () => number | undefined,
  clients: NodeViewClients = defaultLocalNodeViewClients,
): NodeView {
  const nodeState = { node: initialNode }

  const dragState: ImageDragState = {
    active: false,
    side: "right",
    startX: 0,
    startWidth: 100,
    currentWidth: 100,
    abort: null,
  }

  const uiState = { urlMode: false }

  const dom = document.createElement("figure")
  dom.setAttribute("data-block", "image")
  dom.className = "group relative mx-auto my-5 select-none transition-[width] duration-75"

  const frame = document.createElement("div")
  frame.className =
    "relative rounded-xl border border-dashed border-[var(--ed-border-strong)] bg-transparent hover:bg-[var(--ed-subtle)]/65 transition-colors"

  const img = document.createElement("img")
  img.draggable = false
  img.className = "w-full h-auto block object-cover"

  const emptyPanel = document.createElement("div")
  emptyPanel.className = "w-full"

  const emptyControls = document.createElement("div")
  emptyControls.className = "w-full"

  const fileInput = document.createElement("input")
  fileInput.type = "file"
  fileInput.accept = ALLOWED_IMAGE_ACCEPT
  fileInput.className = "hidden"

  const idleRow = document.createElement("div")
  idleRow.className = "h-11 px-3.5 flex items-center justify-between gap-3"

  const uploadBtn = document.createElement("button")
  uploadBtn.type = "button"
  uploadBtn.setAttribute("aria-label", "Upload image")
  uploadBtn.className =
    "h-full flex-1 min-w-0 flex items-center gap-2.5 text-left text-xs text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] cursor-pointer transition-colors"

  const uploadIcon = document.createElement("span")
  uploadIcon.className = "text-[var(--ed-ink-muted)] shrink-0 inline-flex items-center"
  uploadIcon.appendChild(createSvgIcon("image"))

  const uploadLabel = document.createElement("span")
  uploadLabel.className = "font-medium text-[var(--ed-ink-2)]"
  uploadLabel.textContent = "Add an image"

  const uploadHint = document.createElement("span")
  uploadHint.className = "text-[var(--ed-ink-muted)] hidden sm:inline"
  uploadHint.textContent = "or drop a file"

  uploadBtn.appendChild(uploadIcon)
  uploadBtn.appendChild(uploadLabel)
  uploadBtn.appendChild(uploadHint)

  const pasteLinkBtn = document.createElement("button")
  pasteLinkBtn.type = "button"
  pasteLinkBtn.className =
    "h-6 px-2 rounded-md text-[11px] font-medium text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer transition-colors shrink-0"
  pasteLinkBtn.textContent = "Paste link"

  idleRow.appendChild(uploadBtn)
  idleRow.appendChild(pasteLinkBtn)

  const urlRow = document.createElement("div")
  urlRow.className = "h-11 px-3.5 flex items-center gap-2"
  urlRow.style.display = "none"

  const linkIcon = document.createElement("span")
  linkIcon.className = "text-[var(--ed-ink-muted)] shrink-0 inline-flex items-center"
  linkIcon.appendChild(createSvgIcon("link"))

  const urlInput = document.createElement("input")
  urlInput.type = "url"
  urlInput.setAttribute("aria-label", "Image URL")
  urlInput.placeholder = "Paste image link and press Enter…"
  urlInput.className =
    "flex-1 min-w-0 bg-transparent text-xs text-[var(--ed-ink)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50"

  const embedBtn = document.createElement("button")
  embedBtn.type = "button"
  embedBtn.className =
    "h-6 px-2 rounded-md text-[11px] font-medium text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer shrink-0"
  embedBtn.textContent = "Apply"

  const cancelUrlBtn = document.createElement("button")
  cancelUrlBtn.type = "button"
  cancelUrlBtn.setAttribute("aria-label", "Cancel image link")
  cancelUrlBtn.className =
    "w-6 h-6 rounded-md inline-flex items-center justify-center text-xs text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer shrink-0"
  cancelUrlBtn.textContent = "×"

  const imageStatus = document.createElement("div")
  imageStatus.setAttribute("role", "alert")
  imageStatus.setAttribute("aria-live", "polite")
  imageStatus.className = "px-3.5 pb-2.5 text-[11px] text-[var(--ed-accent)] hidden"

  urlRow.appendChild(linkIcon)
  urlRow.appendChild(urlInput)
  urlRow.appendChild(embedBtn)
  urlRow.appendChild(cancelUrlBtn)
  emptyControls.appendChild(fileInput)
  emptyControls.appendChild(idleRow)
  emptyControls.appendChild(urlRow)
  emptyControls.appendChild(imageStatus)
  emptyPanel.appendChild(emptyControls)

  const imageActions = document.createElement("div")
  imageActions.className =
    "inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity absolute top-2.5 right-2.5 p-0.5 rounded-full bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]"

  const replaceBtn = document.createElement("button")
  replaceBtn.type = "button"
  replaceBtn.className =
    "h-5 px-2 rounded-full inline-flex items-center text-[11px] font-medium text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors"
  replaceBtn.textContent = "Replace"

  const removeBtn = document.createElement("button")
  removeBtn.type = "button"
  removeBtn.setAttribute("aria-label", "Remove image")
  removeBtn.title = "Remove image"
  removeBtn.className =
    "w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--ed-bubble-ink)]/75 hover:text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors"
  removeBtn.appendChild(createSvgIcon("close", { size: 11 }))

  imageActions.appendChild(replaceBtn)
  imageActions.appendChild(removeBtn)

  const leftHandle = createResizeHandle("left")
  const rightHandle = createResizeHandle("right")

  const sizePill = document.createElement("div")
  sizePill.className =
    "hidden absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]"

  const figcaption = document.createElement("figcaption")
  figcaption.className = "hidden"

  const captionInput = document.createElement("input")
  captionInput.type = "text"
  captionInput.setAttribute("aria-label", "Image caption")
  captionInput.placeholder = "Add a caption…"
  captionInput.className =
    "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] outline-none"

  frame.appendChild(img)
  frame.appendChild(emptyPanel)
  frame.appendChild(imageActions)
  frame.appendChild(leftHandle)
  frame.appendChild(rightHandle)
  frame.appendChild(sizePill)
  dom.appendChild(frame)
  dom.appendChild(figcaption)
  dom.appendChild(captionInput)

  const setImageStatus = (message: string | null) => {
    if (!message) {
      imageStatus.textContent = ""
      imageStatus.classList.add("hidden")

      return
    }

    imageStatus.textContent = message
    imageStatus.classList.remove("hidden")
  }

  const updateNodeAttrs = (patch: ImageAttrPatch, addToHistory = true) => {
    const pos = getPos()

    if (pos === undefined) return

    const tr = view.state.tr.setNodeMarkup(pos, undefined, {
      ...nodeState.node.attrs,
      ...patch,
    })

    if (!addToHistory) {
      tr.setMeta("addToHistory", false)
    }

    view.dispatch(tr)
  }

  const syncEmptyMode = () => {
    idleRow.style.display = uiState.urlMode ? "none" : "flex"
    urlRow.style.display = uiState.urlMode ? "flex" : "none"
  }

  const exitUrlMode = () => {
    uiState.urlMode = false
    urlInput.value = ""
    setImageStatus(null)
    syncEmptyMode()
  }

  const syncFromNode = (node: Node) => {
    const attrs = readImageAttrs(node)

    if (!dragState.active) {
      dom.style.width = `${attrs.widthPct}%`
      dom.setAttribute("data-width-pct", String(attrs.widthPct))
      leftHandle.setAttribute("aria-valuenow", String(attrs.widthPct))
      rightHandle.setAttribute("aria-valuenow", String(attrs.widthPct))
    }

    if (attrs.src.length > 0) {
      uiState.urlMode = false
      frame.className =
        "relative rounded-xl overflow-hidden border border-[var(--ed-border)] bg-[var(--ed-subtle)]"
      img.src = attrs.src
      img.alt = attrs.caption
      img.style.display = "block"
      emptyPanel.style.display = "none"
      imageActions.style.display = ""
      replaceBtn.style.display = ""
      leftHandle.style.display = "flex"
      rightHandle.style.display = "flex"
      captionInput.style.display = "block"
      captionInput.className =
        attrs.caption.length > 0
          ? "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50"
          : "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"

      if (document.activeElement !== captionInput) {
        captionInput.value = attrs.caption
      }

      return
    }

    frame.className =
      "relative rounded-xl border border-dashed border-[var(--ed-border-strong)] bg-transparent hover:bg-[var(--ed-subtle)]/65 transition-colors"
    img.removeAttribute("src")
    img.style.display = "none"
    emptyPanel.style.display = "block"
    emptyControls.style.display = "block"
    syncEmptyMode()
    imageActions.style.display = "none"
    replaceBtn.style.display = "none"
    leftHandle.style.display = "none"
    rightHandle.style.display = "none"
    captionInput.style.display = "none"
  }

  syncFromNode(initialNode)

  const handleSelectedFile = (file: File) => {
    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      setImageStatus("Unsupported image type. Use JPEG, PNG, WebP, AVIF, or GIF.")

      return
    }

    if (file.size <= 0 || file.size > MAX_MEDIA_BYTE_SIZE) {
      setImageStatus("Image exceeds the 10MB upload limit.")

      return
    }

    setImageStatus(null)

    void readFileAsDataUrl(file)
      .then(async (dataUrl) => {
        updateNodeAttrs({ src: dataUrl })
        const publicUrl = await clients.uploadImage(file)

        if (publicUrl !== null && publicUrl.length > 0) {
          updateNodeAttrs({ src: publicUrl }, false)
        }
      })
      .catch(() => {
        setImageStatus("Unable to read image file.")
      })
  }

  const submitImageUrl = () => {
    const candidate = urlInput.value.trim()

    if (!isSafeImageUrl(candidate)) {
      setImageStatus("Use a valid https://, http://, /, or data:image/ URL.")

      return
    }

    setImageStatus(null)
    updateNodeAttrs({ src: candidate })
  }

  const onUploadClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    fileInput.click()
  }

  const onFileChange = () => {
    const file = fileInput.files?.[0]

    if (file) {
      handleSelectedFile(file)
    }

    fileInput.value = ""
  }

  const onPasteLinkClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    uiState.urlMode = true
    syncEmptyMode()
    urlInput.focus()
  }

  const onCancelUrlClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    exitUrlMode()
  }

  const onEmbedClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    submitImageUrl()
  }

  const onUrlKeydown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault()
      event.stopPropagation()

      if (isImeComposingKey(event)) return

      submitImageUrl()

      return
    }

    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      exitUrlMode()
    }
  }

  const onReplaceClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    exitUrlMode()
    updateNodeAttrs({ src: "" })
  }

  const onRemoveClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()

    const pos = getPos()

    if (pos === undefined) return

    const endPos = pos + nodeState.node.nodeSize

    if (view.state.doc.childCount === 1) {
      const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

      if (!paragraph) return

      const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, paragraph)
      tr.setSelection(TextSelection.create(tr.doc, 1))
      view.dispatch(tr.scrollIntoView())

      return
    }

    const tr = view.state.tr.delete(pos, endPos)
    view.dispatch(tr.scrollIntoView())
  }

  const commitCaption = () => {
    const nextCaption = captionInput.value

    if (nextCaption !== readImageAttrs(nodeState.node).caption) {
      updateNodeAttrs({ caption: nextCaption })
    }
  }

  const onCaptionKeydown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault()

      if (isImeComposingKey(event)) return

      commitCaption()
      captionInput.blur()
    }
  }

  const onFrameDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes("Files")) return

    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = "copy"
  }

  const onFrameDrop = (event: DragEvent) => {
    const file = event.dataTransfer?.files[0]

    if (!file) return

    event.preventDefault()
    event.stopPropagation()
    handleSelectedFile(file)
  }

  const onPointerMove = (event: PointerEvent) => {
    if (!dragState.active) return

    const containerWidth = view.dom.clientWidth > 0 ? view.dom.clientWidth : 680
    const deltaX = event.clientX - dragState.startX
    const signedDelta = dragState.side === "right" ? deltaX : -deltaX
    const deltaPct = ((signedDelta * 2) / containerWidth) * 100
    const nextWidth = clampImageWidth(dragState.startWidth + deltaPct)

    dragState.currentWidth = nextWidth
    dom.style.width = `${nextWidth}%`
    dom.setAttribute("data-width-pct", String(nextWidth))
    sizePill.textContent = `${nextWidth}%`
  }

  const finishDrag = () => {
    if (!dragState.active) return

    dragState.active = false
    dragState.abort?.abort()
    dragState.abort = null
    sizePill.classList.add("hidden")

    const committedWidth = clampImageWidth(dragState.currentWidth)

    if (nodeState.node.attrs.widthPct !== committedWidth) {
      updateNodeAttrs({ widthPct: committedWidth })
    }
  }

  const startDrag = (side: "left" | "right") => (event: PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()

    dragState.abort?.abort()
    const dragAbort = new AbortController()
    const dragSignal = dragAbort.signal

    dragState.active = true
    dragState.side = side
    dragState.startX = event.clientX
    dragState.startWidth = readImageAttrs(nodeState.node).widthPct
    dragState.currentWidth = dragState.startWidth
    dragState.abort = dragAbort

    sizePill.textContent = `${dragState.currentWidth}%`
    sizePill.classList.remove("hidden")

    window.addEventListener("pointermove", onPointerMove, { signal: dragSignal })
    window.addEventListener("pointerup", finishDrag, { signal: dragSignal })
    window.addEventListener("pointercancel", finishDrag, { signal: dragSignal })
  }

  const resetWidth = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    updateNodeAttrs({ widthPct: 100 })
  }

  const onResizeKeydown = (event: KeyboardEvent) => {
    const transform = RESIZE_KEY_TRANSFORMS.get(event.key)

    if (!transform) return

    event.preventDefault()
    event.stopPropagation()
    updateNodeAttrs({ widthPct: clampImageWidth(transform(readImageAttrs(nodeState.node).widthPct)) })
  }

  const listeners = new AbortController()
  const signal = listeners.signal

  uploadBtn.addEventListener("click", onUploadClick, { signal })
  fileInput.addEventListener("change", onFileChange, { signal })
  pasteLinkBtn.addEventListener("click", onPasteLinkClick, { signal })
  cancelUrlBtn.addEventListener("click", onCancelUrlClick, { signal })
  embedBtn.addEventListener("click", onEmbedClick, { signal })
  urlInput.addEventListener("keydown", onUrlKeydown, { signal })
  replaceBtn.addEventListener("click", onReplaceClick, { signal })
  removeBtn.addEventListener("click", onRemoveClick, { signal })
  captionInput.addEventListener("change", commitCaption, { signal })
  captionInput.addEventListener("blur", commitCaption, { signal })
  captionInput.addEventListener("keydown", onCaptionKeydown, { signal })
  frame.addEventListener("dragover", onFrameDragOver, { signal })
  frame.addEventListener("drop", onFrameDrop, { signal })
  leftHandle.addEventListener("pointerdown", startDrag("left"), { signal })
  rightHandle.addEventListener("pointerdown", startDrag("right"), { signal })
  leftHandle.addEventListener("keydown", onResizeKeydown, { signal })
  rightHandle.addEventListener("keydown", onResizeKeydown, { signal })
  leftHandle.addEventListener("dblclick", resetWidth, { signal })
  rightHandle.addEventListener("dblclick", resetWidth, { signal })

  return {
    dom,
    update(updatedNode) {
      if (updatedNode.type.name !== "image_block") return false

      nodeState.node = updatedNode
      syncFromNode(updatedNode)

      return true
    },
    stopEvent(event) {
      if (!(event.target instanceof globalThis.Node)) return false

      return (
        emptyControls.contains(event.target) ||
        imageActions.contains(event.target) ||
        captionInput.contains(event.target) ||
        leftHandle.contains(event.target) ||
        rightHandle.contains(event.target)
      )
    },
    ignoreMutation() {
      return true
    },
    destroy() {
      dragState.abort?.abort()
      listeners.abort()
    },
  }
}

function createResizeHandle(side: "left" | "right"): HTMLDivElement {
  const handle = document.createElement("div")
  handle.setAttribute("data-resize-handle", side)
  handle.setAttribute("role", "slider")
  handle.setAttribute("tabindex", "0")
  handle.setAttribute("aria-label", `Resize image width from ${side} edge`)
  handle.setAttribute("aria-valuemin", "42")
  handle.setAttribute("aria-valuemax", "114")
  handle.setAttribute("aria-valuenow", "100")
  handle.className = `absolute ${side}-0 top-1/2 -translate-y-1/2 w-4 h-16 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-ew-resize transition-opacity`

  const bar = document.createElement("span")
  bar.setAttribute("aria-hidden", "true")
  bar.className =
    "w-[4px] h-[44px] rounded-full bg-[var(--ed-bubble-bg)]/85 border border-[var(--ed-bubble-border)]"
  handle.appendChild(bar)

  return handle
}

function readImageAttrs(node: Node) {
  return {
    widthPct: clampImageWidth(Predicate.isNumber(node.attrs.widthPct) ? node.attrs.widthPct : 100),
    src: Predicate.isString(node.attrs.src) ? node.attrs.src : "",
    caption: Predicate.isString(node.attrs.caption) ? node.attrs.caption : "",
  }
}
