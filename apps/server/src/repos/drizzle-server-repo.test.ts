import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FolderId, PageId } from "@typespace/shared/domain/document"
import { FolderNotFoundError, PageNotFoundError } from "@typespace/shared/domain/workspace"
import { ServerRepoService } from "../services.ts"
import { sqliteDbLayer } from "../db/client.ts"
import { DrizzleServerRepoLayer } from "./drizzle-server-repo.ts"
import { defineServerRepoContract } from "./server-repo.contract.ts"

function makeSqliteRepoLayer() {
  return DrizzleServerRepoLayer.pipe(Layer.provide(sqliteDbLayer(":memory:")))
}

defineServerRepoContract("DrizzleServerRepoLayer (SQLite)", makeSqliteRepoLayer)

describe("DrizzleServerRepoLayer (SQLite specifics)", () => {
  it.effect("returns typed not-found errors for missing pages and folders", () =>
    Effect.gen(function* () {
      const repo = yield* ServerRepoService
      const missingPageId = PageId.make("00000000-0000-4000-8000-999999999999")
      const missingFolderId = FolderId.make("00000000-0000-4000-8000-888888888888")

      const pageErr = yield* Effect.flip(repo.getPage(missingPageId))

      const folderErr = yield* Effect.flip(
        repo.updateFolder(missingFolderId, { name: "Missing" }),
      )

      expect(pageErr).toBeInstanceOf(PageNotFoundError)
      expect(folderErr).toBeInstanceOf(FolderNotFoundError)
    }).pipe(Effect.provide(makeSqliteRepoLayer())),
  )
})
