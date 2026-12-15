import { rmSync } from "node:fs"
import path from "node:path"
import { and, eq, inArray, lte } from "drizzle-orm"
import { Effect, Layer, Option, Schema } from "effect"
import { PageId, WorkspaceId } from "../../../shared/domain/document.ts"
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
  type WorkspaceStorageError,
} from "../../../shared/domain/workspace.ts"
import { MediaService, tryStorage, tryStoragePromise } from "../../services.ts"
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

const MAGIC_SIGNATURES: ReadonlyArray<{
  readonly mime: AllowedMediaMime
  readonly checks: ReadonlyArray<readonly [number, ReadonlyArray<number>]>
}> = [
  { mime: "image/png", checks: [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]] },
  { mime: "image/jpeg", checks: [[0, [0xff, 0xd8, 0xff]]] },
  { mime: "image/gif", checks: [[0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]]] },
  { mime: "image/gif", checks: [[0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]]] },
  { mime: "image/webp", checks: [[0, [0x52, 0x49, 0x46, 0x46]], [8, [0x57, 0x45, 0x42, 0x50]]] },
]

const FTYP_SIGNATURE = [0x66, 0x74, 0x79, 0x70]
const AVIF_BRANDS = new Set(["avif", "avis", "mif1"])

interface MediaBlobStore {
  readonly write: (key: string, bytes: Uint8Array) => Effect.Effect<void, WorkspaceStorageError>
  readonly exists: (key: string) => Effect.Effect<boolean, WorkspaceStorageError>
  readonly read: (key: string) => Effect.Effect<Uint8Array | null, WorkspaceStorageError>
  readonly remove: (key: string) => Effect.Effect<void>
}

