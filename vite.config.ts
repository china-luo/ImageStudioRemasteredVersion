import type { Plugin, ViteDevServer, PreviewServer } from 'vite'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'fs'
import { createHash } from 'node:crypto'
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import {
  type DevProxyConfig,
  LOCAL_DYNAMIC_PROXY_TARGET,
  LOCAL_PROXY_CONFIG_PATH,
  normalizeDevProxyConfig,
  resolveDevProxyRequestTarget,
} from './src/lib/devProxy'
import { ALLOWED_HOSTS_HEADER, evaluateProxyRequest, isBlockedIpAddress } from './src/lib/networkGuard'

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'))
process.env.VITE_APP_VERSION = process.env.VITE_APP_VERSION || pkg.version
const shutdownPath = '/__amazon-image-studio/stop'

function loadDevProxyConfig() {
  try {
    return normalizeDevProxyConfig(JSON.parse(readFileSync('./dev-proxy.config.json', 'utf-8')) as unknown)
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code === 'ENOENT') return null
    throw error
  }
}

function createDefaultLocalProxyConfig() {
  return normalizeDevProxyConfig({
    enabled: true,
    prefix: '/api-proxy',
    target: LOCAL_DYNAMIC_PROXY_TARGET,
    changeOrigin: true,
    secure: true,
  })
}

function isLocalRequest(remoteAddress?: string | null) {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1'
}

function localShutdownPlugin(): Plugin {
  let server: ViteDevServer | null = null

  return {
    name: 'amazon-image-studio-local-shutdown',
    configureServer(viteServer) {
      server = viteServer
      viteServer.middlewares.use(shutdownPath, (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }))
          return
        }

        if (!isLocalRequest(req.socket.remoteAddress)) {
          res.statusCode = 403
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, error: 'Local requests only' }))
          return
        }

        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true }))

        setTimeout(() => {
          const httpServer = server?.httpServer
          if (httpServer?.listening) {
            httpServer.close(() => process.exit(0))
            setTimeout(() => process.exit(0), 1000).unref()
          } else {
            process.exit(0)
          }
        }, 100)
      })
    },
  }
}

function writeProxyError(res: http.ServerResponse, status: number, message: string) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ error: { message } }))
}

function readExtraAllowedHosts(req: http.IncomingMessage, configured: string[] = []): string[] {
  const header = req.headers[ALLOWED_HOSTS_HEADER]
  const fromHeader =
    typeof header === 'string'
      ? header.split(',')
      : Array.isArray(header)
        ? header.flatMap((value) => String(value).split(','))
        : []
  return [...configured, ...fromHeader.map((item) => item.trim()).filter(Boolean)]
}

export interface DynamicApiProxyOptions {
  lookupHost?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
}

