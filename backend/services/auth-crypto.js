const HASH_VERSION = "v1"
const HASH_ALGORITHM = "pbkdf2-sha256"
const MIN_PBKDF2_ITERATIONS = 600000
const MAX_PBKDF2_ITERATIONS = 2000000
const SALT_BYTES = 16
const KEY_BITS = 256

function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new Error("WebCrypto API is required for authentication cryptography")
  }
  return subtle
}

function toBase64Url(bytes) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - (value.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  } catch {
    return null
  }
}

function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false
  const maxLen = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < maxLen; i += 1) {
    const ba = i < a.length ? a[i] : 0
    const bb = i < b.length ? b[i] : 0
    diff |= ba ^ bb
  }
  return diff === 0
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false
  const enc = new TextEncoder()
  return timingSafeEqualBytes(enc.encode(a), enc.encode(b))
}

function randomBytes(length) {
  getSubtleCrypto()
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

function generateOpaqueToken(byteLength = 32) {
  return toBase64Url(randomBytes(byteLength))
}

async function sha256Hex(value) {
  const subtle = getSubtleCrypto()
  const bytes = new TextEncoder().encode(String(value))
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes))
  let hex = ""
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i].toString(16).padStart(2, "0")
  }
  return hex
}

async function deriveSessionCsrfToken({ rawToken, sessionId, secret }) {
  if (typeof rawToken !== "string" || !rawToken || typeof sessionId !== "string" || !sessionId) {
    throw new TypeError("rawToken and sessionId are required to derive CSRF token")
  }
  if (typeof secret !== "string" || secret.length < 32) {
    throw new RangeError("CSRF secret must be a non-empty string of at least 32 characters")
  }
  return sha256Hex(`sf-csrf-v1:${rawToken}:${sessionId}:${secret}`)
}

async function derivePbkdf2Sha256(password, saltBytes, iterations) {
  const subtle = getSubtleCrypto()
  const keyMaterial = await subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  )
  const bits = await subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: saltBytes,
      iterations
    },
    keyMaterial,
    KEY_BITS
  )
  return new Uint8Array(bits)
}

async function hashPassword(password, { iterations = MIN_PBKDF2_ITERATIONS } = {}) {
  if (typeof password !== "string" || password.length < 12 || password.length > 1024) {
    throw new RangeError("Password must be between 12 and 1024 characters")
  }
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new RangeError(`PBKDF2 iterations must be between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`)
  }

  const salt = randomBytes(SALT_BYTES)
  const derived = await derivePbkdf2Sha256(password, salt, iterations)
  return `${HASH_VERSION}$${HASH_ALGORITHM}$${iterations}$${toBase64Url(salt)}$${toBase64Url(derived)}`
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
    return false
  }
  if (typeof storedHash !== "string") return false

  const parts = storedHash.split("$")
  if (parts.length !== 5) return false
  const [version, algorithm, iterStr, saltB64, hashB64] = parts
  if (version !== HASH_VERSION || algorithm !== HASH_ALGORITHM || !/^\d+$/.test(iterStr)) {
    return false
  }

  const iterations = Number(iterStr)
  if (!Number.isSafeInteger(iterations)
    || iterations < MIN_PBKDF2_ITERATIONS
    || iterations > MAX_PBKDF2_ITERATIONS) {
    return false
  }

  const salt = fromBase64Url(saltB64)
  const expectedHash = fromBase64Url(hashB64)
  if (!salt || !expectedHash || salt.length < 16 || expectedHash.length !== 32) {
    return false
  }

  const actualHash = await derivePbkdf2Sha256(password, salt, iterations)
  return timingSafeEqualBytes(actualHash, expectedHash)
}

async function deriveAesGcmKey(secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new RangeError("Encryption secret must be a string of at least 32 characters")
  }
  const subtle = getSubtleCrypto()
  const keyDigest = await subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`sf-token-enc-v1:${secret}`)
  )
  return subtle.importKey(
    "raw",
    keyDigest,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

async function encryptSecret(plaintext, secret) {
  if (typeof plaintext !== "string" || !plaintext) {
    throw new TypeError("Non-empty plaintext string is required")
  }
  const subtle = getSubtleCrypto()
  const key = await deriveAesGcmKey(secret)
  const iv = randomBytes(12)
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(plaintext)
    )
  )
  return `v1$${toBase64Url(iv)}$${toBase64Url(ciphertext)}`
}

async function decryptSecret(serialized, secret) {
  if (typeof serialized !== "string" || !serialized) {
    throw new TypeError("Encrypted secret string is required")
  }
  const parts = serialized.split("$")
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted secret format")
  }
  const iv = fromBase64Url(parts[1])
  const ciphertext = fromBase64Url(parts[2])
  if (!iv || !ciphertext || iv.length !== 12 || ciphertext.length < 16) {
    throw new Error("Malformed encrypted secret payload")
  }
  const subtle = getSubtleCrypto()
  const key = await deriveAesGcmKey(secret)
  const plaintext = await subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    ciphertext
  )
  return new TextDecoder().decode(plaintext)
}

module.exports = {
  HASH_ALGORITHM,
  HASH_VERSION,
  MAX_PBKDF2_ITERATIONS,
  MIN_PBKDF2_ITERATIONS,
  decryptSecret,
  deriveSessionCsrfToken,
  encryptSecret,
  fromBase64Url,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  timingSafeEqualBytes,
  timingSafeEqualStrings,
  toBase64Url,
  verifyPassword
}
