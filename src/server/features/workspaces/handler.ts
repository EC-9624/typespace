import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../../shared/api/typespace-api.ts"
import { ServerRepoService } from "../../services.ts"

export const WorkspacesGroupLive = HttpApiBuilder.group(TypespaceApi, "workspaces", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService

    return handlers.handle("getTree", (req) => repo.getWorkspaceTree(req.params.wsId))
  }),
)
