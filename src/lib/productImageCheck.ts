import type { TaskWorkflow } from '../types'
import { findAPlusModuleSpec, isAmazonListingMainSlot, isCommerceMainSlot } from './listingPlanner'

export type ComplianceBadgeStatus = 'pass' | 'warning' | 'error'

export interface BorderWhitenessResult {
  whiteRatio: number
  avgLuminance: number
  isPureWhite: boolean
  status: 'pass' | 'near-white' | 'non-white'
}

export interface ProductImageComplianceReport {
  width: number
  height: number
  resolutionStatus: ComplianceBadgeStatus
  resolutionLabel: string
  whiteBackgroundStatus?: ComplianceBadgeStatus
  whiteBackgroundLabel?: string
  canPurifyWhite: boolean
}

export interface PurifyWhiteBackgroundOptions {
  /** Minimum R/G/B value to treat a perimeter pixel as off-white background (default 226). */
  minChannel?: number
  /** Maximum channel spread (max(R,G,B) - min(R,G,B)) for near-neutral off-white background (default 28). */
  maxChroma?: number
}

export interface PlatformImageRenderSpec {
  width: number
  height: number
  maxBytes?: number
}

const DEFAULT_MAX_EXPORT_BYTES = 2 * 1024 * 1024

export function isPureWhiteMainTarget(workflow?: TaskWorkflow, slot?: string): boolean {
  return (
    (workflow === 'amazon-listing' && isAmazonListingMainSlot(slot)) ||
    (workflow === 'tiktok-main' && isCommerceMainSlot('tiktok', slot))
  )
}

export function analyzeBorderWhiteness(rgba: Uint8ClampedArray, width: number, height: number): BorderWhitenessResult {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { whiteRatio: 0, avgLuminance: 0, isPureWhite: false, status: 'non-white' }
  }

  const band = Math.max(2, Math.min(24, Math.round(Math.min(width, height) * 0.03)))
  let total = 0
  let pureWhiteCount = 0
  let nearWhiteCount = 0
  let lumSum = 0

  for (let y = 0; y < height; y++) {
    const isTopOrBottom = y < band || y >= height - band
    for (let x = 0; x < width; x++) {
      if (!isTopOrBottom && x >= band && x < width - band) continue
      const idx = (y * width + x) * 4
      const r = rgba[idx]!
      const g = rgba[idx + 1]!
      const b = rgba[idx + 2]!
      const a = rgba[idx + 3]!
      total++
      if (a < 16) continue
      const lum = (r + g + b) / 3
      lumSum += lum
      if (r >= 248 && g >= 248 && b >= 248 && a >= 250) {
        pureWhiteCount++
      }
      if (Math.min(r, g, b) >= 226 && Math.max(r, g, b) - Math.min(r, g, b) <= 28 && a >= 240) {
        nearWhiteCount++
      }
    }
  }

  if (total === 0) {
    return { whiteRatio: 0, avgLuminance: 0, isPureWhite: false, status: 'non-white' }
  }

  const whiteRatio = pureWhiteCount / total
  const nearWhiteRatio = nearWhiteCount / total
  const avgLuminance = lumSum / total
  const isPureWhite = whiteRatio >= 0.92 && avgLuminance >= 250
  const status = isPureWhite
    ? 'pass'
    : nearWhiteRatio >= 0.7 || (avgLuminance >= 225 && whiteRatio >= 0.4)
      ? 'near-white'
      : 'non-white'

  return {
    whiteRatio,
    avgLuminance,
    isPureWhite,
    status,
  }
}

