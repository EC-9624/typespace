import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { WorkspaceId, defaultWorkspaceId } from "../../../shared/domain/document.ts"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import {
  InvalidMediaError,
  MediaNotFoundError,
} from "../../../shared/domain/workspace.ts"
import { MediaService } from "../../services.ts"
import { sqliteDbLayer } from "../../db/client.ts"
import { sqliteMediaServiceLayer } from "./media-service.ts"

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
])

type MediaApi = ReturnType<typeof MediaService.of>

function withMemoryMedia<A, E, R>(use: (media: MediaApi) => Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const media = yield* MediaService

    return yield* use(media)
  }).pipe(Effect.provide(sqliteMediaServiceLayer().pipe(Layer.provide(sqliteDbLayer(":memory:")))))
}

function withDiskMedia<A, E, R>(
  prefix: string,
  use: (media: MediaApi, mediaDir: string) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), prefix))),
    (mediaDir) =>
      Effect.gen(function* () {
        const media = yield* MediaService

        return yield* use(media, mediaDir)
      }).pipe(
        Effect.provide(
          sqliteMediaServiceLayer(mediaDir).pipe(Layer.provide(sqliteDbLayer(":memory:"))),
        ),
      ),
    (mediaDir) => Effect.sync(() => rmSync(mediaDir, { recursive: true, force: true })),
  )
}

describe("sqliteMediaServiceLayer", () => {
  it.effect("presigns, uploads valid magic bytes, confirms, and serves the object", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/webp",
          byteSize: VALID_WEBP.byteLength,
        })

        yield* media.upload(presigned.assetId, VALID_WEBP, "image/webp")

        const confirmed = yield* media.confirm(presigned.assetId)
        const loaded = yield* media.readObject(presigned.storageKey)

        expect(presigned.storageKey.endsWith(".webp")).toBe(true)
        expect({
          id: confirmed.id,
          status: confirmed.status,
          publicUrl: confirmed.publicUrl,
        }).toEqual({
          id: presigned.assetId,
          status: "ready",
          publicUrl: presigned.publicUrl,
        })
        expect(Array.from(loaded.bytes)).toEqual(Array.from(VALID_WEBP))
      }),
    ),
  )

  it.effect("rejects confirm before upload and blocks reading pending objects", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        const unuploadedConfirm = yield* Effect.flip(media.confirm(presigned.assetId))
        yield* media.upload(presigned.assetId, VALID_PNG, "image/png")
        const pendingRead = yield* Effect.flip(media.readObject(presigned.storageKey))

        expect(unuploadedConfirm).toBeInstanceOf(InvalidMediaError)
        expect(pendingRead).toBeInstanceOf(MediaNotFoundError)
      }),
    ),
  )

  it.effect("rejects spoofed magic bytes even when Content-Type matches", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const spoofed = new Uint8Array([0x3c, 0x73, 0x63, 0x72, 0x69, 0x70, 0x74, 0x3e])

        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: spoofed.byteLength,
        })

        const err = yield* Effect.flip(media.upload(presigned.assetId, spoofed, "image/png"))

        expect(err).toBeInstanceOf(InvalidMediaError)
      }),
    ),
  )

  it.effect("rejects unsupported MIME types and files exceeding 10MB", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const badMime = yield* Effect.flip(
          media.presign({
            workspaceId: defaultWorkspaceId,
            mimeType: "image/svg+xml",
            byteSize: 1024,
          }),
        )

        const tooLarge = yield* Effect.flip(
          media.presign({
            workspaceId: defaultWorkspaceId,
            mimeType: "image/png",
            byteSize: MAX_MEDIA_BYTE_SIZE + 1,
          }),
        )

        expect(badMime).toBeInstanceOf(InvalidMediaError)
        expect(tooLarge).toBeInstanceOf(InvalidMediaError)
      }),
    ),
  )

  it.effect("cleans up expired pending assets without touching confirmed assets", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const pending = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        const ready = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* media.upload(ready.assetId, VALID_PNG, "image/png")
        yield* media.confirm(ready.assetId)

        const removed = yield* media.cleanupOrphans(0)
        const missingPending = yield* Effect.flip(media.confirm(pending.assetId))
        const stillReady = yield* media.readObject(ready.storageKey)

        expect(removed).toBe(1)
        expect(missingPending).toBeInstanceOf(MediaNotFoundError)
        expect(stillReady.mimeType).toBe("image/png")
      }),
    ),
  )

  it.effect("fails with MediaNotFoundError when confirming an unknown assetId", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const err = yield* Effect.flip(media.confirm("missing-asset"))

        expect(err).toBeInstanceOf(MediaNotFoundError)
      }),
    ),
  )

  it.effect("rejects path traversal on readObject and upfront during presign", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const readErr = yield* Effect.flip(media.readObject("../secret.png"))

        const presignErr = yield* Effect.flip(
          media.presign({
            workspaceId: WorkspaceId.make("../escape"),
            mimeType: "image/png",
            byteSize: 128,
          }),
        )

        expect(readErr).toBeInstanceOf(MediaNotFoundError)
        expect(presignErr).toBeInstanceOf(InvalidMediaError)
      }),
    ),
  )

  it.effect("writes and reads confirmed media blobs on disk when mediaDir is configured", () =>
    withDiskMedia("typespace-media-", (media, mediaDir) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* media.upload(presigned.assetId, VALID_PNG, "image/png")

        const confirmed = yield* media.confirm(presigned.assetId)
        const loaded = yield* media.readObject(presigned.storageKey)

        const fileExists = yield* Effect.promise(() =>
          Bun.file(path.join(mediaDir, presigned.storageKey)).exists(),
        )

        expect({
          status: confirmed.status,
          fileExists,
          mimeType: loaded.mimeType,
          bytes: Array.from(loaded.bytes),
        }).toEqual({
          status: "ready",
          fileExists: true,
          mimeType: "image/png",
          bytes: Array.from(VALID_PNG),
        })
      }),
    ),
  )

  it.effect("deletes expired pending media files on disk during cleanupOrphans", () =>
    withDiskMedia("typespace-media-cleanup-", (media, mediaDir) =>
      Effect.gen(function* () {
        const stalePending = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* media.upload(stalePending.assetId, VALID_PNG, "image/png")
        const cleaned = yield* media.cleanupOrphans(0)

        const fileStillOnDisk = yield* Effect.promise(() =>
          Bun.file(path.join(mediaDir, stalePending.storageKey)).exists(),
        )

        expect({ cleaned, fileStillOnDisk }).toEqual({ cleaned: 1, fileStillOnDisk: false })
      }),
    ),
  )
})
