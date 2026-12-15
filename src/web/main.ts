import "./styles/app.css"
import { Effect, Layer, Option, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { defaultWorkspaceId } from "../shared/domain/document.ts"
import { editorEngineBrowserLayer } from "./editor/engine-browser.ts"
import {
  TypespaceApiClientLayer,
  clientId,
  typespaceHttpClientLayer,
} from "./services/api-client.ts"
import { LocalStorageWorkspaceLayer } from "./services/local-storage-workspace.ts"
import { httpMediaClientLayer, localMediaClientLayer } from "./services/media-client.ts"
import {
  httpWorkspaceEventsLayer,
  noopWorkspaceEventsLayer,
} from "./services/workspace-events.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./services/workspace-sync.ts"
import { DispatchEditorAction } from "./ui/mount/editor-mount.ts"
import { LoadWorkspace, SaveWorkspace } from "./ui/shell/app-model.ts"
import { AppShell } from "./ui/shell/app-shell.ts"

// Dependency injection wiring: swap localStorage vs HTTP layers here without changing UI code.
const isHttpMode = import.meta.env.VITE_API_MODE === "http"

function buildBackendLayers() {
  if (!isHttpMode) {
    return Layer.mergeAll(
      localMediaClientLayer,
      localWorkspaceSyncLayer.pipe(Layer.provide(LocalStorageWorkspaceLayer)),
      noopWorkspaceEventsLayer,
    )
  }

  const decodedToken = Schema.decodeUnknownOption(Schema.NonEmptyString)(
    import.meta.env.VITE_API_TOKEN,
  )

  const apiToken = Option.isSome(decodedToken) ? decodedToken.value.trim() : undefined

  const httpClientLayer = typespaceHttpClientLayer(window.location.origin, {
    clientId,
    apiToken,
  })

  // `provideMerge` keeps HttpClient exposed alongside TypespaceApiClient for media upload & SSE.
  const apiClientLayer = TypespaceApiClientLayer.pipe(Layer.provideMerge(httpClientLayer))

  return Layer.mergeAll(
    httpMediaClientLayer(defaultWorkspaceId),
    httpWorkspaceSyncLayer(defaultWorkspaceId).pipe(Layer.provide(LocalStorageWorkspaceLayer)),
    httpWorkspaceEventsLayer(defaultWorkspaceId, { clientId }),
  ).pipe(Layer.provide(apiClientLayer))
}

// `provideMerge` keeps EditorEngineService & WorkspaceEventsClient exposed for AppShell mounts/subscriptions.
const editorLayers = DispatchEditorAction.layer.pipe(Layer.provideMerge(editorEngineBrowserLayer))

const appLayer = Layer.mergeAll(editorLayers, LoadWorkspace.layer, SaveWorkspace.layer).pipe(
  Layer.provideMerge(buildBackendLayers()),
)

const container = document.getElementById("app")

if (container) {
  // Single browser entrypoint: boots the effect/ui runtime and keeps scoped mounts/commands alive.
  Effect.runFork(
    Layer.launch(BrowserHost.mount(AppShell, {}, container).pipe(Layer.provide(appLayer))),
  )
}
