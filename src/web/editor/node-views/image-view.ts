import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { type NodeView } from "prosemirror-view"
import { AllowedMediaMime } from "../../../shared/api/contracts.ts"
import { isSafeImageUrl } from "../../../shared/domain/url.ts"
import { deleteTopLevelBlockTr } from "../commands/block-commands.ts"
import {
  type InteractiveNodeViewHost,
  type NodeViewClients,
  clampImageWidth,
  createSvgIcon,
  defaultLocalNodeViewClients,
  el,
  isImeComposingKey,
  uploadImageWithPreview,
  validateImageFile,
} from "./shared.ts"

const ALLOWED_IMAGE_ACCEPT = AllowedMediaMime.literals.join(",")

const FRAME_EMPTY_CLASS =
  "relative rounded-xl border border-dashed border-[var(--ed-border-strong)] bg-transparent hover:bg-[var(--ed-subtle)]/65 transition-colors"

const FRAME_FILLED_CLASS =
  "relative rounded-xl overflow-hidden border border-[var(--ed-border)] bg-[var(--ed-subtle)]"

const CAPTION_BASE_CLASS =
  "mt-2 w-full bg-transparent text-center text-xs text-[var(--ed-ink-2)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50"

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
  pointerId: number | null
  side: "left" | "right"
  startX: number
  startWidth: number
  currentWidth: number
  abort: AbortController | null
}

