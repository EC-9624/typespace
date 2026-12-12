import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TypespaceDoc } from "@typespace/shared/domain/document"
import { localMediaClientLayer } from "../services/media-client.ts"
import { EditorAction, EditorEngineService } from "./contract.ts"
import { editorEngineBrowserLayer } from "./engine-browser.ts"

function firstTextLeaf(doc: TypespaceDoc) {
  const leaf = doc.content[0]?.content?.[0]

  if (!leaf || leaf.type !== "text") {
    throw new Error("Expected first inline leaf to be text")
  }

  return leaf
}

describe("editorEngineBrowserLayer", () => {
  it.effect("handles headless dispatch actions before attach", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "Browser engine ready" }))
      const doc = yield* engine.currentDoc

      expect(firstTextLeaf(doc).text).toBe("Browser engine ready")
    }).pipe(
      Effect.provide(editorEngineBrowserLayer.pipe(Layer.provide(localMediaClientLayer))),
    ),
  )
})
