import "./styles/app.css"
import { Effect, Layer, Option, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { defaultWorkspaceId } from "@typespace/shared/domain/document"
import { editorEngineBrowserLayer } from "./editor/engine-browser.ts"
import { clientId, typespaceApiClientLayer } from "./services/api-client.ts"
import { LocalStorageWorkspaceLayer } from "./services/local-storage-workspace.ts"
import { httpMediaClientLayer, localMediaClientLayer } from "./services/media-client.ts"
import {
  httpWorkspaceEventsLayer,
  noopWorkspaceEventsLayer,
} from "./services/workspace-events.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./services/workspace-sync.ts"
import { DispatchEditorAction } from "./ui/mount/editor-mount.ts"
import { LoadWorkspace, RefreshWorkspace, SaveWorkspace } from "./ui/shell/app-model.ts"
import { AppShell } from "./ui/shell/app-shell.ts"

// Dependency injection wiring: swap localStorage vs HTTP layers here without changing UI code.
const isHttpMode = import.meta.env.VITE_API_MODE === "http"
const decodedToken = Schema.decodeUnknownOption(Schema.NonEmptyString)(import.meta.env.VITE_API_TOKEN)
const apiToken = Option.isSome(decodedToken) ? decodedToken.value.trim() : undefined

const apiClientLayer = typespaceApiClientLayer(window.location.origin, {
  clientId,
  apiToken,
})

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

const workspaceLayers = Layer.mergeAll(
  LoadWorkspace.layer,
  RefreshWorkspace.layer,
  SaveWorkspace.layer,
).pipe(Layer.provide(syncLayer))

const workspaceEventsLayer = isHttpMode
  ? httpWorkspaceEventsLayer({
      baseUrl: window.location.origin,
      workspaceId: defaultWorkspaceId,
      clientId,
      apiToken,
    })
  : noopWorkspaceEventsLayer

const appLayer = Layer.mergeAll(editorLayers, workspaceLayers, workspaceEventsLayer)
const container = document.getElementById("app")

if (container) {
  // Single browser entrypoint: boots the effect/ui runtime and keeps scoped mounts/commands alive.
  Effect.runFork(
    Layer.launch(BrowserHost.mount(AppShell, {}, container).pipe(Layer.provide(appLayer))),
  )
}
