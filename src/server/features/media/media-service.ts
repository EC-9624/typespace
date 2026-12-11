import { rmSync } from "node:fs"
import path from "node:path"

import { and, eq, inArray, lte } from "drizzle-orm"

import { Effect, Layer, Option, Ref, Schema } from "effect"

import { WorkspaceId } from "../../../shared/domain/document.ts"

import {
  AllowedMediaMime,
  MAX_MEDIA_BYTE_SIZE,
  MediaAssetRecord,
  type PresignMediaInput,
  PresignMediaResult,
} from "../../../shared/api/contracts.ts"

import {
  InvalidMediaError,
  MediaNotFoundError,
  WorkspaceStorageError,
} from "../../../shared/domain/workspace.ts"

import { MediaService } from "../../services.ts"

import { DbService } from "../../db/client.ts"

import { media_assets } from "../../db/schema.ts"

const decodeAllowedMime = Schema.decodeUnknownOption(AllowedMediaMime)

const DEFAULT_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000

const MIME_EXTENSIONS: Record<AllowedMediaMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
}

export const InMemoryMediaServiceLayer: Layer.Layer<MediaService> = Layer.effect(
  MediaService,
  Effect.gen(function* () {
    const assetsRef = yield* Ref.make<Map<string, MediaAssetRecord>>(new Map())
    const blobsRef = yield* Ref.make<Map<string, Uint8Array>>(new Map())

    const presign = Effect.fn("MediaService.presign")(function* (input: PresignMediaInput) {
      const mimeOption = decodeAllowedMime(input.mimeType)

      if (Option.isNone(mimeOption)) {
        return yield* new InvalidMediaError({ reason: `Unsupported image MIME type: ${input.mimeType}` })
      }

      if (!Number.isFinite(input.byteSize) || input.byteSize <= 0 || input.byteSize > MAX_MEDIA_BYTE_SIZE) {
        return yield* new InvalidMediaError({
          reason: `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
        })
      }

      const assetId = crypto.randomUUID()
      const ext = MIME_EXTENSIONS[mimeOption.value]
      const storageKey = `${input.workspaceId}/${assetId}.${ext}`
      const publicUrl = `/media/${storageKey}`
      const uploadUrl = `/api/media/upload/${assetId}`

      const record = MediaAssetRecord.make({
        id: assetId,
        workspaceId: input.workspaceId,
        pageId: input.pageId ?? null,
        storageKey,
        publicUrl,
        mimeType: mimeOption.value,
        byteSize: input.byteSize,
        width: input.width ?? null,
        height: input.height ?? null,
        status: "pending",
        createdAt: new Date().toISOString(),
      })

      yield* Ref.update(assetsRef, (prev) => {
        const next = new Map(prev)
        next.set(assetId, record)

        return next
      })

      return PresignMediaResult.make({
        assetId,
        storageKey,
        uploadUrl,
        publicUrl,
      })
    })

    const upload = Effect.fn("MediaService.upload")(function* (
      assetId: string,
      bytes: Uint8Array,
      contentType: string | null,
    ) {
      const assets = yield* Ref.get(assetsRef)
      const existing = assets.get(assetId)

      if (!existing) {
        return yield* new MediaNotFoundError({ assetId })
      }

      const invalid = validateUploadPayload(bytes, existing.mimeType, contentType)

      if (invalid !== null) {
        return yield* invalid
      }

      yield* Ref.update(blobsRef, (prev) => {
        const next = new Map(prev)
        next.set(existing.storageKey, bytes)

        return next
      })
    })

    const confirm = Effect.fn("MediaService.confirm")(function* (assetId: string) {
      const assets = yield* Ref.get(assetsRef)
      const blobs = yield* Ref.get(blobsRef)
      const existing = assets.get(assetId)

      if (!existing) {
        return yield* new MediaNotFoundError({ assetId })
      }

      if (!blobs.has(existing.storageKey)) {
        return yield* new InvalidMediaError({ reason: "Media payload has not been uploaded" })
      }

      const ready = MediaAssetRecord.make({
        ...existing,
        status: "ready",
      })

      yield* Ref.update(assetsRef, (prev) => {
        const next = new Map(prev)
        next.set(assetId, ready)

        return next
      })

      return ready
    })

    const readObject = Effect.fn("MediaService.readObject")(function* (storageKey: string) {
      if (!validateSafeStorageKey(storageKey)) {
        return yield* new MediaNotFoundError({ assetId: storageKey })
      }

      const assets = yield* Ref.get(assetsRef)
      const blobs = yield* Ref.get(blobsRef)
      const record = Array.from(assets.values()).find((entry) => entry.storageKey === storageKey)
      const bytes = blobs.get(storageKey)

      if (!record || record.status !== "ready" || !bytes) {
        return yield* new MediaNotFoundError({ assetId: storageKey })
      }

      return { bytes, mimeType: record.mimeType }
    })

    const cleanupOrphans = Effect.fn("MediaService.cleanupOrphans")(function* (
      olderThanMs = DEFAULT_ORPHAN_MAX_AGE_MS,
    ) {
      const cutoffMs = Date.now() - olderThanMs
      const assets = yield* Ref.get(assetsRef)

      const expired = Array.from(assets.values()).filter(
        (entry) =>
          (entry.status === "pending" || entry.status === "orphaned") &&
          Date.parse(entry.createdAt) <= cutoffMs,
      )

      if (expired.length === 0) return 0

      yield* Ref.update(assetsRef, (prev) => {
        const next = new Map(prev)

        expired.forEach((entry) => {
          next.delete(entry.id)
        })

        return next
      })

      yield* Ref.update(blobsRef, (prev) => {
        const next = new Map(prev)

        expired.forEach((entry) => {
          next.delete(entry.storageKey)
        })

        return next
      })

      return expired.length
    })

    return MediaService.of({ presign, upload, confirm, readObject, cleanupOrphans })
  }),
)

export function sqliteMediaServiceLayer(
  mediaDir = "data/media",
): Layer.Layer<MediaService, never, DbService> {
  return Layer.effect(
    MediaService,
    Effect.gen(function* () {
      const db = yield* DbService

      const presign = Effect.fn("SqliteMediaService.presign")(function* (input: PresignMediaInput) {
        const mimeOption = decodeAllowedMime(input.mimeType)

        if (Option.isNone(mimeOption)) {
          return yield* new InvalidMediaError({ reason: `Unsupported image MIME type: ${input.mimeType}` })
        }

        if (
          !Number.isFinite(input.byteSize) ||
          input.byteSize <= 0 ||
          input.byteSize > MAX_MEDIA_BYTE_SIZE
        ) {
          return yield* new InvalidMediaError({
            reason: `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
          })
        }

        const assetId = crypto.randomUUID()
        const ext = MIME_EXTENSIONS[mimeOption.value]
        const storageKey = `${input.workspaceId}/${assetId}.${ext}`
        const publicUrl = `/media/${storageKey}`
        const uploadUrl = `/api/media/upload/${assetId}`

        yield* Effect.try({
          try: () =>
            db
              .insert(media_assets)
              .values({
                id: assetId,
                workspace_id: input.workspaceId,
                page_id: input.pageId ?? null,
                storage_key: storageKey,
                public_url: publicUrl,
                mime_type: mimeOption.value,
                byte_size: input.byteSize,
                width: input.width ?? null,
                height: input.height ?? null,
                status: "pending",
                created_at: new Date(),
              })
              .run(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.presign", cause }),
        })

        return PresignMediaResult.make({
          assetId,
          storageKey,
          uploadUrl,
          publicUrl,
        })
      })

      const upload = Effect.fn("SqliteMediaService.upload")(function* (
        assetId: string,
        bytes: Uint8Array,
        contentType: string | null,
      ) {
        const row = yield* Effect.try({
          try: () => db.select().from(media_assets).where(eq(media_assets.id, assetId)).limit(1).get(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.upload.lookup", cause }),
        })

        if (!row || !validateSafeStorageKey(row.storage_key)) {
          return yield* new MediaNotFoundError({ assetId })
        }

        const expectedMime = Option.getOrElse(
          decodeAllowedMime(row.mime_type),
          () => "image/png" as const,
        )

        const invalid = validateUploadPayload(bytes, expectedMime, contentType)

        if (invalid !== null) {
          return yield* invalid
        }

        const targetPath = path.join(mediaDir, row.storage_key)

        yield* Effect.tryPromise({
          try: () => Bun.write(targetPath, bytes),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.upload.write", cause }),
        })
      })

      const confirm = Effect.fn("SqliteMediaService.confirm")(function* (assetId: string) {
        const existing = yield* Effect.try({
          try: () =>
            db.select().from(media_assets).where(eq(media_assets.id, assetId)).limit(1).get(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.confirm.lookup", cause }),
        })

        if (!existing || !validateSafeStorageKey(existing.storage_key)) {
          return yield* new MediaNotFoundError({ assetId })
        }

        const exists = yield* Effect.tryPromise({
          try: () => Bun.file(path.join(mediaDir, existing.storage_key)).exists(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.confirm.exists", cause }),
        })

        if (!exists) {
          return yield* new InvalidMediaError({ reason: "Media payload has not been uploaded" })
        }

        const updated = yield* Effect.try({
          try: () =>
            db
              .update(media_assets)
              .set({ status: "ready" })
              .where(eq(media_assets.id, assetId))
              .returning()
              .get(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.confirm", cause }),
        })

        if (!updated) {
          return yield* new MediaNotFoundError({ assetId })
        }

        return toMediaRecord(updated)
      })

      const readObject = Effect.fn("SqliteMediaService.readObject")(function* (storageKey: string) {
        if (!validateSafeStorageKey(storageKey)) {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        const row = yield* Effect.try({
          try: () =>
            db
              .select()
              .from(media_assets)
              .where(eq(media_assets.storage_key, storageKey))
              .limit(1)
              .get(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.read.lookup", cause }),
        })

        if (!row || row.status !== "ready") {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        const file = Bun.file(path.join(mediaDir, storageKey))

        const exists = yield* Effect.tryPromise({
          try: () => file.exists(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.read.exists", cause }),
        })

        if (!exists) {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        const bytes = yield* Effect.tryPromise({
          try: () => file.bytes(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.read.bytes", cause }),
        })

        const mimeType = Option.getOrElse(
          decodeAllowedMime(row.mime_type),
          () => "image/png" as const,
        )

        return { bytes, mimeType }
      })

      const cleanupOrphans = Effect.fn("SqliteMediaService.cleanupOrphans")(function* (
        olderThanMs = DEFAULT_ORPHAN_MAX_AGE_MS,
      ) {
        const cutoff = new Date(Date.now() - olderThanMs)

        const expired = yield* Effect.try({
          try: () =>
            db
              .delete(media_assets)
              .where(
                and(
                  inArray(media_assets.status, ["pending", "orphaned"]),
                  lte(media_assets.created_at, cutoff),
                ),
              )
              .returning({ storage_key: media_assets.storage_key })
              .all(),
          catch: (cause) => new WorkspaceStorageError({ operation: "media.cleanupOrphans", cause }),
        })

        yield* Effect.sync(() => {
          expired.forEach((row) => {
            if (!validateSafeStorageKey(row.storage_key)) return

            rmSync(path.join(mediaDir, row.storage_key), { force: true })
          })
        })

        return expired.length
      })

      return MediaService.of({ presign, upload, confirm, readObject, cleanupOrphans })
    }),
  )
}

function validateSafeStorageKey(storageKey: string): boolean {
  if (storageKey.length === 0 || storageKey.startsWith("/") || storageKey.includes("\\")) {
    return false
  }

  return !storageKey.split("/").some((segment) => segment.length === 0 || segment === "." || segment === "..")
}

function validateUploadPayload(
  bytes: Uint8Array,
  expectedMime: AllowedMediaMime,
  contentType: string | null,
): InvalidMediaError | null {
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_MEDIA_BYTE_SIZE) {
    return new InvalidMediaError({
      reason: `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
    })
  }

  if (contentType !== null && contentType.trim().length > 0) {
    const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? ""

    if (normalized !== expectedMime) {
      return new InvalidMediaError({
        reason: `Content-Type ${normalized} does not match expected ${expectedMime}`,
      })
    }
  }

  const detectedMime = detectImageMimeFromMagicBytes(bytes)

  if (detectedMime !== expectedMime) {
    return new InvalidMediaError({
      reason: `Uploaded file signature does not match expected ${expectedMime}`,
    })
  }

  return null
}

function detectImageMimeFromMagicBytes(bytes: Uint8Array): AllowedMediaMime | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }

  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }

  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif"
  }

  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }

  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!)

    if (brand === "avif" || brand === "avis" || brand === "mif1") {
      return "image/avif"
    }
  }

  return null
}

function toMediaRecord(row: typeof media_assets.$inferSelect): MediaAssetRecord {
  const mime = Option.getOrElse(decodeAllowedMime(row.mime_type), () => "image/png" as const)

  return MediaAssetRecord.make({
    id: row.id,
    workspaceId: WorkspaceId.make(row.workspace_id),
    pageId: row.page_id !== null ? Schema.decodeSync(MediaAssetRecord.fields.pageId)(row.page_id) : null,
    storageKey: row.storage_key,
    publicUrl: row.public_url,
    mimeType: mime,
    byteSize: row.byte_size,
    width: row.width ?? null,
    height: row.height ?? null,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  })
}
