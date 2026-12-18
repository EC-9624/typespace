import "./styles/app.css"
import { Effect, Layer, Option, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { defaultWorkspaceId } from "../shared/domain/document.ts"
import { editorEngineBrowserLayer } from "./editor/engine-browser.ts"
import { LocalStorageWorkspaceLayer } from "./services/local-storage-workspace.ts"
import { localMediaClientLayer } from "./services/media-client.ts"
import { noopWorkspaceEventsLayer } from "./services/workspace-events.ts"
import { localWorkspaceSyncLayer } from "./services/workspace-sync.ts"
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

  return Layer.unwrap(
    Effect.promise(async () => {
      const apiClientPromise = import("./services/api-client.ts")
      const mediaClientPromise = import("./services/media-client.ts")
      const workspaceEventsPromise = import("./services/workspace-events.ts")
      const workspaceSyncPromise = import("./services/workspace-sync.ts")

      const apiClient = await apiClientPromise
      const mediaClient = await mediaClientPromise
      const workspaceEvents = await workspaceEventsPromise
      const workspaceSync = await workspaceSyncPromise

      // VITE_API_TOKEN is for local development only — never embed shared bearer secrets
      // in unauthenticated production static bundles.
      const decodedToken = Schema.decodeUnknownOption(Schema.NonEmptyString)(
        import.meta.env.VITE_API_TOKEN,
      )

      const apiToken = Option.isSome(decodedToken) ? decodedToken.value.trim() : undefined

      const httpClientLayer = apiClient.typespaceHttpClientLayer(window.location.origin, {
        clientId: apiClient.clientId,
        apiToken,
      })

      // `provideMerge` keeps HttpClient exposed alongside TypespaceApiClient for media upload & SSE.
      const apiClientLayer = apiClient.TypespaceApiClientLayer.pipe(
        Layer.provideMerge(httpClientLayer),
      )

      return Layer.mergeAll(
        mediaClient.httpMediaClientLayer(defaultWorkspaceId),
        workspaceSync
          .httpWorkspaceSyncLayer(defaultWorkspaceId)
          .pipe(Layer.provide(LocalStorageWorkspaceLayer)),
        workspaceEvents.httpWorkspaceEventsLayer(defaultWorkspaceId, {
          clientId: apiClient.clientId,
        }),
      ).pipe(Layer.provide(apiClientLayer))
    }),
  )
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
