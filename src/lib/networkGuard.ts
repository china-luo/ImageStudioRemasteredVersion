export const PROXY_FORBIDDEN_STATUS = 403

export const DEFAULT_PROXY_ALLOWED_HOSTS = [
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

export const ALLOWED_HOSTS_HEADER = 'x-image-studio-allowed-hosts'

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

export interface ProxyRequestEvaluation {
  ok: boolean
  status?: number
  error?: string
}

export interface EvaluateProxyRequestInput {
  origin?: string | null
  method?: string | null
  hostname?: string | null
  pathname?: string | null
  protocol?: string | null
  extraAllowedHosts?: string[]
  requireOrigin?: boolean
  requireHostAllowlist?: boolean
  requireApiPath?: boolean
}

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
}

function parseIpv4(hostname: string): [number, number, number, number] | null {
  if (!IPV4_PATTERN.test(hostname)) return null
  const parts = hostname.split('.').map(Number)
  if (parts.some((part) => !Number.isInteger(part))) return null
  return [parts[0], parts[1], parts[2], parts[3]]
}

function isBlockedIpv4(parts: [number, number, number, number]): boolean {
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

function parseIpv6Group(group: string): number | null {
  if (!/^[0-9a-f]{1,4}$/.test(group)) return null
  return Number.parseInt(group, 16)
}

function parseIpv6(raw: string): number[] | null {
  const zoneIndex = raw.indexOf('%')
  const input = (zoneIndex >= 0 ? raw.slice(0, zoneIndex) : raw).trim().toLowerCase()
  if (!input.includes(':')) return null

  const halves = input.split('::')
  if (halves.length > 2) return null

  const parseSide = (side: string, allowTrailingIpv4: boolean): number[] | null => {
    if (!side) return []
    const tokens = side.split(':')
    const words: number[] = []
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

  const words = [...left, ...Array<number>(missing).fill(0), ...right]
  return words.length === 8 ? words : null
}

function extractIpv4FromWords(high: number, low: number): [number, number, number, number] {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
}

function isBlockedIpv6(hostname: string): boolean {
  const words = parseIpv6(hostname)
  if (!words) return hostname.includes(':')

  // ::/128, ::1/128, and deprecated IPv4-compatible ::/96
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
    return true
  }
  // IPv4-mapped ::ffff:0:0/96
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0xffff && words[5] === 0) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  // NAT64 well-known 64:ff9b::/96
  if (
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    return isBlockedIpv4(extractIpv4FromWords(words[6], words[7]))
  }
  // NAT64 local-use 64:ff9b:1::/48
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0x0001) return true
  // 6to4 2002::/16
  if (words[0] === 0x2002) return isBlockedIpv4(extractIpv4FromWords(words[1], words[2]))
  // Discard 100::/64
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true
  // Documentation 2001:db8::/32
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true
  // Unique local fc00::/7
  if ((words[0] & 0xfe00) === 0xfc00) return true
  // Link-local fe80::/10
  if ((words[0] & 0xffc0) === 0xfe80) return true
  // Site-local fec0::/10
  if ((words[0] & 0xffc0) === 0xfec0) return true
  // Multicast ff00::/8
  if ((words[0] & 0xff00) === 0xff00) return true

  return false
}

export function isBlockedIpAddress(address: string): boolean {
  const hostname = normalizeHostname(address)
  const ipv4 = parseIpv4(hostname)
  if (ipv4) return isBlockedIpv4(ipv4)
  return isBlockedIpv6(hostname)
}

export function isBlockedHostname(hostname: string): boolean {
  const value = normalizeHostname(hostname)
  if (!value) return true
  if (value === 'localhost' || value.endsWith('.localhost') || value.endsWith('.local') || value.endsWith('.internal'))
    return true
  if (value === 'metadata.google.internal' || value.endsWith('.metadata.google.internal')) return true
  return isBlockedIpAddress(value)
}

export function isAllowedProxyOrigin(origin?: string | null): boolean {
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

export function isAllowedProxyMethod(method?: string | null): boolean {
  return ALLOWED_PROXY_METHODS.has((method || 'GET').toUpperCase())
}

function isFalRelatedHost(hostname?: string | null): boolean {
  if (!hostname) return false
  return hostMatchesAllowlist(hostname, FAL_ALLOWED_HOSTS)
}

export function isAllowedProxyApiPath(pathname?: string | null, hostname?: string | null): boolean {
  if (!pathname) return false
  const path = pathname.split('?')[0]
  if (!path.startsWith('/') || path.includes('..') || path.includes('\\') || path.includes('%2e')) return false
  if (isFalRelatedHost(hostname) && /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)+\/?$/.test(path)) return true
  return ALLOWED_API_PATH_PATTERNS.some((pattern) => pattern.test(path))
}

function isValidAllowlistEntry(entry: string, allowWildcard: boolean): boolean {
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

export function hostMatchesAllowlist(
  hostname: string,
  allowlist: string[],
  options: { exactOnly?: boolean } = {},
): boolean {
  const value = normalizeHostname(hostname)
  if (!value) return false
  const exactOnly = Boolean(options.exactOnly)
  return allowlist.some((entry) => {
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

export function isAllowedProxyHost(hostname: string, extraAllowedHosts: string[] = []): boolean {
  if (isBlockedHostname(hostname)) return false
  return (
    hostMatchesAllowlist(hostname, DEFAULT_PROXY_ALLOWED_HOSTS) ||
    hostMatchesAllowlist(hostname, extraAllowedHosts, { exactOnly: true })
  )
}

export function evaluateProxyRequest(input: EvaluateProxyRequestInput): ProxyRequestEvaluation {
  if (input.requireOrigin !== false && !isAllowedProxyOrigin(input.origin)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden origin' }
  }
  if (!isAllowedProxyMethod(input.method)) {
    return { ok: false, status: PROXY_FORBIDDEN_STATUS, error: 'Forbidden method' }
  }
  const protocol = (input.protocol || 'https:').toLowerCase()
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

export function evaluateDesktopFetchRequest(input: EvaluateProxyRequestInput): ProxyRequestEvaluation {
  const method = (input.method || 'GET').toUpperCase()
  const isSafeMethod = method === 'GET'
  return evaluateProxyRequest({
    ...input,
    requireHostAllowlist: isSafeMethod ? false : input.requireHostAllowlist,
    requireApiPath: isSafeMethod ? false : input.requireApiPath,
  })
}
