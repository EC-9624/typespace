import { Effect, Layer } from "effect"
import { DbService } from "../db/client.ts"
import { ServerRepoService } from "../services.ts"
import { createDrizzleFoldersRepo } from "./drizzle-folders.ts"
import { createDrizzlePagesRepo } from "./drizzle-pages.ts"

export const DrizzleServerRepoLayer: Layer.Layer<ServerRepoService, never, DbService> =
  Layer.effect(
    ServerRepoService,
    Effect.gen(function* () {
      const db = yield* DbService
      const foldersRepo = createDrizzleFoldersRepo(db)
      const pagesRepo = createDrizzlePagesRepo(db)

      return ServerRepoService.of({
        ...foldersRepo,
        ...pagesRepo,
      })
    }),
  )
