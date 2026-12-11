import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../../shared/api/typespace-api.ts"
import { ServerRepoService } from "../../services.ts"

export const PagesGroupLive = HttpApiBuilder.group(TypespaceApi, "pages", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService

    return handlers
      .handle("get", (req) => repo.getPage(req.params.id))
      .handle("create", (req) => repo.createPage(req.payload))
      .handle("save", (req) => repo.savePage(req.params.id, req.payload))
      .handle("remove", (req) => repo.softDeletePage(req.params.id))
      .handle("restore", (req) => repo.restorePage(req.params.id))
  }),
)
