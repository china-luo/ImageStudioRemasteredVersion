const PROXY_FORBIDDEN_STATUS = 403

const DEFAULT_PROXY_ALLOWED_HOSTS = [
  'api.openai.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'fal.run',
  'fal.ai',
  'queue.fal.run',
  'rest.fal.ai',
  'ark.cn-beijing.volces.com',
  'dashscope.aliyuncs.com',
  'dashscope-intl.aliyuncs.com',
  'dashscope.aliyun.com',
  'dashscope-intl.aliyun.com',
  'aliyuncs.com',
  'aliyun.com',
]

const ALLOWED_PROXY_METHODS = new Set(['GET', 'POST'])
const FAL_ALLOWED_HOSTS = ['fal.run', 'fal.ai', 'queue.fal.run', 'rest.fal.ai']
const ALLOWED_API_PATH_PATTERNS = [
  /^\/v1\/responses\/?$/,
  /^\/v1\/chat\/completions\/?$/,
  /^\/v1\/models\/?$/,
  /^\/v1\/images\/(generations|edits|tasks\/[^/]+)\/?$/,
  /^\/api\/v1(\/|$)/,
  /^\/api\/v3(\/|$)/,
  /^\/images\/(generations|edits|tasks\/[^/]+)\/?$/,
  /^\/chat\/completions\/?$/,
  /^\/responses\/?$/,
  /^\/models\/?$/,
  /^\/openai\//,
  /^\/fal-ai\//,
]
const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)'
const IPV4_PATTERN = new RegExp(`^(?:${IPV4_OCTET}\\.){3}${IPV4_OCTET}$`)

function normalizeHostname(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function parseIpv4(hostname) {
  if (!IPV4_PATTERN.test(hostname)) return null
  const parts = hostname.split('.').map(Number)
  if (parts.some((part) => !Number.isInteger(part))) return null
  return parts
}

function isBlockedIpv4(parts) {
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 192 && b === 0 && parts[2] === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function parseIpv6Group(group) {
  if (!/^[0-9a-f]{1,4}$/.test(group)) return null
  return Number.parseInt(group, 16)
}

function parseIpv6(raw) {
  const zoneIndex = raw.indexOf('%')
  const input = (zoneIndex >= 0 ? raw.slice(0, zoneIndex) : raw).trim().toLowerCase()
  if (!input.includes(':')) return null

  const halves = input.split('::')
  if (halves.length > 2) return null

  const parseSide = (side, allowTrailingIpv4) => {
    if (!side) return []
    const tokens = side.split(':')
    const words = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (allowTrailingIpv4 && i === tokens.length - 1 && token.includes('.')) {
        const ipv4 = parseIpv4(token)
        if (!ipv4) return null
        words.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
      } else {
        const word = parseIpv6Group(token)
        if (word === null) return null
        words.push(word)
      }
    }
    return words
  }

  const hasCompression = halves.length === 2
  const left = parseSide(halves[0], !hasCompression)
  const right = hasCompression ? parseSide(halves[1], true) : []
  if (!left || !right) return null

  const missing = 8 - (left.length + right.length)
  if (hasCompression ? missing < 1 : missing !== 0) return null

  const words = [...left, ...Array(missing).fill(0), ...right]
  return words.length === 8 ? words : null
}

function extractIpv4FromWords(high, low) {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
}

function isBlockedIpv6(hostname) {
  const words = parseIpv6(hostname)
  if (!words) return hostname.includes(':')

  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
    return true
  }
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0xffff && words[5] === 0) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0x0001) return true
  if (words[0] === 0x2002) return isBlockedIpv4(extractIpv4FromWords(words[1], words[2]))
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true
  if ((words[0] & 0xfe00) === 0xfc00) return true
  if ((words[0] & 0xffc0) === 0xfe80) return true
  if ((words[0] & 0xffc0) === 0xfec0) return true
  if ((words[0] & 0xff00) === 0xff00) return true

  return false
}

function isBlockedIpAddress(address) {
  const hostname = normalizeHostname(address)
  const ipv4 = parseIpv4(hostname)
  if (ipv4) return isBlockedIpv4(ipv4)
  return isBlockedIpv6(hostname)
}

