import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PROXY_ALLOWED_HOSTS, evaluateDesktopFetchRequest, evaluateProxyRequest } from './networkGuard'

const require = createRequire(import.meta.url)
const electronGuard = require('../../electron/networkGuard.cjs') as {
  DEFAULT_PROXY_ALLOWED_HOSTS: string[]
  evaluateProxyRequest: typeof evaluateProxyRequest
  evaluateDesktopFetchRequest: typeof evaluateDesktopFetchRequest
}

describe('Electron IPC network guard', () => {
  it('keeps the CommonJS main-process guard aligned with the renderer rules', () => {
    expect(electronGuard.DEFAULT_PROXY_ALLOWED_HOSTS).toEqual(DEFAULT_PROXY_ALLOWED_HOSTS)
  })

  it('blocks IPv4-mapped IPv6 forms while allowing fc/fd public domains', () => {
    for (const host of [
      '[::ffff:127.0.0.1]',
      '[::ffff:7f00:1]',
      '[::ffff:a9fe:a9fe]',
      '[::ffff:c0a8:101]',
      '64:ff9b::7f00:1',
    ]) {
      expect(
        electronGuard.evaluateDesktopFetchRequest({
          origin: 'file://',
          method: 'GET',
          hostname: host,
          pathname: '/latest',
          protocol: 'http:',
        }).error,
      ).toBe('Forbidden private address')
    }
    for (const host of ['fdic.gov', 'fcbarcelona.com', 'fd.example.com']) {
      expect(
        electronGuard.evaluateDesktopFetchRequest({
          origin: 'file://',
          method: 'GET',
          hostname: host,
          pathname: '/image.png',
          protocol: 'https:',
        }),
      ).toEqual({ ok: true })
    }
  })

  it('still rejects unsupported custom POST paths even for an authorized public API host', () => {
    expect(
      electronGuard.evaluateDesktopFetchRequest({
        origin: 'file://',
        method: 'POST',
        hostname: 'api.partner.example',
        pathname: '/v1/jobs/submit',
        protocol: 'https:',
        extraAllowedHosts: ['api.partner.example'],
      }),
    ).toMatchObject({ ok: false, error: 'Forbidden API path' })
  })

  it('blocks private POST targets and allows a user-configured API host', () => {
    expect(
      electronGuard.evaluateProxyRequest({
        origin: 'file://',
        method: 'POST',
        hostname: '127.0.0.1',
        pathname: '/v1/chat/completions',
        protocol: 'http:',
      }).error,
    ).toBe('Forbidden private address')

    expect(
      electronGuard.evaluateDesktopFetchRequest({
        origin: 'file://',
        method: 'POST',
        hostname: 'llm.partner.example',
        pathname: '/v1/chat/completions',
        protocol: 'https:',
        extraAllowedHosts: ['llm.partner.example'],
      }),
    ).toEqual({ ok: true })
  })
})
