import { EditorState } from "prosemirror-state"
import { reorderTopLevelBlock } from "./commands/block-commands.ts"
import { BLOCK_DRAG_MIME } from "./contract.ts"

interface DragDropRect {
  readonly top: number
  readonly bottom: number
}

interface DragDropContainer {
  appendChild(node: HTMLElement): void
  getBoundingClientRect(): DragDropRect
  contains(other: globalThis.Node | null): boolean
  addEventListener: EventTarget["addEventListener"]
  removeEventListener: EventTarget["removeEventListener"]
}

interface DragDropView {
  readonly state: EditorState
  readonly dom: { readonly children: ArrayLike<EventTarget> }
  updateState(state: EditorState): void
}

export function attachBlockDragDrop(args: {
  readonly container: DragDropContainer
  readonly view: DragDropView
  readonly isEditable: () => boolean
  readonly onReordered: (next: EditorState) => void
}): () => void {
  const dropGuide = document.createElement("div")
  dropGuide.setAttribute("data-drop-guide", "true")
  dropGuide.className =
    "hidden pointer-events-none absolute left-0 right-0 h-[2px] rounded-full bg-[var(--ed-accent)] z-30"
  args.container.appendChild(dropGuide)

  const hideDropGuide = () => {
    dropGuide.classList.add("hidden")
  }

  const resolveDropSlot = (clientY: number) => {
    const containerRect = args.container.getBoundingClientRect()
    const childCount = args.view.state.doc.childCount

    if (childCount === 0) return null

    const slots = Array.from({ length: childCount }, (_, idx) => {
      const childEl = args.view.dom.children[idx]

      if (!(childEl instanceof HTMLElement)) return null

      const rect = childEl.getBoundingClientRect()

      return { idx, rect, midY: rect.top + rect.height / 2 }
    }).filter((entry) => entry !== null)

    const target = slots.find((slot) => clientY < slot.midY)

    if (target) {
      return {
        slotIndex: target.idx,
        top: target.rect.top - containerRect.top - 1,
      }
    }

    const last = slots[slots.length - 1]

    if (!last) return null

    return {
      slotIndex: childCount,
      top: last.rect.bottom - containerRect.top - 1,
    }
  }

  const onDragOver = (event: Event) => {
    if (!isDragEvent(event) || !args.isEditable()) return

    if (!event.dataTransfer?.types.includes(BLOCK_DRAG_MIME)) return

    event.preventDefault()
    event.dataTransfer.dropEffect = "move"

    const slot = resolveDropSlot(event.clientY)

    if (!slot) {
      hideDropGuide()

      return
    }

    dropGuide.style.top = `${slot.top}px`
    dropGuide.classList.remove("hidden")
  }

  const onDragLeave = (event: Event) => {
    if (
      isDragEvent(event) &&
      event.relatedTarget instanceof globalThis.Node &&
      args.container.contains(event.relatedTarget)
    ) {
      return
    }

    hideDropGuide()
  }

  const onDrop = (event: Event) => {
    hideDropGuide()

    if (!isDragEvent(event) || !args.isEditable()) return

    const rawFrom = event.dataTransfer?.getData(BLOCK_DRAG_MIME)

    if (!rawFrom) return

    event.preventDefault()

    const fromIndex = Number(rawFrom)
    const slot = resolveDropSlot(event.clientY)

    if (!Number.isInteger(fromIndex) || !slot) return

    const targetIndex = slot.slotIndex > fromIndex ? slot.slotIndex - 1 : slot.slotIndex
    const next = reorderTopLevelBlock(args.view.state, fromIndex, targetIndex)

    if (!next) return

    args.view.updateState(next)
    args.onReordered(next)
  }

  args.container.addEventListener("dragover", onDragOver)
  args.container.addEventListener("dragleave", onDragLeave)
  args.container.addEventListener("drop", onDrop)

  return () => {
    args.container.removeEventListener("dragover", onDragOver)
    args.container.removeEventListener("dragleave", onDragLeave)
    args.container.removeEventListener("drop", onDrop)
    dropGuide.remove()
  }
}

function isDragEvent(event: Event): event is DragEvent {
  return "dataTransfer" in event || "relatedTarget" in event
}