function isBlockedHostname(hostname) {
  const value = normalizeHostname(hostname)
  if (!value) return true
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local') || value.endsWith('.internal')) return true
  if (value === 'metadata.google.internal' || value.endsWith('.metadata.google.internal')) return true
  return isBlockedIpAddress(value)
}

function isAllowedProxyOrigin(origin) {
  if (!origin) return false
  try {
    const url = new URL(origin)
    if (url.protocol === 'file:') return true
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const hostname = normalizeHostname(url.hostname)
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

function isAllowedProxyMethod(method) {
  return ALLOWED_PROXY_METHODS.has(String(method || 'GET').toUpperCase())
}

function isFalRelatedHost(hostname) {
  if (!hostname) return false
  return hostMatchesAllowlist(hostname, FAL_ALLOWED_HOSTS)
}

function isAllowedProxyApiPath(pathname, hostname) {
  if (!pathname) return false
  const path = String(pathname).split('?')[0]
  if (!path.startsWith('/') || path.includes('..') || path.includes('\\') || path.includes('%2e')) return false
  if (isFalRelatedHost(hostname) && /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)+\/?$/.test(path)) return true
  return ALLOWED_API_PATH_PATTERNS.some((pattern) => pattern.test(path))
}

function isValidAllowlistEntry(entry, allowWildcard) {
  const allowed = normalizeHostname(entry)
  if (!allowed || /[\s/:]/.test(allowed) || isBlockedHostname(allowed)) return false
  if (allowed.startsWith('*.')) {
    if (!allowWildcard) return false
    const suffix = allowed.slice(2)
    return Boolean(suffix && !suffix.includes('*') && suffix.includes('.'))
  }
  if (allowed.includes('*')) return false
  if (parseIpv4(allowed)) return true
  return allowed.includes('.')
}

function hostMatchesAllowlist(hostname, allowlist, options = {}) {
  const value = normalizeHostname(hostname)
  if (!value) return false
  const exactOnly = Boolean(options.exactOnly)
  return (allowlist || []).some((entry) => {
    if (!isValidAllowlistEntry(entry, !exactOnly)) return false
    const allowed = normalizeHostname(entry)
    if (exactOnly) return value === allowed
    if (allowed.startsWith('*.')) {
      const suffix = allowed.slice(2)
      return value === suffix || value.endsWith(`.${suffix}`)
    }
    return value === allowed || value.endsWith(`.${allowed}`)
  })
}

function isAllowedProxyHost(hostname, extraAllowedHosts) {
  if (isBlockedHostname(hostname)) return false
  return (
    hostMatchesAllowlist(hostname, DEFAULT_PROXY_ALLOWED_HOSTS) ||
    hostMatchesAllowlist(hostname, extraAllowedHosts || [], { exactOnly: true })
  )
}

function evaluateProxyRequest(input) {
  if (input.requireOrigin !== false && !isAllowedProxyOrigin(input.origin)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden origin' }
  }
  if (!isAllowedProxyMethod(input.method)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden method' }
  }
  const protocol = String(input.protocol || 'https:').toLowerCase()
  if (protocol !== 'http:' && protocol !== 'https:') {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden protocol' }
  }
  const hostname = input.hostname || ''
  if (isBlockedHostname(hostname) || isBlockedIpAddress(hostname)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden private address' }
  }
  if (input.requireHostAllowlist !== false && !isAllowedProxyHost(hostname, input.extraAllowedHosts)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden host' }
  }
  if (input.requireApiPath !== false && !isAllowedProxyApiPath(input.pathname, input.hostname)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden API path' }
  }
  return { ok: true }
}

function evaluateDesktopFetchRequest(input) {
  const method = String(input.method || 'GET').toUpperCase()
  const isSafeMethod = method === 'GET'
  return evaluateProxyRequest({
    ...input,
    requireHostAllowlist: isSafeMethod ? false : input.requireHostAllowlist,
    requireApiPath: isSafeMethod ? false : input.requireApiPath,
  })
}

module.exports = {
  PROXY_FORBIDDEN_STATUS,
  DEFAULT_PROXY_ALLOWED_HOSTS,
  evaluateProxyRequest,
  evaluateDesktopFetchRequest,
  isAllowedProxyHost,
  isBlockedHostname,
  isBlockedIpAddress,
}
