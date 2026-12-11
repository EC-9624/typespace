import "./styles/app.css"
import { Effect, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { defaultWorkspaceId } from "../shared/domain/document.ts"
import { editorEngineBrowserLayer } from "./editor/engine-browser.ts"
import { typespaceApiClientLayer } from "./services/api-client.ts"
import { LocalStorageWorkspaceLayer } from "./services/local-storage-workspace.ts"
import { httpMediaClientLayer, localMediaClientLayer } from "./services/media-client.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./services/workspace-sync.ts"
import { DispatchEditorAction } from "./ui/mount/editor-mount.ts"
import { LoadWorkspace, SaveWorkspace } from "./ui/shell/app-model.ts"
import { AppShell } from "./ui/shell/app-shell.ts"

// Dependency injection wiring: swap localStorage vs HTTP layers here without changing UI code.
const isHttpMode = import.meta.env.VITE_API_MODE === "http"
const apiClientLayer = typespaceApiClientLayer(window.location.origin)

const mediaClientLayer = isHttpMode
  ? httpMediaClientLayer(window.location.origin, defaultWorkspaceId).pipe(
      Layer.provide(apiClientLayer),
    )
  : localMediaClientLayer

// `provideMerge` keeps EditorEngineService exposed (for MountProseMirror) alongside DispatchEditorAction.
const editorEngineLayer = editorEngineBrowserLayer.pipe(Layer.provide(mediaClientLayer))
const editorLayers = DispatchEditorAction.layer.pipe(Layer.provideMerge(editorEngineLayer))

const syncLayer = isHttpMode
  ? httpWorkspaceSyncLayer(defaultWorkspaceId).pipe(
      Layer.provide(Layer.mergeAll(apiClientLayer, LocalStorageWorkspaceLayer)),
    )
  : localWorkspaceSyncLayer.pipe(Layer.provide(LocalStorageWorkspaceLayer))

const workspaceLayers = Layer.mergeAll(LoadWorkspace.layer, SaveWorkspace.layer).pipe(
  Layer.provide(syncLayer),
)

const appLayer = Layer.mergeAll(editorLayers, workspaceLayers)
const container = document.getElementById("app")

if (container) {
  // Single browser entrypoint: boots the effect/ui runtime and keeps scoped mounts/commands alive.
  Effect.runFork(
    Layer.launch(BrowserHost.mount(AppShell, {}, container).pipe(Layer.provide(appLayer))),
  )
}