export function sqliteMediaServiceLayer(
  mediaDir?: string,
): Layer.Layer<MediaService, never, DbService> {
  return Layer.effect(
    MediaService,
    Effect.gen(function* () {
      const db = yield* DbService
      const blobs = mediaDir === undefined ? memoryBlobStore() : diskBlobStore(mediaDir)

      const findSafeAsset = (assetId: string, operation: string) =>
        Effect.gen(function* () {
          const row = yield* tryStorage(operation, () =>
            db.select().from(media_assets).where(eq(media_assets.id, assetId)).limit(1).get(),
          )

          if (!row || !validateSafeStorageKey(row.storage_key)) {
            return yield* new MediaNotFoundError({ assetId })
          }

          return row
        })

      const presign = Effect.fn("SqliteMediaService.presign")(function* (input: PresignMediaInput) {
        const prepared = preparePresign(input)

        if (prepared instanceof InvalidMediaError) {
          return yield* prepared
        }

        yield* tryStorage("media.presign", () =>
          db
            .insert(media_assets)
            .values({
              id: prepared.result.assetId,
              workspace_id: input.workspaceId,
              page_id: input.pageId ?? null,
              storage_key: prepared.result.storageKey,
              public_url: prepared.result.publicUrl,
              mime_type: prepared.mimeType,
              byte_size: input.byteSize,
              width: input.width ?? null,
              height: input.height ?? null,
              status: "pending",
              created_at: new Date(),
            })
            .run(),
        )

        return prepared.result
      })

      const upload = Effect.fn("SqliteMediaService.upload")(function* (
        assetId: string,
        bytes: Uint8Array,
        contentType: string | null,
      ) {
        const row = yield* findSafeAsset(assetId, "media.upload.lookup")
        const invalid = validateUploadPayload(bytes, parseStoredMime(row.mime_type), contentType)

        if (invalid !== null) {
          return yield* invalid
        }

        yield* blobs.write(row.storage_key, bytes)
      })

      const confirm = Effect.fn("SqliteMediaService.confirm")(function* (assetId: string) {
        const existing = yield* findSafeAsset(assetId, "media.confirm.lookup")
        const exists = yield* blobs.exists(existing.storage_key)

        if (!exists) {
          return yield* new InvalidMediaError({ reason: "Media payload has not been uploaded" })
        }

        const updated = yield* tryStorage("media.confirm", () =>
          db
            .update(media_assets)
            .set({ status: "ready" })
            .where(eq(media_assets.id, assetId))
            .returning()
            .get(),
        )

        if (!updated) {
          return yield* new MediaNotFoundError({ assetId })
        }

        return toMediaRecord(updated)
      })

      const readObject = Effect.fn("SqliteMediaService.readObject")(function* (storageKey: string) {
        if (!validateSafeStorageKey(storageKey)) {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        const row = yield* tryStorage("media.read.lookup", () =>
          db
            .select()
            .from(media_assets)
            .where(eq(media_assets.storage_key, storageKey))
            .limit(1)
            .get(),
        )

        if (!row || row.status !== "ready") {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        const bytes = yield* blobs.read(storageKey)

        if (bytes === null) {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        return { bytes, mimeType: parseStoredMime(row.mime_type) }
      })

      const cleanupOrphans = Effect.fn("SqliteMediaService.cleanupOrphans")(function* (
        olderThanMs = DEFAULT_ORPHAN_MAX_AGE_MS,
      ) {
        const cutoff = new Date(Date.now() - olderThanMs)

        const expired = yield* tryStorage("media.cleanupOrphans", () =>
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
        )

        yield* Effect.forEach(
          expired,
          (row) =>
            validateSafeStorageKey(row.storage_key) ? blobs.remove(row.storage_key) : Effect.void,
          { discard: true },
        )

        return expired.length
      })

      return MediaService.of({ presign, upload, confirm, readObject, cleanupOrphans })
    }),
  )
}

function memoryBlobStore(): MediaBlobStore {
  const blobs = new Map<string, Uint8Array>()

  return {
    write: (key, bytes) =>
      Effect.sync(() => {
        blobs.set(key, bytes)
      }),
    exists: (key) => Effect.sync(() => blobs.has(key)),
    read: (key) => Effect.sync(() => blobs.get(key) ?? null),
    remove: (key) =>
      Effect.sync(() => {
        blobs.delete(key)
      }),
  }
}

function diskBlobStore(mediaDir: string): MediaBlobStore {
  return {
    write: (key, bytes) =>
      tryStoragePromise("media.upload.write", () => Bun.write(path.join(mediaDir, key), bytes)).pipe(
        Effect.asVoid,
      ),
    exists: (key) =>
      tryStoragePromise("media.confirm.exists", () => Bun.file(path.join(mediaDir, key)).exists()),
    read: (key) =>
      Effect.gen(function* () {
        const file = Bun.file(path.join(mediaDir, key))
        const exists = yield* tryStoragePromise("media.read.exists", () => file.exists())

        if (!exists) return null

        return yield* tryStoragePromise("media.read.bytes", () => file.bytes())
      }),
    remove: (key) =>
      Effect.sync(() => {
        rmSync(path.join(mediaDir, key), { force: true })
      }),
  }
}

function preparePresign(input: PresignMediaInput) {
  const mimeOption = decodeAllowedMime(input.mimeType)

  if (Option.isNone(mimeOption)) {
    return new InvalidMediaError({ reason: `Unsupported image MIME type: ${input.mimeType}` })
  }

  if (
    !Number.isFinite(input.byteSize) ||
    input.byteSize <= 0 ||
    input.byteSize > MAX_MEDIA_BYTE_SIZE
  ) {
    return new InvalidMediaError({
      reason: `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
    })
  }

  const assetId = crypto.randomUUID()
  const mimeType = mimeOption.value
  const storageKey = `${input.workspaceId}/${assetId}.${MIME_EXTENSIONS[mimeType]}`

  if (!validateSafeStorageKey(storageKey)) {
    return new InvalidMediaError({ reason: "Invalid media storage key" })
  }

  return {
    mimeType,
    result: PresignMediaResult.make({
      assetId,
      storageKey,
      uploadUrl: `/api/media/upload/${assetId}`,
      publicUrl: `/media/${storageKey}`,
    }),
  }
}

function parseStoredMime(mimeType: string): AllowedMediaMime {
  return Option.getOrElse(decodeAllowedMime(mimeType), () => "image/png" as const)
}

function validateSafeStorageKey(storageKey: string): boolean {
  if (storageKey.length === 0 || storageKey.startsWith("/") || storageKey.includes("\\")) {
    return false
  }

  return !storageKey
    .split("/")
    .some((segment) => segment.length === 0 || segment === "." || segment === "..")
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

  if (detectImageMimeFromMagicBytes(bytes) !== expectedMime) {
    return new InvalidMediaError({
      reason: `Uploaded file signature does not match expected ${expectedMime}`,
    })
  }

  return null
}

function matchesBytes(bytes: Uint8Array, offset: number, signature: ReadonlyArray<number>): boolean {
  return (
    bytes.byteLength >= offset + signature.length &&
    signature.every((value, index) => bytes[offset + index] === value)
  )
}

function detectImageMimeFromMagicBytes(bytes: Uint8Array): AllowedMediaMime | null {
  const matched = MAGIC_SIGNATURES.find((entry) =>
    entry.checks.every((check) => matchesBytes(bytes, check[0], check[1])),
  )

  if (matched) return matched.mime

  if (bytes.byteLength >= 12 && matchesBytes(bytes, 4, FTYP_SIGNATURE)) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12))

    if (AVIF_BRANDS.has(brand)) return "image/avif"
  }

  return null
}

function toMediaRecord(row: typeof media_assets.$inferSelect): MediaAssetRecord {
  return MediaAssetRecord.make({
    id: row.id,
    workspaceId: WorkspaceId.make(row.workspace_id),
    pageId: row.page_id !== null ? PageId.make(row.page_id) : null,
    storageKey: row.storage_key,
    publicUrl: row.public_url,
    mimeType: parseStoredMime(row.mime_type),
    byteSize: row.byte_size,
    width: row.width ?? null,
    height: row.height ?? null,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  })
}
