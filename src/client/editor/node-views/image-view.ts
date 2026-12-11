import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { TextSelection } from "prosemirror-state"
import { type NodeView } from "prosemirror-view"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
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

const ALLOWED_IMAGE_MIMES: ReadonlyArray<string> = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]

const ALLOWED_IMAGE_ACCEPT = ALLOWED_IMAGE_MIMES.join(",")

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

  const leftHandle = document.createElement("div")
  leftHandle.setAttribute("data-resize-handle", "left")
  leftHandle.setAttribute("role", "slider")
  leftHandle.setAttribute("tabindex", "0")
  leftHandle.setAttribute("aria-label", "Resize image width from left edge")
  leftHandle.setAttribute("aria-valuemin", "42")
  leftHandle.setAttribute("aria-valuemax", "114")
  leftHandle.setAttribute("aria-valuenow", "100")
  leftHandle.className =
    "absolute left-0 top-1/2 -translate-y-1/2 w-4 h-16 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-ew-resize transition-opacity"

  const leftHandleBar = document.createElement("span")
  leftHandleBar.setAttribute("aria-hidden", "true")
  leftHandleBar.className =
    "w-[4px] h-[44px] rounded-full bg-[var(--ed-bubble-bg)]/85 border border-[var(--ed-bubble-border)]"
  leftHandle.appendChild(leftHandleBar)

  const rightHandle = document.createElement("div")
  rightHandle.setAttribute("data-resize-handle", "right")
  rightHandle.setAttribute("role", "slider")
  rightHandle.setAttribute("tabindex", "0")
  rightHandle.setAttribute("aria-label", "Resize image width from right edge")
  rightHandle.setAttribute("aria-valuemin", "42")
  rightHandle.setAttribute("aria-valuemax", "114")
  rightHandle.setAttribute("aria-valuenow", "100")
  rightHandle.className =
    "absolute right-0 top-1/2 -translate-y-1/2 w-4 h-16 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-ew-resize transition-opacity"

  const rightHandleBar = document.createElement("span")
  rightHandleBar.setAttribute("aria-hidden", "true")
  rightHandleBar.className =
    "w-[4px] h-[44px] rounded-full bg-[var(--ed-bubble-bg)]/85 border border-[var(--ed-bubble-border)]"
  rightHandle.appendChild(rightHandleBar)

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

  const syncFromNode = (node: Node) => {
    const rawWidth = Predicate.isNumber(node.attrs.widthPct) ? node.attrs.widthPct : 100
    const widthPct = clampImageWidth(rawWidth)
    const src = Predicate.isString(node.attrs.src) ? node.attrs.src : ""
    const caption = Predicate.isString(node.attrs.caption) ? node.attrs.caption : ""

    if (!dragState.active) {
      dom.style.width = `${widthPct}%`
      dom.setAttribute("data-width-pct", String(widthPct))
      leftHandle.setAttribute("aria-valuenow", String(widthPct))
      rightHandle.setAttribute("aria-valuenow", String(widthPct))
    }

    if (src.length > 0) {
      uiState.urlMode = false
      frame.className =
        "relative rounded-xl overflow-hidden border border-[var(--ed-border)] bg-[var(--ed-subtle)]"
      img.src = src
      img.alt = caption
      img.style.display = "block"
      emptyPanel.style.display = "none"
      imageActions.style.display = ""
      replaceBtn.style.display = ""
      leftHandle.style.display = "flex"
      rightHandle.style.display = "flex"
      captionInput.style.display = "block"
      captionInput.className =
        caption.length > 0
          ? "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50"
          : "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"

      if (document.activeElement !== captionInput) {
        captionInput.value = caption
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
    if (!ALLOWED_IMAGE_MIMES.includes(file.type)) {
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
    uiState.urlMode = false
    urlInput.value = ""
    setImageStatus(null)
    syncEmptyMode()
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
      uiState.urlMode = false
      urlInput.value = ""
      setImageStatus(null)
      syncEmptyMode()
    }
  }

  const onReplaceClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    uiState.urlMode = false
    urlInput.value = ""
    setImageStatus(null)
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

    const currentCaption = Predicate.isString(nodeState.node.attrs.caption)
      ? nodeState.node.attrs.caption
      : ""

    if (nextCaption !== currentCaption) {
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
    window.removeEventListener("pointermove", onPointerMove)
    window.removeEventListener("pointerup", finishDrag)
    window.removeEventListener("pointercancel", finishDrag)
    sizePill.classList.add("hidden")

    const committedWidth = clampImageWidth(dragState.currentWidth)

    if (nodeState.node.attrs.widthPct !== committedWidth) {
      updateNodeAttrs({ widthPct: committedWidth })
    }
  }

  const startDrag = (side: "left" | "right") => (event: PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()

    const currentWidth = Predicate.isNumber(nodeState.node.attrs.widthPct) ? nodeState.node.attrs.widthPct : 100

    dragState.active = true
    dragState.side = side
    dragState.startX = event.clientX
    dragState.startWidth = clampImageWidth(currentWidth)
    dragState.currentWidth = dragState.startWidth

    sizePill.textContent = `${dragState.currentWidth}%`
    sizePill.classList.remove("hidden")

    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", finishDrag)
    window.addEventListener("pointercancel", finishDrag)
  }

  const resetWidth = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    updateNodeAttrs({ widthPct: 100 })
  }

  const onResizeKeydown = (event: KeyboardEvent) => {
    const currentWidth = Predicate.isNumber(nodeState.node.attrs.widthPct)
      ? clampImageWidth(nodeState.node.attrs.widthPct)
      : 100

    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault()
      event.stopPropagation()
      updateNodeAttrs({ widthPct: clampImageWidth(currentWidth - 5) })

      return
    }

    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault()
      event.stopPropagation()
      updateNodeAttrs({ widthPct: clampImageWidth(currentWidth + 5) })

      return
    }

    if (event.key === "Home") {
      event.preventDefault()
      event.stopPropagation()
      updateNodeAttrs({ widthPct: clampImageWidth(42) })

      return
    }

    if (event.key === "End") {
      event.preventDefault()
      event.stopPropagation()
      updateNodeAttrs({ widthPct: clampImageWidth(114) })

      return
    }

    if (event.key === "0" || event.key === "Enter") {
      event.preventDefault()
      event.stopPropagation()
      updateNodeAttrs({ widthPct: 100 })
    }
  }

  const onLeftDown = startDrag("left")
  const onRightDown = startDrag("right")

  uploadBtn.addEventListener("click", onUploadClick)
  fileInput.addEventListener("change", onFileChange)
  pasteLinkBtn.addEventListener("click", onPasteLinkClick)
  cancelUrlBtn.addEventListener("click", onCancelUrlClick)
  embedBtn.addEventListener("click", onEmbedClick)
  urlInput.addEventListener("keydown", onUrlKeydown)
  replaceBtn.addEventListener("click", onReplaceClick)
  removeBtn.addEventListener("click", onRemoveClick)
  captionInput.addEventListener("change", commitCaption)
  captionInput.addEventListener("blur", commitCaption)
  captionInput.addEventListener("keydown", onCaptionKeydown)
  frame.addEventListener("dragover", onFrameDragOver)
  frame.addEventListener("drop", onFrameDrop)
  leftHandle.addEventListener("pointerdown", onLeftDown)
  rightHandle.addEventListener("pointerdown", onRightDown)
  leftHandle.addEventListener("keydown", onResizeKeydown)
  rightHandle.addEventListener("keydown", onResizeKeydown)
  leftHandle.addEventListener("dblclick", resetWidth)
  rightHandle.addEventListener("dblclick", resetWidth)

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
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", finishDrag)
      window.removeEventListener("pointercancel", finishDrag)
      uploadBtn.removeEventListener("click", onUploadClick)
      fileInput.removeEventListener("change", onFileChange)
      pasteLinkBtn.removeEventListener("click", onPasteLinkClick)
      cancelUrlBtn.removeEventListener("click", onCancelUrlClick)
      embedBtn.removeEventListener("click", onEmbedClick)
      urlInput.removeEventListener("keydown", onUrlKeydown)
      replaceBtn.removeEventListener("click", onReplaceClick)
      removeBtn.removeEventListener("click", onRemoveClick)
      captionInput.removeEventListener("change", commitCaption)
      captionInput.removeEventListener("blur", commitCaption)
      captionInput.removeEventListener("keydown", onCaptionKeydown)
      frame.removeEventListener("dragover", onFrameDragOver)
      frame.removeEventListener("drop", onFrameDrop)
      leftHandle.removeEventListener("pointerdown", onLeftDown)
      rightHandle.removeEventListener("pointerdown", onRightDown)
      leftHandle.removeEventListener("keydown", onResizeKeydown)
      rightHandle.removeEventListener("keydown", onResizeKeydown)
      leftHandle.removeEventListener("dblclick", resetWidth)
      rightHandle.removeEventListener("dblclick", resetWidth)
    },
  }
}
