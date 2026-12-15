import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { localMediaClientLayer } from "../services/media-client.ts"
import { EditorAction, EditorEngineService } from "./contract.ts"
import { editorEngineBrowserLayer } from "./engine-browser.ts"

describe("editorEngineBrowserLayer", () => {
  it.effect("handles headless dispatch actions before attach", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      const doc = yield* engine.currentDoc

      expect(doc.content[0]?.type).toBe("callout")
    }).pipe(
      Effect.provide(editorEngineBrowserLayer.pipe(Layer.provide(localMediaClientLayer))),
    ),
  )
})