export function evaluateProductImageCompliance(input: {
  width: number
  height: number
  workflow?: TaskWorkflow
  slot?: string
  borderAnalysis?: BorderWhitenessResult | null
}): ProductImageComplianceReport {
  const { width, height, workflow, slot, borderAnalysis } = input
  const maxEdge = Math.max(width, height)

  let resolutionStatus: ComplianceBadgeStatus = 'pass'
  let resolutionLabel = `${width}×${height}`

  if (workflow === 'amazon-aplus') {
    const spec = slot ? findAPlusModuleSpec(slot) : undefined
    const minWidth = spec?.uploadWidth ?? 600
    const minHeight = spec?.uploadHeight ?? 300
    if (width >= minWidth && height >= minHeight) {
      resolutionStatus = 'pass'
      resolutionLabel = `${width}×${height} · A+达标`
    } else {
      resolutionStatus = 'warning'
      resolutionLabel = `${width}×${height} · 低于建议 ${minWidth}×${minHeight}`
    }
  } else if (workflow === 'tiktok-detail') {
    if (maxEdge >= 1200) {
      resolutionStatus = 'pass'
      resolutionLabel = `${width}×${height} · 高清达标`
    } else {
      resolutionStatus = 'warning'
      resolutionLabel = `${width}×${height} · 建议 ≥1200px`
    }
  } else if (maxEdge >= 1600) {
    resolutionStatus = 'pass'
    resolutionLabel = `${width}×${height} · 放大镜合规`
  } else if (maxEdge >= 1000) {
    resolutionStatus = 'warning'
    resolutionLabel = `${width}×${height} · 未达1600px放大镜线`
  } else {
    resolutionStatus = 'error'
    resolutionLabel = `${width}×${height} · 分辨率偏低`
  }

  if (!isPureWhiteMainTarget(workflow, slot) || !borderAnalysis) {
    return {
      width,
      height,
      resolutionStatus,
      resolutionLabel,
      canPurifyWhite: false,
    }
  }

  if (borderAnalysis.status === 'pass') {
    return {
      width,
      height,
      resolutionStatus,
      resolutionLabel,
      whiteBackgroundStatus: 'pass',
      whiteBackgroundLabel: '纯白底 ✓',
      canPurifyWhite: false,
    }
  }

  if (borderAnalysis.status === 'near-white') {
    return {
      width,
      height,
      resolutionStatus,
      resolutionLabel,
      whiteBackgroundStatus: 'warning',
      whiteBackgroundLabel: `底色偏灰 (${Math.round(borderAnalysis.avgLuminance)})`,
      canPurifyWhite: true,
    }
  }

  return {
    width,
    height,
    resolutionStatus,
    resolutionLabel,
    whiteBackgroundStatus: 'error',
    whiteBackgroundLabel: '背景非纯白',
    canPurifyWhite: true,
  }
}

/**
 * Purifies edge-connected near-white/gray background pixels to pure RGB(255,255,255)
 * using perimeter-seeded BFS flood-fill so interior white areas inside the product are untouched.
 */
export function purifyWhiteBackgroundPixels(
  sourceRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: PurifyWhiteBackgroundOptions = {},
): { rgba: Uint8ClampedArray; modifiedPixels: number } {
  const rgba = new Uint8ClampedArray(sourceRgba)
  const totalPixels = width * height
  if (width <= 0 || height <= 0 || rgba.length < totalPixels * 4) {
    return { rgba, modifiedPixels: 0 }
  }

  const minChannel = options.minChannel ?? 226
  const maxChroma = options.maxChroma ?? 28
  const visited = new Uint8Array(totalPixels)
  const queue = new Int32Array(totalPixels)
  let head = 0
  let tail = 0

  const isBackgroundCandidate = (pixelIndex: number) => {
    const offset = pixelIndex * 4
    const a = rgba[offset + 3]!
    if (a < 16) return true
    const r = rgba[offset]!
    const g = rgba[offset + 1]!
    const b = rgba[offset + 2]!
    const min = Math.min(r, g, b)
    const max = Math.max(r, g, b)
    return min >= minChannel && max - min <= maxChroma
  }

  const enqueueIfCandidate = (pixelIndex: number) => {
    if (visited[pixelIndex] || !isBackgroundCandidate(pixelIndex)) return
    visited[pixelIndex] = 1
    queue[tail++] = pixelIndex
  }

  for (let x = 0; x < width; x++) {
    enqueueIfCandidate(x)
    if (height > 1) enqueueIfCandidate((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    enqueueIfCandidate(y * width)
    if (width > 1) enqueueIfCandidate(y * width + (width - 1))
  }

  while (head < tail) {
    const index = queue[head++]!
    const x = index % width
    const y = (index - x) / width
    if (x > 0) enqueueIfCandidate(index - 1)
    if (x + 1 < width) enqueueIfCandidate(index + 1)
    if (y > 0) enqueueIfCandidate(index - width)
    if (y + 1 < height) enqueueIfCandidate(index + width)
  }

  let modifiedPixels = 0
  for (let i = 0; i < tail; i++) {
    const index = queue[i]!
    const offset = index * 4
    if (rgba[offset] !== 255 || rgba[offset + 1] !== 255 || rgba[offset + 2] !== 255 || rgba[offset + 3] !== 255) {
      rgba[offset] = 255
      rgba[offset + 1] = 255
      rgba[offset + 2] = 255
      rgba[offset + 3] = 255
      modifiedPixels++
    }
  }

  // Soft 1-pixel fringe feathering for anti-aliased bright edge pixels directly touching background.
  const fringeOffsets = [-1, 1, -width, width]
  for (let i = 0; i < tail; i++) {
    const index = queue[i]!
    const x = index % width
    const y = (index - x) / width
    for (const delta of fringeOffsets) {
      if (delta === -1 && x === 0) continue
      if (delta === 1 && x + 1 >= width) continue
      if (delta === -width && y === 0) continue
      if (delta === width && y + 1 >= height) continue
      const neighbor = index + delta
      if (visited[neighbor]) continue
      const offset = neighbor * 4
      const r = rgba[offset]!
      const g = rgba[offset + 1]!
      const b = rgba[offset + 2]!
      const min = Math.min(r, g, b)
      const max = Math.max(r, g, b)
      if (min >= 205 && max - min <= maxChroma + 8) {
        rgba[offset] = Math.round((r + 255) / 2)
        rgba[offset + 1] = Math.round((g + 255) / 2)
        rgba[offset + 2] = Math.round((b + 255) / 2)
        rgba[offset + 3] = 255
        modifiedPixels++
      }
    }
  }

  return { rgba, modifiedPixels }
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片读取失败'))
    image.src = dataUrl
  })
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality)
  })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('图片编码失败'))
    reader.readAsDataURL(blob)
  })
}

