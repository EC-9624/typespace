import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { type NodeView } from "prosemirror-view"
import { type InteractiveNodeViewHost, createSvgIcon, el } from "./shared.ts"

export function createChecklistNodeView(
  initialNode: Node,
  view: InteractiveNodeViewHost,
  getPos: () => number | undefined,
): NodeView {
  const state = { node: initialNode }

  const dom = el("div", {
    attrs: { "data-block": "checklist" },
    className: "flex items-start gap-2.5 my-1.5",
  })

  const checkboxBox = el("span", { attrs: { "aria-hidden": "true" } })

  const button = el(
    "button",
    {
      attrs: { role: "checkbox", "aria-label": "Toggle checklist item" },
      className: "w-6 h-6 -m-1 rounded-md inline-flex items-center justify-center cursor-pointer",
      props: { type: "button" },
    },
    checkboxBox,
  )

  const checkboxWrap = el(
    "span",
    { className: "pt-[3px] shrink-0 select-none", props: { contentEditable: "false" } },
    button,
  )

  const contentDOM = el("div", { attrs: { "data-checklist-content": "true" } })

  const syncChecked = (checked: boolean) => {
    const flag = checked ? "true" : "false"
    dom.setAttribute("data-checked", flag)
    button.setAttribute("aria-checked", flag)
    checkboxBox.className = checked
      ? "w-4 h-4 rounded-[4px] flex items-center justify-center border border-[var(--ed-accent)] bg-[var(--ed-accent)] text-white transition-colors"
      : "w-4 h-4 rounded-[4px] flex items-center justify-center border border-[var(--ed-border-strong)] bg-transparent text-transparent hover:border-[var(--ed-accent)] transition-colors"
    checkboxBox.replaceChildren(
      ...(checked ? [createSvgIcon("check", { size: 11, strokeWidth: 2.5 })] : []),
    )
    contentDOM.className = checked
      ? "flex-1 min-w-0 line-through text-[var(--ed-ink-muted)]"
      : "flex-1 min-w-0"
  }

  syncChecked(isChecked(initialNode))

  const listeners = new AbortController()
  const signal = listeners.signal

  button.addEventListener(
    "mousedown",
    (event) => {
      event.preventDefault()
      event.stopPropagation()
    },
    { signal },
  )

  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault()
      event.stopPropagation()

      const pos = getPos()

      if (pos === undefined) return

      view.dispatch(
        view.state.tr.setNodeMarkup(pos, undefined, {
          ...state.node.attrs,
          checked: !isChecked(state.node),
        }),
      )
    },
    { signal },
  )

  dom.appendChild(checkboxWrap)
  dom.appendChild(contentDOM)

  return {
    dom,
    contentDOM,
    update(updatedNode) {
      if (updatedNode.type.name !== "checklist_item") return false

      state.node = updatedNode
      syncChecked(isChecked(updatedNode))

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
      listeners.abort()
    },
  }
}

function isChecked(node: Node): boolean {
  return Predicate.isBoolean(node.attrs.checked) ? node.attrs.checked : false
}
