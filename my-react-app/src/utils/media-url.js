const IPV4_NON_PUBLIC_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
]
const INTERNAL_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa",
  ".test", ".invalid", ".example", ".onion", ".arpa", ".corp",
  ".intranet", ".private", ".localdomain"
]

function normalizeHostname(hostname) {
  const unbracketed = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname
  return unbracketed.toLowerCase().replace(/\.$/, "")
}

function ipv4ToInteger(address) {
  return address.split(".").reduce(
    (result, octet) => ((result << 8) | Number(octet)) >>> 0,
    0
  )
}

function isInIpv4Range(address, subnet, prefix) {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (ipv4ToInteger(address) & mask) === (ipv4ToInteger(subnet) & mask)
}

function ipFamily(hostname) {
  if (hostname.includes(":")) return 6
  if (!/^[0-9.]+$/.test(hostname)) return 0
  const octets = hostname.split(".")
  return octets.length === 4 && octets.every((octet) =>
    octet.length > 0 && Number(octet) <= 255
  ) ? 4 : -1
}

function ipv6Groups(address) {
  let value = address
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":")
    const ipv4 = value.slice(lastColon + 1).split(".").map(Number)
    if (ipv4.length !== 4) return null
    value = `${value.slice(0, lastColon)}:${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${((ipv4[2] << 8) | ipv4[3]).toString(16)}`
  }

  const halves = value.split("::")
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(":") : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : []
  const missing = 8 - left.length - right.length
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) {
    return null
  }
  const groups = [...left, ...Array(missing).fill("0"), ...right].map((group) =>
    /^[0-9a-f]{1,4}$/i.test(group) ? parseInt(group, 16) : NaN
  )
  return groups.length === 8 && groups.every(Number.isFinite) ? groups : null
}

function isPublicHostname(hostname) {
  if (!hostname || INTERNAL_HOST_SUFFIXES.some((suffix) =>
    hostname === suffix.slice(1) || hostname.endsWith(suffix)
  )) {
    return false
  }

  const family = ipFamily(hostname)
  if (family === -1) return false
  if (family === 4) {
    return !IPV4_NON_PUBLIC_RANGES.some(([subnet, prefix]) =>
      isInIpv4Range(hostname, subnet, prefix)
    )
  }
  if (family === 6) {
    const groups = ipv6Groups(hostname)
    if (!groups) return false
    const first = groups[0]
    return first >= 0x2000
      && first <= 0x3fff
      && !(first === 0x2001 && groups[1] <= 0x01ff)
      && first !== 0x2002
      && !(first === 0x3fff && groups[1] <= 0x0fff)
  }

  return hostname.includes(".")
    && hostname.length <= 253
    && hostname.split(".").every((label) =>
      label.length > 0
      && label.length <= 63
      && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
    )
}

function configuredHosts(configured) {
  return String(configured || "").split(",").map((entry) => {
    const hostPort = entry.trim()
    if (!hostPort) return null

    try {
      const parsed = new URL(`https://${hostPort}`)
      if (parsed.username || parsed.password || parsed.pathname !== "/"
        || parsed.search || parsed.hash) {
        return null
      }

      const hostname = normalizeHostname(parsed.hostname)
      const port = Number(parsed.port || 443)
      if (!isPublicHostname(hostname) || port < 1 || port > 65535) return null
      return { hostname, port }
    } catch {
      return null
    }
  }).filter(Boolean)
}

export function createPublicMediaUrlValidator(configured = "") {
  const trustedHosts = configuredHosts(configured)

  return (value) => {
    if (typeof value !== "string" || value.length === 0
      || value.trim() !== value
      || Array.from(value).some((character) => {
        const code = character.charCodeAt(0)
        return code <= 0x20 || code === 0x7f
      })
      || /%(?![0-9a-f]{2})/iu.test(value)) {
      return null
    }

    try {
      const url = new URL(value)
      if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
        return null
      }

      const hostname = normalizeHostname(url.hostname)
      if (!isPublicHostname(hostname)) return null

      const port = Number(url.port || 443)
      if (!trustedHosts.some((trusted) =>
        trusted.hostname === hostname && trusted.port === port
      )) {
        return null
      }

      return url.href
    } catch {
      return null
    }
  }
}

export const getTrustedPublicMediaUrl = createPublicMediaUrlValidator(
  import.meta.env?.VITE_PUBLIC_MEDIA_HOSTS || ""
)
