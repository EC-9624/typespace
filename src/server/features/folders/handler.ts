import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../../shared/api/typespace-api.ts"
import { ServerRepoService } from "../../services.ts"

export const FoldersGroupLive = HttpApiBuilder.group(TypespaceApi, "folders", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService

    return handlers
      .handle("create", (req) => repo.createFolder(req.payload))
      .handle("update", (req) => repo.updateFolder(req.params.id, req.payload))
      .handle("remove", (req) => repo.deleteFolder(req.params.id))
  }),
)
