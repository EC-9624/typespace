import { mkdir, rename, unlink } from "node:fs/promises"
import path from "node:path"
import { and, eq, inArray, lte } from "drizzle-orm"
import { Clock, Effect, Layer, Option, Schema } from "effect"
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
import { DbService } from "../../db/client.ts"
import { media_assets } from "../../db/schema.ts"
import { MediaService, tryStorage, tryStoragePromise } from "../../services.ts"

const decodeAllowedMime = Schema.decodeUnknownOption(AllowedMediaMime)
const decodeMediaRecordSchema = Schema.decodeUnknownEffect(MediaAssetRecord)
const isEnoent = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))

const DEFAULT_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000
const MAX_FTYP_COMPATIBLE_BRANDS = 1024
const UNSAFE_KEY_CHARS = /[\\?#\s]/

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
const AVIF_DIRECT_BRANDS = new Set(["avif", "avis"])
const AVIF_CONTAINER_BRANDS = new Set(["mif1", "msf1", "miaf"])

interface MediaBlobStore {
  readonly write: (key: string, bytes: Uint8Array) => Effect.Effect<void, WorkspaceStorageError>
  readonly exists: (key: string) => Effect.Effect<boolean, WorkspaceStorageError>
  readonly read: (key: string) => Effect.Effect<Uint8Array | null, WorkspaceStorageError>
  readonly remove: (key: string) => Effect.Effect<void, WorkspaceStorageError>
}

export function sqliteMediaServiceLayer(
  mediaDir?: string,
): Layer.Layer<MediaService, never, DbService> {
  return Layer.effect(
    MediaService,
    Effect.gen(function* () {
      const db = yield* DbService
      const trimmedMediaDir = mediaDir?.trim()

      const blobs =
        trimmedMediaDir !== undefined && trimmedMediaDir.length > 0
          ? diskBlobStore(trimmedMediaDir)
          : memoryBlobStore()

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

      const requirePendingAsset = (assetId: string) =>
        Effect.gen(function* () {
          const row = yield* findSafeAsset(assetId, "media.upload.lookup")

          if (row.status !== "pending") {
            return yield* new InvalidMediaError({
              reason: "Media asset is no longer pending upload",
            })
          }

          return row
        })

      const presign = Effect.fn("SqliteMediaService.presign")(function* (input: PresignMediaInput) {
        const prepared = preparePresign(input)

        if (prepared instanceof InvalidMediaError) {
          return yield* prepared
        }

        const nowMillis = yield* Clock.currentTimeMillis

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
              created_at: new Date(nowMillis),
            })
            .run(),
        )

        return prepared.result
      })

      const assertPendingUpload = Effect.fn("SqliteMediaService.assertPendingUpload")(function* (
        assetId: string,
      ) {
        yield* requirePendingAsset(assetId)
      })

      const upload = Effect.fn("SqliteMediaService.upload")(function* (
        assetId: string,
        bytes: Uint8Array,
        contentType: string | null,
      ) {
        const row = yield* requirePendingAsset(assetId)
        const expectedMime = yield* decodeStoredMime("media.upload.mime", row.mime_type)
        const invalid = validateUploadPayload(bytes, expectedMime, contentType)

        if (invalid !== null) {
          return yield* invalid
        }

        yield* blobs.write(row.storage_key, bytes)

        const updated = yield* tryStorage("media.upload.updateSize", () =>
          db
            .update(media_assets)
            .set({ byte_size: bytes.byteLength })
            .where(and(eq(media_assets.id, assetId), eq(media_assets.status, "pending")))
            .returning({ id: media_assets.id })
            .get(),
        )

        if (!updated) {
          return yield* new InvalidMediaError({
            reason: "Media asset is no longer pending upload",
          })
        }
      })

      const confirm = Effect.fn("SqliteMediaService.confirm")(function* (assetId: string) {
        const existing = yield* findSafeAsset(assetId, "media.confirm.lookup")

        if (existing.status === "orphaned") {
          return yield* new InvalidMediaError({ reason: "Media asset has been orphaned" })
        }

        const exists = yield* blobs.exists(existing.storage_key)

        if (!exists) {
          return yield* new InvalidMediaError({ reason: "Media payload has not been uploaded" })
        }

        if (existing.status === "ready") {
          return yield* decodeMediaRecord("media.confirm", existing)
        }

        const updated = yield* tryStorage("media.confirm", () =>
          db
            .update(media_assets)
            .set({ status: "ready" })
            .where(and(eq(media_assets.id, assetId), eq(media_assets.status, "pending")))
            .returning()
            .get(),
        )

        if (!updated) {
          const current = yield* findSafeAsset(assetId, "media.confirm.recheck")

          if (current.status === "ready") {
            return yield* decodeMediaRecord("media.confirm", current)
          }

          return yield* new InvalidMediaError({ reason: "Media asset is no longer pending" })
        }

        return yield* decodeMediaRecord("media.confirm", updated)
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

        const mimeType = yield* decodeStoredMime("media.read.mime", row.mime_type)
        const bytes = yield* blobs.read(storageKey)

        if (bytes === null) {
          return yield* new MediaNotFoundError({ assetId: storageKey })
        }

        return { bytes, mimeType }
      })

      const cleanupOrphans = Effect.fn("SqliteMediaService.cleanupOrphans")(function* (
        olderThanMs = DEFAULT_ORPHAN_MAX_AGE_MS,
      ) {
        const nowMillis = yield* Clock.currentTimeMillis
        const cutoff = new Date(nowMillis - olderThanMs)

        // Phase 1: mark expired rows `orphaned` atomically so concurrent upload/confirm cannot race with blob removal.
        const expired = yield* tryStorage("media.cleanupOrphans.mark", () =>
          db.transaction(
            (tx) =>
              tx
                .update(media_assets)
                .set({ status: "orphaned" })
                .where(
                  and(
                    inArray(media_assets.status, ["pending", "orphaned"]),
                    lte(media_assets.created_at, cutoff),
                  ),
                )
                .returning({
                  id: media_assets.id,
                  storage_key: media_assets.storage_key,
                })
                .all(),
            { behavior: "immediate" },
          ),
        )

        // Phase 2: remove each blob before deleting its row; log per-file failures without aborting remaining sweeps.
        const counts = yield* Effect.forEach(expired, (row) =>
          Effect.gen(function* () {
            if (validateSafeStorageKey(row.storage_key)) {
              yield* blobs.remove(row.storage_key)
            }

            yield* tryStorage("media.cleanupOrphans.deleteRow", () =>
              db
                .delete(media_assets)
                .where(and(eq(media_assets.id, row.id), eq(media_assets.status, "orphaned")))
                .run(),
            )

            return 1
          }).pipe(
            Effect.catchTag("WorkspaceStorageError", (err) =>
              Effect.logWarning(`Failed to remove expired media asset ${row.id}`, err).pipe(
                Effect.as(0),
              ),
            ),
          ),
        )

        return counts.reduce((total, count) => total + count, 0)
      })

      return MediaService.of({
        presign,
        assertPendingUpload,
        upload,
        confirm,
        readObject,
        cleanupOrphans,
      })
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
  const resolvedRoot = path.resolve(mediaDir)

  const resolveSafePath = (
    operation: string,
    key: string,
  ): Effect.Effect<string, WorkspaceStorageError> => {
    const candidate = path.resolve(resolvedRoot, key)

    if (!candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
      return Effect.fail(
        new WorkspaceStorageError({
          operation,
          cause: new Error(`Storage key escapes media directory: ${key}`),
        }),
      )
    }

    return Effect.succeed(candidate)
  }

  return {
    write: (key, bytes) =>
      Effect.gen(function* () {
        const targetPath = yield* resolveSafePath("media.upload.write", key)
        const tempPath = `${targetPath}.${crypto.randomUUID()}.tmp`

        yield* tryStoragePromise("media.upload.write", async () => {
          await mkdir(path.dirname(targetPath), { recursive: true })
          await Bun.write(tempPath, bytes)

          await rename(tempPath, targetPath).catch(async (cause) => {
            await unlink(tempPath).catch(() => undefined)
            throw cause
          })
        })
      }),
    exists: (key) =>
      Effect.gen(function* () {
        const targetPath = yield* resolveSafePath("media.confirm.exists", key)

        return yield* tryStoragePromise("media.confirm.exists", () =>
          Bun.file(targetPath).exists(),
        )
      }),
    read: (key) =>
      Effect.gen(function* () {
        const targetPath = yield* resolveSafePath("media.read.bytes", key)

        return yield* tryStoragePromise("media.read.bytes", () =>
          Bun.file(targetPath)
            .bytes()
            .catch((cause) => {
              if (isEnoent(cause)) return null

              throw cause
            }),
        )
      }),
    remove: (key) =>
      Effect.gen(function* () {
        const targetPath = yield* resolveSafePath("media.cleanup.remove", key)

        yield* tryStoragePromise("media.cleanup.remove", () =>
          Bun.file(targetPath)
            .delete()
            .catch((cause) => {
              if (isEnoent(cause)) return undefined

              throw cause
            }),
        )
      }),
  }
}

function preparePresign(input: PresignMediaInput) {
  const mimeOption = decodeAllowedMime(input.mimeType)

  if (Option.isNone(mimeOption)) {
    return new InvalidMediaError({ reason: `Unsupported image MIME type: ${input.mimeType}` })
  }

  if (
    !Number.isInteger(input.byteSize) ||
    input.byteSize <= 0 ||
    input.byteSize > MAX_MEDIA_BYTE_SIZE
  ) {
    return new InvalidMediaError({
      reason: `Image size must be an integer between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
    })
  }

  if (input.width !== undefined && (!Number.isInteger(input.width) || input.width <= 0)) {
    return new InvalidMediaError({ reason: "Image width must be a positive integer" })
  }

  if (input.height !== undefined && (!Number.isInteger(input.height) || input.height <= 0)) {
    return new InvalidMediaError({ reason: "Image height must be a positive integer" })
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

function decodeStoredMime(
  operation: string,
  mimeType: string,
): Effect.Effect<AllowedMediaMime, WorkspaceStorageError> {
  const decoded = decodeAllowedMime(mimeType)

  if (Option.isNone(decoded)) {
    return Effect.fail(
      new WorkspaceStorageError({
        operation,
        cause: new Error(`Invalid stored media MIME type: ${mimeType}`),
      }),
    )
  }

  return Effect.succeed(decoded.value)
}

function decodeMediaRecord(
  operation: string,
  row: typeof media_assets.$inferSelect,
): Effect.Effect<MediaAssetRecord, WorkspaceStorageError> {
  return decodeMediaRecordSchema({
    id: row.id,
    workspaceId: row.workspace_id,
    pageId: row.page_id,
    storageKey: row.storage_key,
    publicUrl: row.public_url,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    width: row.width,
    height: row.height,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  }).pipe(Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })))
}

function hasControlChar(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.charCodeAt(0)

    return code <= 0x1f || code === 0x7f
  })
}

function validateSafeStorageKey(storageKey: string): boolean {
  if (
    storageKey.length === 0 ||
    UNSAFE_KEY_CHARS.test(storageKey) ||
    hasControlChar(storageKey)
  ) {
    return false
  }

  const segments = storageKey.split("/")

  if (segments.length !== 2) return false

  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..")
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

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  )
}

function detectImageMimeFromMagicBytes(bytes: Uint8Array): AllowedMediaMime | null {
  const matched = MAGIC_SIGNATURES.find((entry) =>
    entry.checks.every((check) => matchesBytes(bytes, check[0], check[1])),
  )

  if (matched) return matched.mime

  if (bytes.byteLength < 16 || !matchesBytes(bytes, 4, FTYP_SIGNATURE)) {
    return null
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxSize = view.getUint32(0, false)

  if (boxSize < 16 || boxSize > bytes.byteLength || boxSize % 4 !== 0) {
    return null
  }

  const majorBrand = readFourCc(bytes, 8)

  if (AVIF_DIRECT_BRANDS.has(majorBrand)) return "image/avif"

  if (!AVIF_CONTAINER_BRANDS.has(majorBrand)) return null

  const brandCount = Math.min((boxSize - 16) / 4, MAX_FTYP_COMPATIBLE_BRANDS)

  const hasAvifBrand = Array.from({ length: brandCount }, (_, index) =>
    readFourCc(bytes, 16 + index * 4),
  ).some((brand) => AVIF_DIRECT_BRANDS.has(brand))

  return hasAvifBrand ? "image/avif" : null
}
