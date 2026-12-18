import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { WorkspaceId, defaultWorkspaceId } from "../../../shared/domain/document.ts"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import {
  InvalidMediaError,
  MediaNotFoundError,
  WorkspaceStorageError,
} from "../../../shared/domain/workspace.ts"
import { DbService, sqliteDbLayer } from "../../db/client.ts"
import { media_assets } from "../../db/schema.ts"
import { MediaService } from "../../services.ts"
import { sqliteMediaServiceLayer } from "./media-service.ts"

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const VALID_GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])

const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
])

function makeFtypBox(majorBrand: string, compatibleBrands: ReadonlyArray<string>): Uint8Array {
  const boxSize = 16 + compatibleBrands.length * 4
  const bytes = new Uint8Array(boxSize)
  const view = new DataView(bytes.buffer)

  view.setUint32(0, boxSize, false)
  bytes.set([0x66, 0x74, 0x79, 0x70], 4)
  bytes.set(Array.from(majorBrand, (ch) => ch.charCodeAt(0)), 8)

  compatibleBrands.forEach((brand, index) => {
    bytes.set(Array.from(brand, (ch) => ch.charCodeAt(0)), 16 + index * 4)
  })

  return bytes
}

const VALID_AVIF_DIRECT = makeFtypBox("avif", [])
const VALID_AVIF_MIF1 = makeFtypBox("mif1", ["miaf", "avif"])
const HEIC_MIF1 = makeFtypBox("mif1", ["miaf", "heic"])

type MediaApi = ReturnType<typeof MediaService.of>

type Db = ReturnType<typeof DbService.of>

function withMemoryMedia<A, E, R>(use: (media: MediaApi) => Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const media = yield* MediaService

    return yield* use(media)
  }).pipe(Effect.provide(sqliteMediaServiceLayer().pipe(Layer.provide(sqliteDbLayer(":memory:")))))
}

function withMemoryMediaAndDb<A, E, R>(use: (media: MediaApi, db: Db) => Effect.Effect<A, E, R>) {
  const dbLayer = sqliteDbLayer(":memory:")

  return Effect.gen(function* () {
    const media = yield* MediaService
    const db = yield* DbService

    return yield* use(media, db)
  }).pipe(Effect.provide(sqliteMediaServiceLayer().pipe(Layer.provideMerge(dbLayer))))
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

  it.effect("accepts JPEG, GIF, direct AVIF, and mif1+avif compatible uploads", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const cases = [
          { mimeType: "image/jpeg", bytes: VALID_JPEG },
          { mimeType: "image/gif", bytes: VALID_GIF },
          { mimeType: "image/avif", bytes: VALID_AVIF_DIRECT },
          { mimeType: "image/avif", bytes: VALID_AVIF_MIF1 },
        ] as const

        const confirmedMimes = yield* Effect.forEach(cases, (entry) =>
          Effect.gen(function* () {
            const presigned = yield* media.presign({
              workspaceId: defaultWorkspaceId,
              mimeType: entry.mimeType,
              byteSize: entry.bytes.byteLength,
            })

            yield* media.upload(presigned.assetId, entry.bytes, entry.mimeType)
            const confirmed = yield* media.confirm(presigned.assetId)

            return confirmed.mimeType
          }),
        )

        expect(confirmedMimes).toEqual(["image/jpeg", "image/gif", "image/avif", "image/avif"])
      }),
    ),
  )

  it.effect("rejects HEIC (mif1 + heic) masquerading as AVIF", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/avif",
          byteSize: HEIC_MIF1.byteLength,
        })

        const err = yield* Effect.flip(media.upload(presigned.assetId, HEIC_MIF1, "image/avif"))

        expect(err).toBeInstanceOf(InvalidMediaError)
      }),
    ),
  )

  it.effect("rejects overwriting an already ready asset and rejects orphaned confirm", () =>
    withMemoryMediaAndDb((media, db) =>
      Effect.gen(function* () {
        const readyAsset = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* media.upload(readyAsset.assetId, VALID_PNG, "image/png")
        const firstConfirm = yield* media.confirm(readyAsset.assetId)
        const idempotentConfirm = yield* media.confirm(readyAsset.assetId)

        const overwriteErr = yield* Effect.flip(
          media.upload(readyAsset.assetId, VALID_PNG, "image/png"),
        )

        const orphanedAsset = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* media.upload(orphanedAsset.assetId, VALID_PNG, "image/png")
        db.update(media_assets)
          .set({ status: "orphaned" })
          .where(eq(media_assets.id, orphanedAsset.assetId))
          .run()

        const orphanedConfirmErr = yield* Effect.flip(media.confirm(orphanedAsset.assetId))

        expect(idempotentConfirm.id).toBe(firstConfirm.id)
        expect(overwriteErr).toBeInstanceOf(InvalidMediaError)
        expect(orphanedConfirmErr).toBeInstanceOf(InvalidMediaError)
      }),
    ),
  )

  it.effect("rejects mismatched Content-Type and unknown assetId on upload", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        const mismatchErr = yield* Effect.flip(
          media.upload(presigned.assetId, VALID_PNG, "image/jpeg"),
        )

        const missingErr = yield* Effect.flip(
          media.upload("unknown-asset-id", VALID_PNG, "image/png"),
        )

        expect(mismatchErr).toBeInstanceOf(InvalidMediaError)
        expect(missingErr).toBeInstanceOf(MediaNotFoundError)
      }),
    ),
  )

  it.effect("records actual uploaded byte_size and fails loudly on corrupted stored MIME type", () =>
    withMemoryMediaAndDb((media, db) =>
      Effect.gen(function* () {
        const presigned = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: 9999,
        })

        yield* media.upload(presigned.assetId, VALID_PNG, "image/png")
        const confirmed = yield* media.confirm(presigned.assetId)

        db.update(media_assets)
          .set({ mime_type: "application/evil" })
          .where(eq(media_assets.id, presigned.assetId))
          .run()

        const readErr = yield* Effect.flip(media.readObject(presigned.storageKey))

        expect(confirmed.byteSize).toBe(VALID_PNG.byteLength)
        expect(readErr).toBeInstanceOf(WorkspaceStorageError)
      }),
    ),
  )

  it.effect("uses Effect Clock for deterministic non-zero olderThanMs orphan cleanup", () =>
    withMemoryMedia((media) =>
      Effect.gen(function* () {
        const oldPending = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* TestClock.adjust("40 minutes")

        const recentPending = yield* media.presign({
          workspaceId: defaultWorkspaceId,
          mimeType: "image/png",
          byteSize: VALID_PNG.byteLength,
        })

        yield* TestClock.adjust("30 minutes")

        const cleaned = yield* media.cleanupOrphans(60 * 60 * 1000)
        const oldErr = yield* Effect.flip(media.assertPendingUpload(oldPending.assetId))
        yield* media.assertPendingUpload(recentPending.assetId)

        expect(cleaned).toBe(1)
        expect(oldErr).toBeInstanceOf(MediaNotFoundError)
      }),
    ),
  )
})
