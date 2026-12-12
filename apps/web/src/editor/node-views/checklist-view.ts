import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { type NodeView } from "prosemirror-view"
import { createSvgIcon } from "./dom-icons.ts"
import { type InteractiveNodeViewHost } from "./shared.ts"

export function createChecklistNodeView(
  initialNode: Node,
  view: InteractiveNodeViewHost,
  getPos: () => number | undefined,
): NodeView {
  const state = { node: initialNode }
  const dom = document.createElement("div")
  dom.setAttribute("data-block", "checklist")
  const initialChecked = Predicate.isBoolean(initialNode.attrs.checked) ? initialNode.attrs.checked : false
  dom.setAttribute("data-checked", initialChecked ? "true" : "false")
  dom.className = "flex items-start gap-2.5 my-1.5"

  const checkboxWrap = document.createElement("span")
  checkboxWrap.contentEditable = "false"
  checkboxWrap.className = "pt-[3px] shrink-0 select-none"

  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("role", "checkbox")
  button.setAttribute("aria-label", "Toggle checklist item")
  button.setAttribute("aria-checked", initialChecked ? "true" : "false")
  button.className = "w-6 h-6 -m-1 rounded-md inline-flex items-center justify-center cursor-pointer"

  const checkboxBox = document.createElement("span")
  checkboxBox.setAttribute("aria-hidden", "true")
  button.appendChild(checkboxBox)

  const syncCheckboxVisual = (checked: boolean) => {
    dom.setAttribute("data-checked", checked ? "true" : "false")
    button.setAttribute("aria-checked", checked ? "true" : "false")
    checkboxBox.className = checked
      ? "w-4 h-4 rounded-[4px] flex items-center justify-center border border-[var(--ed-accent)] bg-[var(--ed-accent)] text-white transition-colors"
      : "w-4 h-4 rounded-[4px] flex items-center justify-center border border-[var(--ed-border-strong)] bg-transparent text-transparent hover:border-[var(--ed-accent)] transition-colors"
    checkboxBox.replaceChildren(
      ...(checked ? [createSvgIcon("check", { size: 11, strokeWidth: 2.5 })] : []),
    )
  }

  syncCheckboxVisual(initialChecked)

  const handleMouseDown = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }

  const handleToggle = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()

    const pos = getPos()

    if (pos === undefined) return

    const currentChecked = Predicate.isBoolean(state.node.attrs.checked) ? state.node.attrs.checked : false

    view.dispatch(
      view.state.tr.setNodeMarkup(pos, undefined, {
        ...state.node.attrs,
        checked: !currentChecked,
      }),
    )
  }

  button.addEventListener("mousedown", handleMouseDown)
  button.addEventListener("click", handleToggle)

  checkboxWrap.appendChild(button)

  const contentDOM = document.createElement("div")
  contentDOM.setAttribute("data-checklist-content", "true")
  contentDOM.className = initialChecked
    ? "flex-1 min-w-0 line-through text-[var(--ed-ink-muted)]"
    : "flex-1 min-w-0"

  dom.appendChild(checkboxWrap)
  dom.appendChild(contentDOM)

  return {
    dom,
    contentDOM,
    update(updatedNode) {
      if (updatedNode.type.name !== "checklist_item") return false

      state.node = updatedNode
      const checked = Predicate.isBoolean(updatedNode.attrs.checked) ? updatedNode.attrs.checked : false
      syncCheckboxVisual(checked)
      contentDOM.className = checked
        ? "flex-1 min-w-0 line-through text-[var(--ed-ink-muted)]"
        : "flex-1 min-w-0"

      return true
    },
    stopEvent(event) {
      return event.target instanceof globalThis.Node && checkboxWrap.contains(event.target)
    },
    ignoreMutation(mutation) {
      if (mutation.target === dom && mutation.type === "attributes") return true

      return checkboxWrap.contains(mutation.target)
    },
    destroy() {
      button.removeEventListener("mousedown", handleMouseDown)
      button.removeEventListener("click", handleToggle)
    },
  }
}
