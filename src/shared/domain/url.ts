const SAFE_IMAGE_DATA_URL_PREFIXES: ReadonlyArray<string> = [
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
  "data:image/avif;base64,",
  "data:image/gif;base64,",
]

const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:/i
const PROTOCOL_RELATIVE_RE = /^[\\/]{2}/
const BARE_HOST_PORT_RE = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d+(?:[/?#]|$)/i
const RELATIVE_BASE_ORIGIN = "https://typespace.invalid"

function hasControlChar(raw: string): boolean {
  return Array.from(raw).some((ch) => {
    const code = ch.charCodeAt(0)

    return code <= 0x1f || code === 0x7f
  })
}

function parseUrl(input: string, base?: string): URL | null {
  try {
    return new URL(input, base)
  } catch {
    return null
  }
}

function isSafeHttpUrl(trimmed: string): boolean {
  const lower = trimmed.toLowerCase()

  if (!lower.startsWith("https://") && !lower.startsWith("http://")) return false

  const parsed = parseUrl(trimmed)

  return (
    parsed !== null &&
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.hostname.length > 0
  )
}

function isSafeRelativePath(trimmed: string): boolean {
  if (PROTOCOL_RELATIVE_RE.test(trimmed)) return false

  if (
    !trimmed.startsWith("/") &&
    !trimmed.startsWith("./") &&
    !trimmed.startsWith("../")
  ) {
    return false
  }

  const parsed = parseUrl(trimmed, RELATIVE_BASE_ORIGIN)

  return parsed !== null && parsed.origin === RELATIVE_BASE_ORIGIN
}

function isValidBareHost(hostname: string): boolean {
  if (hostname === "localhost") return true

  return (
    hostname.includes(".") &&
    !hostname.startsWith(".") &&
    !hostname.endsWith(".") &&
    !hostname.includes("..")
  )
}

export function isSafeLinkHref(raw: string): boolean {
  if (hasControlChar(raw)) return false

  const trimmed = raw.trim()

  if (trimmed.length === 0 || PROTOCOL_RELATIVE_RE.test(trimmed)) return false

  if (isSafeHttpUrl(trimmed)) return true

  const lower = trimmed.toLowerCase()

  if (lower.startsWith("mailto:")) {
    const parsed = parseUrl(trimmed)

    return parsed !== null && parsed.protocol === "mailto:" && trimmed.length > "mailto:".length
  }

  if (lower.startsWith("tel:")) {
    const parsed = parseUrl(trimmed)

    return parsed !== null && parsed.protocol === "tel:" && trimmed.length > "tel:".length
  }

  if (trimmed.startsWith("#")) return true

  return isSafeRelativePath(trimmed)
}

export function normalizeLinkHref(raw: string): string | null {
  if (hasControlChar(raw)) return null

  const trimmed = raw.trim()

  if (trimmed.length === 0) return ""

  if (PROTOCOL_RELATIVE_RE.test(trimmed) || trimmed.startsWith("\\")) return null

  if (SCHEME_PREFIX_RE.test(trimmed) && !BARE_HOST_PORT_RE.test(trimmed)) {
    return isSafeLinkHref(trimmed) ? trimmed : null
  }

  if (trimmed.startsWith("#") || isSafeRelativePath(trimmed)) {
    return trimmed
  }

  if (/\s/.test(trimmed)) return null

  const candidate = `https://${trimmed}`
  const parsed = parseUrl(candidate)

  if (parsed === null || parsed.protocol !== "https:" || !isValidBareHost(parsed.hostname)) {
    return null
  }

  return candidate
}

export function isSafeImageUrl(raw: string): boolean {
  if (hasControlChar(raw)) return false

  const trimmed = raw.trim()

  if (trimmed.length === 0 || PROTOCOL_RELATIVE_RE.test(trimmed)) return false

  if (isSafeHttpUrl(trimmed) || isSafeRelativePath(trimmed)) {
    return true
  }

  const lower = trimmed.toLowerCase()

  return SAFE_IMAGE_DATA_URL_PREFIXES.some((prefix) => lower.startsWith(prefix))
}
