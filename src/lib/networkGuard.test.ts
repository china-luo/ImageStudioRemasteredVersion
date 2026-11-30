import { describe, expect, it } from 'vitest'
import {
  evaluateDesktopFetchRequest,
  evaluateProxyRequest,
  isAllowedProxyApiPath,
  isAllowedProxyHost,
  isBlockedHostname,
} from './networkGuard'

const localOrigin = 'http://localhost:5173'

describe('networkGuard', () => {
  it('rejects private, loopback, and metadata hosts including IPv6-mapped forms', () => {
    expect(isBlockedHostname('127.0.0.1')).toBe(true)
    expect(isBlockedHostname('10.0.0.8')).toBe(true)
    expect(isBlockedHostname('192.168.1.1')).toBe(true)
    expect(isBlockedHostname('169.254.169.254')).toBe(true)
    expect(isBlockedHostname('localhost')).toBe(true)
    expect(isBlockedHostname('localhost.')).toBe(true)
    expect(isBlockedHostname('metadata.google.internal.')).toBe(true)
    expect(isBlockedHostname('[::ffff:127.0.0.1]')).toBe(true)
    expect(isBlockedHostname('[::ffff:7f00:1]')).toBe(true)
    expect(isBlockedHostname('[::ffff:a9fe:a9fe]')).toBe(true)
    expect(isBlockedHostname('[::ffff:c0a8:101]')).toBe(true)
    expect(isBlockedHostname('0:0:0:0:0:ffff:7f00:1')).toBe(true)
    expect(isBlockedHostname('64:ff9b::7f00:1')).toBe(true)
    expect(isBlockedHostname('64:ff9b:1::1')).toBe(true)
    expect(isBlockedHostname('2002:7f00:0001::1')).toBe(true)
    expect(isBlockedHostname('fe80::1%eth0')).toBe(true)
    expect(isBlockedHostname('fd12:3456::1')).toBe(true)
    expect(isBlockedHostname('2606:2800:220:1:248:1893:25c8:1946')).toBe(false)
    expect(isBlockedHostname('::ffff:93.184.216.34')).toBe(false)
    expect(isBlockedHostname('api.openai.com')).toBe(false)
  })

  it('does not block public domains starting with fc or fd', () => {
    expect(isBlockedHostname('fdic.gov')).toBe(false)
    expect(isBlockedHostname('fcbarcelona.com')).toBe(false)
    expect(isBlockedHostname('fd.example.com')).toBe(false)
    for (const host of ['fdic.gov', 'fcbarcelona.com', 'fd.example.com']) {
      expect(
        evaluateDesktopFetchRequest({
          origin: 'file://',
          method: 'GET',
          hostname: host,
          pathname: '/image.png',
          protocol: 'https:',
        }),
      ).toEqual({ ok: true })
    }
  })

  it('allows default API hosts and exact extra user-configured hosts while rejecting wildcards/TLDs', () => {
    expect(isAllowedProxyHost('api.openai.com')).toBe(true)
    expect(isAllowedProxyHost('queue.fal.run')).toBe(true)
    expect(isAllowedProxyHost('custom.example.com')).toBe(false)
    expect(isAllowedProxyHost('custom.example.com', ['custom.example.com'])).toBe(true)
    expect(isAllowedProxyHost('evil.custom.example.com', ['custom.example.com'])).toBe(false)
    expect(isAllowedProxyHost('evil.com', ['com'])).toBe(false)
    expect(isAllowedProxyHost('evil.com', ['*.com'])).toBe(false)
    expect(isAllowedProxyHost('evil.custom.example.com', ['*.custom.example.com'])).toBe(false)
    expect(isAllowedProxyHost('192.168.0.10', ['192.168.0.10'])).toBe(false)
  })

  it('no longer allowlists Shulex hosts or realtime task paths', () => {
    expect(isAllowedProxyHost('openapi.shulex.com')).toBe(false)
    for (const task of ['RtTask01', 'RtQry01']) {
      expect(isAllowedProxyApiPath(`/v1/api/${task}`)).toBe(false)
      expect(
        evaluateProxyRequest({
          origin: localOrigin,
          method: 'POST',
          hostname: 'api.openai.com',
          pathname: `/v1/api/${task}`,
          protocol: 'https:',
        }).error,
      ).toBe('Forbidden API path')
    }
  })

  it('allows known API paths and fal queue paths', () => {
    expect(isAllowedProxyApiPath('/v1/chat/completions')).toBe(true)
    expect(isAllowedProxyApiPath('/v1/models')).toBe(true)
    expect(isAllowedProxyApiPath('/models')).toBe(true)
    expect(isAllowedProxyApiPath('/v1/images/generations')).toBe(true)
    expect(isAllowedProxyApiPath('/admin')).toBe(false)
    expect(isAllowedProxyApiPath('/openai/gpt-image-2/requests/abc/status', 'queue.fal.run')).toBe(true)
  })

  it('rejects forbidden origins, methods, and private proxy targets', () => {
    expect(
      evaluateProxyRequest({
        origin: 'https://evil.example',
        method: 'POST',
        hostname: 'api.openai.com',
        pathname: '/v1/chat/completions',
        protocol: 'https:',
      }).ok,
    ).toBe(false)

    expect(
      evaluateProxyRequest({
        origin: localOrigin,
        method: 'DELETE',
        hostname: 'api.openai.com',
        pathname: '/v1/chat/completions',
        protocol: 'https:',
      }).error,
    ).toBe('Forbidden method')

    expect(
      evaluateProxyRequest({
        origin: localOrigin,
        method: 'POST',
        hostname: '127.0.0.1',
        pathname: '/v1/chat/completions',
        protocol: 'http:',
      }).error,
    ).toBe('Forbidden private address')
  })

  it('allows a local-origin POST to an allowlisted API path', () => {
    expect(
      evaluateProxyRequest({
        origin: localOrigin,
        method: 'POST',
        hostname: 'api.openai.com',
        pathname: '/v1/chat/completions',
        protocol: 'https:',
      }),
    ).toEqual({ ok: true })
  })

  it('lets desktop GET fetch public image URLs while still blocking private addresses', () => {
    expect(
      evaluateDesktopFetchRequest({
        origin: 'file://',
        method: 'GET',
        hostname: 'v3b.fal.media',
        pathname: '/files/output.png',
        protocol: 'https:',
      }),
    ).toEqual({ ok: true })

    expect(
      evaluateDesktopFetchRequest({
        origin: 'file://',
        method: 'GET',
        hostname: '169.254.169.254',
        pathname: '/latest/meta-data/',
        protocol: 'http:',
      }).error,
    ).toBe('Forbidden private address')

    expect(
      evaluateDesktopFetchRequest({
        origin: 'file://',
        method: 'POST',
        hostname: 'custom.example.com',
        pathname: '/v1/chat/completions',
        protocol: 'https:',
        extraAllowedHosts: ['custom.example.com'],
      }),
    ).toEqual({ ok: true })
  })
})
