import { Layer } from "effect"
import { EditorEngineService } from "./contract.ts"
import { createEditorEngine } from "./engine-core.ts"

export const editorEngineHeadlessLayer = Layer.effect(
  EditorEngineService,
  createEditorEngine({ spanPrefix: "EditorEngine.Headless" }),
)
