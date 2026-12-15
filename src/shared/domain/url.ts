const SAFE_IMAGE_DATA_URL_PREFIXES: ReadonlyArray<string> = [
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
  "data:image/avif;base64,",
  "data:image/gif;base64,",
]

const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:/i

function stripControlChars(raw: string): string {
  return [...raw]
    .filter((ch) => ch.charCodeAt(0) > 32)
    .join("")
    .toLowerCase()
}

function isSafeRelativePath(normalized: string): boolean {
  if (normalized.startsWith("//")) return false

  return (
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../")
  )
}

export function isSafeLinkHref(raw: string): boolean {
  const normalized = stripControlChars(raw)

  if (normalized.length === 0 || normalized.startsWith("//")) return false

  return (
    normalized.startsWith("https://") ||
    normalized.startsWith("http://") ||
    normalized.startsWith("mailto:") ||
    normalized.startsWith("tel:") ||
    normalized.startsWith("#") ||
    isSafeRelativePath(normalized)
  )
}

export function normalizeLinkHref(raw: string): string | null {
  const trimmed = raw.trim()

  if (trimmed.length === 0) return ""

  const normalized = stripControlChars(trimmed)

  if (normalized.startsWith("//")) return null

  if (SCHEME_PREFIX_RE.test(normalized)) {
    return isSafeLinkHref(trimmed) ? trimmed : null
  }

  if (normalized.startsWith("#") || isSafeRelativePath(normalized)) {
    return trimmed
  }

  const candidate = `https://${trimmed}`

  return isSafeLinkHref(candidate) ? candidate : null
}

export function isSafeImageUrl(raw: string): boolean {
  const trimmed = raw.trim()

  if (trimmed.length === 0) return false

  const normalized = stripControlChars(trimmed)

  if (normalized.startsWith("//")) return false

  if (
    normalized.startsWith("https://") ||
    normalized.startsWith("http://") ||
    isSafeRelativePath(normalized)
  ) {
    return true
  }

  return SAFE_IMAGE_DATA_URL_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}