interface ImageUploadState {
  gen: number
  abort: AbortController | null
  expectedSrc: string | null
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
    pointerId: null,
    side: "right",
    startX: 0,
    startWidth: 100,
    currentWidth: 100,
    abort: null,
  }

  const uploadState: ImageUploadState = {
    gen: 0,
    abort: null,
    expectedSrc: null,
  }

  const uiState = { urlMode: false, destroyed: false }

  const dom = el("figure", {
    attrs: { "data-block": "image" },
    className: "group relative mx-auto my-5 select-none transition-[width] duration-75",
  })

  const img = el("img", {
    className: "w-full h-auto block object-cover",
    props: { draggable: false },
  })

  const fileInput = el("input", {
    className: "hidden",
    props: { type: "file", accept: ALLOWED_IMAGE_ACCEPT },
  })

  const uploadBtn = el(
    "button",
    {
      attrs: { "aria-label": "Upload image" },
      className:
        "h-full flex-1 min-w-0 flex items-center gap-2.5 text-left text-xs text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] cursor-pointer transition-colors",
      props: { type: "button" },
    },
    el("span", { className: "text-[var(--ed-ink-muted)] shrink-0 inline-flex items-center" }, createSvgIcon("image")),
    el("span", { className: "font-medium text-[var(--ed-ink-2)]", text: "Add an image" }),
    el("span", { className: "text-[var(--ed-ink-muted)] hidden sm:inline", text: "or drop a file" }),
  )

  const pasteLinkBtn = el("button", {
    className:
      "h-6 px-2 rounded-md text-[11px] font-medium text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer transition-colors shrink-0",
    text: "Paste link",
    props: { type: "button" },
  })

  const idleRow = el("div", { className: "h-11 px-3.5 flex items-center justify-between gap-3" }, uploadBtn, pasteLinkBtn)

  const urlInput = el("input", {
    attrs: { "aria-label": "Image URL" },
    className:
      "flex-1 min-w-0 bg-transparent text-xs text-[var(--ed-ink)] placeholder:text-[var(--ed-ink-muted)] rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/50",
    props: { type: "url", placeholder: "Paste image link and press Enter…" },
  })

  const embedBtn = el("button", {
    className:
      "h-6 px-2 rounded-md text-[11px] font-medium text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer shrink-0",
    text: "Apply",
    props: { type: "button" },
  })

  const cancelUrlBtn = el("button", {
    attrs: { "aria-label": "Cancel image link" },
    className:
      "w-6 h-6 rounded-md inline-flex items-center justify-center text-xs text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer shrink-0",
    text: "×",
    props: { type: "button" },
  })

  const urlRow = el(
    "div",
    { className: "h-11 px-3.5 flex items-center gap-2" },
    el("span", { className: "text-[var(--ed-ink-muted)] shrink-0 inline-flex items-center" }, createSvgIcon("link")),
    urlInput,
    embedBtn,
    cancelUrlBtn,
  )

  const imageStatus = el("div", {
    attrs: { role: "alert" },
    className: "mt-1.5 px-3.5 text-[11px] text-[var(--ed-accent)] hidden",
  })

  const emptyControls = el("div", { className: "w-full" }, fileInput, idleRow, urlRow)

  const replaceBtn = el("button", {
    className:
      "h-5 px-2 rounded-full inline-flex items-center text-[11px] font-medium text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors",
    text: "Replace",
    props: { type: "button" },
  })

  const removeBtn = el(
    "button",
    {
      attrs: { "aria-label": "Remove image" },
      className:
        "w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--ed-bubble-ink)]/75 hover:text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] cursor-pointer transition-colors",
      props: { type: "button", title: "Remove image" },
    },
    createSvgIcon("close", { size: 11 }),
  )

  const imageActions = el(
    "div",
    {
      className:
        "inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity absolute top-2.5 right-2.5 p-0.5 rounded-full bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]",
    },
    replaceBtn,
    removeBtn,
  )

  const resizeHandles = (["left", "right"] as const).map((side) => ({
    side,
    el: createResizeHandle(side),
  }))

  const sizePill = el("div", {
    className:
      "hidden absolute bottom-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] border border-[var(--ed-bubble-border)] shadow-[var(--ed-shadow-pop)]",
  })

  const captionInput = el("input", {
    attrs: { "aria-label": "Image caption" },
    className: CAPTION_BASE_CLASS,
    props: { type: "text", placeholder: "Add a caption…" },
  })

  const frame = el(
    "div",
    { className: FRAME_EMPTY_CLASS },
    img,
    emptyControls,
    imageActions,
    ...resizeHandles.map((handle) => handle.el),
    sizePill,
  )

  dom.appendChild(frame)
  dom.appendChild(imageStatus)
  dom.appendChild(captionInput)

  const cancelPendingUpload = () => {
    uploadState.gen += 1
    uploadState.abort?.abort()
    uploadState.abort = null
    uploadState.expectedSrc = null
  }

  const setImageStatus = (message: string | null) => {
    if (!message) {
      imageStatus.textContent = ""
      imageStatus.classList.add("hidden")

      return
    }

    imageStatus.textContent = message
    imageStatus.classList.remove("hidden")
  }

  const applyWidth = (widthPct: number) => {
    const bleedMargin = widthPct > 100 ? `${(100 - widthPct) / 2}%` : ""

    dom.style.width = `${widthPct}%`
    dom.style.marginLeft = bleedMargin
    dom.style.marginRight = bleedMargin
    dom.setAttribute("data-width-pct", String(widthPct))
    resizeHandles.forEach((handle) => {
      handle.el.setAttribute("aria-valuenow", String(widthPct))
    })
  }

  const updateNodeAttrs = (patch: ImageAttrPatch, addToHistory = true) => {
    const pos = getPos()

    if (pos === undefined) return

    const current = view.state.doc.nodeAt(pos)

    if (current === null || current.type.name !== "image_block") return

    const tr = view.state.tr.setNodeMarkup(pos, undefined, {
      ...current.attrs,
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
      applyWidth(attrs.widthPct)
    }

    const hasImage = attrs.src.length > 0 && isSafeImageUrl(attrs.src)

    frame.className = hasImage ? FRAME_FILLED_CLASS : FRAME_EMPTY_CLASS
    img.style.display = hasImage ? "block" : "none"
    emptyControls.style.display = hasImage ? "none" : "block"
    imageActions.style.display = hasImage ? "" : "none"
    captionInput.style.display = hasImage ? "block" : "none"
    resizeHandles.forEach((handle) => {
      handle.el.style.display = hasImage ? "flex" : "none"
    })

    if (!hasImage) {
      img.removeAttribute("src")
      syncEmptyMode()

      return
    }

    uiState.urlMode = false

    if (img.getAttribute("src") !== attrs.src) {
      img.setAttribute("src", attrs.src)
    }

    img.alt = attrs.caption
    captionInput.className =
      attrs.caption.length > 0
        ? CAPTION_BASE_CLASS
        : `${CAPTION_BASE_CLASS} opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity`

    if (document.activeElement !== captionInput) {
      captionInput.value = attrs.caption
    }
  }

  syncFromNode(initialNode)

  const handleSelectedFile = (file: File) => {
    const validationError = validateImageFile(file)

    if (validationError !== null) {
      setImageStatus(validationError)

      return
    }

    setImageStatus(null)
    cancelPendingUpload()

    const expectedGen = uploadState.gen
    const uploadAbort = new AbortController()
    const uploadSignal = uploadAbort.signal
    const previewState = { applied: false }

    uploadState.abort = uploadAbort

    void uploadImageWithPreview(file, clients, {
      signal: uploadSignal,
      onPreview: (dataUrl) => {
        uploadState.expectedSrc = dataUrl
        updateNodeAttrs({ src: dataUrl })
        previewState.applied = true
      },
      isStillCurrent: (dataUrl) => {
        if (uiState.destroyed || uploadSignal.aborted || uploadState.gen !== expectedGen) return false

        const pos = getPos()

        if (pos === undefined) return false

        const current = view.state.doc.nodeAt(pos)

        if (current === null || current.type.name !== "image_block") return false

        if (previewState.applied && current.attrs.src !== dataUrl) return false

        return true
      },
      onUploaded: (publicUrl) => {
        uploadState.expectedSrc = publicUrl
        updateNodeAttrs({ src: publicUrl }, false)
      },
      onError: () => {
        if (!uiState.destroyed && !uploadSignal.aborted && uploadState.gen === expectedGen) {
          setImageStatus("Unable to read image file.")
        }
      },
    })
  }

  const submitImageUrl = () => {
    const candidate = urlInput.value.trim()

    if (!isSafeImageUrl(candidate)) {
      setImageStatus("Use a valid https://, http://, /, or data:image/ URL.")

      return
    }

    cancelPendingUpload()
    setImageStatus(null)
    updateNodeAttrs({ src: candidate })
  }

  const removeBlock = () => {
    const pos = getPos()

    if (pos === undefined) return

    const current = view.state.doc.nodeAt(pos)

    if (current === null || current.type.name !== "image_block") return

    const tr = deleteTopLevelBlockTr(view.state, pos, current.nodeSize)

    if (tr) {
      view.dispatch(tr)
    }
  }

  const onFileChange = () => {
    const file = fileInput.files?.[0]

    if (file) {
      handleSelectedFile(file)
    }

    fileInput.value = ""
  }

  const onUrlKeydown = (event: KeyboardEvent) => {
    if (isImeComposingKey(event)) return

    if (event.key === "Enter") {
      event.preventDefault()
      event.stopPropagation()
      submitImageUrl()

      return
    }

    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      exitUrlMode()
    }
  }

  const commitCaption = () => {
    const nextCaption = captionInput.value

    if (nextCaption !== readImageAttrs(nodeState.node).caption) {
      updateNodeAttrs({ caption: nextCaption })
    }
  }

  const onCaptionKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isImeComposingKey(event)) return

    event.preventDefault()
    event.stopPropagation()
    commitCaption()
    captionInput.blur()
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

    if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return

    const containerWidth = view.dom.clientWidth > 0 ? view.dom.clientWidth : 680
    const deltaX = event.clientX - dragState.startX
    const signedDelta = dragState.side === "right" ? deltaX : -deltaX
    const deltaPct = ((signedDelta * 2) / containerWidth) * 100
    const nextWidth = clampImageWidth(dragState.startWidth + deltaPct)

    dragState.currentWidth = nextWidth
    applyWidth(nextWidth)
    sizePill.textContent = `${nextWidth}%`
  }

  const finishDrag = () => {
    if (!dragState.active) return

    dragState.active = false
    dragState.pointerId = null
    dragState.abort?.abort()
    dragState.abort = null
    sizePill.classList.add("hidden")

    const committedWidth = clampImageWidth(dragState.currentWidth)

    if (nodeState.node.attrs.widthPct !== committedWidth) {
      updateNodeAttrs({ widthPct: committedWidth })
    }
  }

  const onPointerFinish = (event: PointerEvent) => {
    if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return

    finishDrag()
  }

  const startDrag = (side: "left" | "right", event: PointerEvent) => {
    dragState.abort?.abort()
    const dragAbort = new AbortController()
    const dragSignal = dragAbort.signal

    dragState.active = true
    dragState.pointerId = event.pointerId
    dragState.side = side
    dragState.startX = event.clientX
    dragState.startWidth = readImageAttrs(nodeState.node).widthPct
    dragState.currentWidth = dragState.startWidth
    dragState.abort = dragAbort

    sizePill.textContent = `${dragState.currentWidth}%`
    sizePill.classList.remove("hidden")

    window.addEventListener("pointermove", onPointerMove, { signal: dragSignal })
    window.addEventListener("pointerup", onPointerFinish, { signal: dragSignal })
    window.addEventListener("pointercancel", onPointerFinish, { signal: dragSignal })
    window.addEventListener("blur", finishDrag, { signal: dragSignal })
  }

  const onResizeKeydown = (event: KeyboardEvent) => {
    const transform = RESIZE_KEY_TRANSFORMS.get(event.key)

    if (!transform) return

    event.preventDefault()
    event.stopPropagation()

    const currentWidth = readImageAttrs(nodeState.node).widthPct
    const nextWidth = clampImageWidth(transform(currentWidth))

    if (nextWidth !== currentWidth) {
      updateNodeAttrs({ widthPct: nextWidth })
    }
  }

  const listeners = new AbortController()
  const signal = listeners.signal

  uploadBtn.addEventListener("click", onStopped(() => fileInput.click()), { signal })
  fileInput.addEventListener("change", onFileChange, { signal })
  pasteLinkBtn.addEventListener(
    "click",
    onStopped(() => {
      uiState.urlMode = true
      syncEmptyMode()
      urlInput.focus()
    }),
    { signal },
  )
  cancelUrlBtn.addEventListener("click", onStopped(exitUrlMode), { signal })
  embedBtn.addEventListener("click", onStopped(submitImageUrl), { signal })
  urlInput.addEventListener("keydown", onUrlKeydown, { signal })
  replaceBtn.addEventListener(
    "click",
    onStopped(() => {
      cancelPendingUpload()
      exitUrlMode()
      updateNodeAttrs({ src: "" })
    }),
    { signal },
  )
  removeBtn.addEventListener("click", onStopped(removeBlock), { signal })
  captionInput.addEventListener("change", commitCaption, { signal })
  captionInput.addEventListener("blur", commitCaption, { signal })
  captionInput.addEventListener("keydown", onCaptionKeydown, { signal })
  frame.addEventListener("dragover", onFrameDragOver, { signal })
  frame.addEventListener("drop", onFrameDrop, { signal })

  resizeHandles.forEach((handle) => {
    handle.el.addEventListener(
      "pointerdown",
      (event: PointerEvent) => {
        if (event.button !== 0) return

        event.preventDefault()
        event.stopPropagation()
        startDrag(handle.side, event)
      },
      { signal },
    )
    handle.el.addEventListener("keydown", onResizeKeydown, { signal })
    handle.el.addEventListener(
      "dblclick",
      onStopped(() => {
        if (readImageAttrs(nodeState.node).widthPct !== 100) {
          updateNodeAttrs({ widthPct: 100 })
        }
      }),
      { signal },
    )
  })

  return {
    dom,
    update(updatedNode) {
      if (updatedNode.type.name !== "image_block") return false

      const prevSrc = readImageAttrs(nodeState.node).src
      const nextSrc = readImageAttrs(updatedNode).src

      if (nextSrc !== prevSrc) {
        const isExpectedSrc = nextSrc === uploadState.expectedSrc

        if (isExpectedSrc) {
          uploadState.expectedSrc = null
        }

        if (!isExpectedSrc) {
          cancelPendingUpload()
        }
      }

      nodeState.node = updatedNode
      syncFromNode(updatedNode)

      return true
    },
    stopEvent(event) {
      const target = event.target

      if (!(target instanceof globalThis.Node)) return false

      return (
        emptyControls.contains(target) ||
        imageActions.contains(target) ||
        captionInput.contains(target) ||
        resizeHandles.some((handle) => handle.el.contains(target))
      )
    },
    ignoreMutation() {
      return true
    },
    destroy() {
      uiState.destroyed = true
      cancelPendingUpload()
      dragState.active = false
      dragState.pointerId = null
      dragState.abort?.abort()
      dragState.abort = null
      listeners.abort()
    },
  }
}