export function dynamicApiProxyPlugin(proxyConfig: DevProxyConfig, options: DynamicApiProxyOptions = {}): Plugin {
  const lookupHost = options.lookupHost ?? ((hostname) => dns.promises.lookup(hostname, { all: true }))
  const configureServer = (viteServer: ViteDevServer | PreviewServer) => {
    viteServer.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] === LOCAL_PROXY_CONFIG_PATH) {
        if (!isLocalRequest(req.socket.remoteAddress)) {
          writeProxyError(res, 403, 'Local API proxy requests only')
          return
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(proxyConfig))
        return
      }
      const target = resolveDevProxyRequestTarget(req.url ?? '/', proxyConfig)
      if (!target) {
        next()
        return
      }
      if (!isLocalRequest(req.socket.remoteAddress)) {
        writeProxyError(res, 403, 'Local API proxy requests only')
        return
      }
      const guard = evaluateProxyRequest({
        // Browsers omit Origin on same-origin GET requests. The local-only
        // listener and host-derived origin keep this compatible without
        // weakening cross-origin requests.
        origin:
          typeof req.headers.origin === 'string'
            ? req.headers.origin
            : typeof req.headers.host === 'string'
              ? `http://${req.headers.host}`
              : null,
        method: req.method,
        hostname: target.url.hostname,
        pathname: target.url.pathname,
        protocol: target.url.protocol,
        extraAllowedHosts: readExtraAllowedHosts(req, proxyConfig.allowedHosts),
      })
      if (!guard.ok) {
        writeProxyError(res, guard.status ?? 403, guard.error ?? 'Forbidden proxy request')
        return
      }

      req.pause()
      void lookupHost(target.url.hostname).then(
        (resolved) => {
          const addresses = Array.isArray(resolved) ? resolved : [resolved]
          if (!addresses.length || addresses.some((item) => !item?.address || isBlockedIpAddress(item.address))) {
            writeProxyError(res, 403, 'Forbidden private address')
            return
          }
          if (req.destroyed || res.writableEnded) return

          const pinned = addresses[0]
          const headers = { ...req.headers }
          if (proxyConfig.changeOrigin) headers.host = target.url.host

          const transport = target.url.protocol === 'https:' ? https : http
          const pinnedLookup = (
            _hostname: string,
            opts: unknown,
            cb?: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void,
          ) => {
            if (typeof opts === 'function') {
              ;(opts as (err: null, address: string, family: number) => void)(null, pinned.address, pinned.family)
              return
            }
            if (opts && typeof opts === 'object' && 'all' in opts && (opts as { all?: boolean }).all) {
              cb?.(null, [{ address: pinned.address, family: pinned.family }])
              return
            }
            cb?.(null, pinned.address, pinned.family)
          }
          const proxyRequest = transport.request(
            target.url,
            {
              method: req.method,
              headers,
              lookup: pinnedLookup as never,
              ...(target.url.protocol === 'https:'
                ? { rejectUnauthorized: proxyConfig.secure, servername: target.url.hostname }
                : {}),
            },
            (proxyResponse) => {
              res.writeHead(proxyResponse.statusCode ?? 502, proxyResponse.headers)
              proxyResponse.pipe(res)
            },
          )

          proxyRequest.on('error', (error) => {
            if (res.headersSent) {
              res.destroy(error)
              return
            }
            res.statusCode = 502
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ error: { message: `API proxy request failed: ${error.message}` } }))
          })
          req.on('aborted', () => proxyRequest.destroy())
          req.resume()
          req.pipe(proxyRequest)
        },
        (error: unknown) => {
          if (res.headersSent || res.writableEnded) return
          const message = error instanceof Error ? error.message : String(error)
          writeProxyError(res, 502, `API proxy DNS lookup failed: ${message}`)
        },
      )
    })
  }
  return {
    name: 'amazon-image-studio-dynamic-api-proxy',
    configureServer,
    configurePreviewServer: configureServer,
  }
}

function serviceWorkerVersionPlugin(version: string): Plugin {
  return {
    name: 'amazon-image-studio-sw-version',
    apply: 'build',
    writeBundle(outputOptions, bundle) {
      const outDir = outputOptions.dir || 'dist'
      const swPath = path.join(outDir, 'sw.js')
      let swContent: string
      try {
        swContent = readFileSync(swPath, 'utf-8')
      } catch {
        return
      }
      const keys = Object.keys(bundle)
        .filter((key) => key !== 'sw.js')
        .sort()
      const hash = createHash('sha256').update(keys.join('\n')).digest('hex').slice(0, 8)
      const updated = swContent.replace(
        /const CACHE_NAME = ['"]amazon-image-studio-[^'"]+['"]/,
        `const CACHE_NAME = 'amazon-image-studio-v${version}-${hash}'`,
      )
      if (updated !== swContent) {
        writeFileSync(swPath, updated, 'utf-8')
      }
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const devProxyConfig =
    command === 'serve' && mode !== 'test' ? (loadDevProxyConfig() ?? createDefaultLocalProxyConfig()) : null

  return {
    plugins: [
      react(),
      serviceWorkerVersionPlugin(pkg.version),
      ...(command === 'serve' ? [localShutdownPlugin()] : []),
      ...(devProxyConfig?.enabled ? [dynamicApiProxyPlugin(devProxyConfig)] : []),
    ],
    base: './',
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version),
      __DEV_PROXY_CONFIG__: JSON.stringify(devProxyConfig),
    },
    server: {
      host: true,
    },
    build: {
      chunkSizeWarningLimit: 500,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/')
            if (
              normalized.includes('/node_modules/react/') ||
              normalized.includes('/node_modules/react-dom/') ||
              normalized.includes('/node_modules/scheduler/') ||
              normalized.includes('/node_modules/zustand/')
            ) {
              return 'react-vendor'
            }
          },
        },
      },
    },
    test: {
      include: ['src/**/*.test.ts'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/.worktrees/**'],
      coverage: {
        provider: 'v8',
        include: ['src/lib/**/*.ts'],
        exclude: ['src/lib/**/*.test.ts', 'src/lib/contentEditableMentions.ts'],
        reporter: ['text', 'json-summary'],
        thresholds: {
          lines: 50,
          functions: 45,
          statements: 50,
        },
      },
    },
  }
})