export async function inspectProductImageDataUrl(
  dataUrl: string,
  meta: { workflow?: TaskWorkflow; slot?: string },
): Promise<ProductImageComplianceReport> {
  const image = await loadImageElement(dataUrl)
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (width <= 0 || height <= 0) throw new Error('图片尺寸无效')

  let borderAnalysis: BorderWhitenessResult | null = null
  if (isPureWhiteMainTarget(meta.workflow, meta.slot)) {
    const scale = Math.min(1, 512 / Math.max(width, height))
    const sampleWidth = Math.max(8, Math.round(width * scale))
    const sampleHeight = Math.max(8, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = sampleWidth
    canvas.height = sampleHeight
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      ctx.drawImage(image, 0, 0, sampleWidth, sampleHeight)
      const data = ctx.getImageData(0, 0, sampleWidth, sampleHeight)
      borderAnalysis = analyzeBorderWhiteness(data.data, sampleWidth, sampleHeight)
    }
  }

  return evaluateProductImageCompliance({
    width,
    height,
    workflow: meta.workflow,
    slot: meta.slot,
    borderAnalysis,
  })
}

export async function purifyWhiteBackgroundDataUrl(
  dataUrl: string,
  options?: PurifyWhiteBackgroundOptions,
): Promise<{ dataUrl: string; modifiedPixels: number }> {
  const image = await loadImageElement(dataUrl)
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (width <= 0 || height <= 0) throw new Error('图片尺寸无效')

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 图像处理')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, 0, width, height)

  const frame = ctx.getImageData(0, 0, width, height)
  const purified = purifyWhiteBackgroundPixels(frame.data, width, height, options)
  ctx.putImageData(new ImageData(new Uint8ClampedArray(purified.rgba), width, height), 0, 0)

  const outputType = /^data:image\/jpeg/i.test(dataUrl) ? 'image/jpeg' : 'image/png'
  const blob = await canvasToBlob(canvas, outputType, outputType === 'image/jpeg' ? 0.96 : undefined)
  if (!blob) throw new Error('白底提纯编码失败')
  return {
    dataUrl: await blobToDataUrl(blob),
    modifiedPixels: purified.modifiedPixels,
  }
}

export async function renderPlatformSpecImageBytes(
  dataUrl: string,
  spec: PlatformImageRenderSpec,
): Promise<{ bytes: Uint8Array; ext: 'jpg'; width: number; height: number }> {
  const image = await loadImageElement(dataUrl)
  const srcWidth = image.naturalWidth
  const srcHeight = image.naturalHeight
  if (srcWidth <= 0 || srcHeight <= 0) throw new Error('图片尺寸无效')

  const canvas = document.createElement('canvas')
  canvas.width = spec.width
  canvas.height = spec.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 图片导出')

  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, spec.width, spec.height)

  const srcRatio = srcWidth / srcHeight
  const dstRatio = spec.width / spec.height
  // Cover-crop only when aspect ratio closely matches (< 8%); otherwise contain inside white padding so no content clips.
  const useCover = Math.abs(srcRatio / dstRatio - 1) <= 0.08
  const scale = useCover
    ? Math.max(spec.width / srcWidth, spec.height / srcHeight)
    : Math.min(spec.width / srcWidth, spec.height / srcHeight)
  const drawWidth = Math.round(srcWidth * scale)
  const drawHeight = Math.round(srcHeight * scale)
  const drawX = Math.round((spec.width - drawWidth) / 2)
  const drawY = Math.round((spec.height - drawHeight) / 2)
  ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight)

  const maxBytes = spec.maxBytes ?? DEFAULT_MAX_EXPORT_BYTES
  const qualities = [0.92, 0.86, 0.8, 0.72, 0.64]
  let selectedBytes: Uint8Array | null = null

  for (const quality of qualities) {
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality)
    if (!blob) continue
    const bytes = new Uint8Array(await blob.arrayBuffer())
    selectedBytes = bytes
    if (bytes.byteLength <= maxBytes) break
  }

  if (!selectedBytes) throw new Error('平台规范图片导出失败')
  return {
    bytes: selectedBytes,
    ext: 'jpg',
    width: spec.width,
    height: spec.height,
  }
}