function onStopped<E extends Event>(fn: (event: E) => void): (event: E) => void {
  return (event) => {
    event.preventDefault()
    event.stopPropagation()
    fn(event)
  }
}

function createResizeHandle(side: "left" | "right"): HTMLDivElement {
  return el(
    "div",
    {
      attrs: {
        "data-resize-handle": side,
        role: "slider",
        tabindex: "0",
        "aria-label": `Resize image width from ${side} edge`,
        "aria-valuemin": "42",
        "aria-valuemax": "114",
        "aria-valuenow": "100",
      },
      className: `absolute ${side}-0 top-1/2 -translate-y-1/2 w-4 h-16 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 cursor-ew-resize transition-opacity`,
    },
    el("span", {
      attrs: { "aria-hidden": "true" },
      className:
        "w-[4px] h-[44px] rounded-full bg-[var(--ed-bubble-bg)]/85 border border-[var(--ed-bubble-border)]",
    }),
  )
}

function readImageAttrs(node: Node) {
  return {
    widthPct: clampImageWidth(Predicate.isNumber(node.attrs.widthPct) ? node.attrs.widthPct : 100),
    src: Predicate.isString(node.attrs.src) ? node.attrs.src : "",
    caption: Predicate.isString(node.attrs.caption) ? node.attrs.caption : "",
  }
}
