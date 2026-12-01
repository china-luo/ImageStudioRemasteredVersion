import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate'
import type { GenerationProject, TaskRecord } from '../types'
import { dataUrlToBytes } from './backupCodec'
import { ensureImageCached } from './imageCache'
import { projectFinalEntries } from './generationProjects'
import { findAPlusModuleSpec } from './listingPlanner'
import { renderPlatformSpecImageBytes } from './productImageCheck'

const DOWNLOAD_URL_REVOKE_DELAY_MS = 60_000
const APLUS_MAX_UPLOAD_BYTES = 2 * 1024 * 1024
const LISTING_MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const TIKTOK_MAX_UPLOAD_BYTES = 5 * 1024 * 1024

export type ProjectExportMode = 'original' | 'platform-ready' | 'both'

export interface PlatformExportSpec {
  width: number
  height: number
  maxBytes: number
  label: string
}

export interface ProjectArchiveOptions {
  mode?: ProjectExportMode
  renderPlatformImage?: typeof renderPlatformSpecImageBytes
}

export function exportName(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 80) || 'project'
  )
}

export function getPlatformExportSpecForTask(task: TaskRecord, project?: GenerationProject): PlatformExportSpec | null {
  const workflow = task.category?.workflow
  const slot = task.category?.amazonSlot
  if (workflow === 'amazon-aplus') {
    const plan = slot ? project?.workspace.aPlusPlans.find((item) => item.slot === slot) : undefined
    const sizeMatch = plan?.uploadSize.match(/^(\d+)x(\d+)$/)
    if (sizeMatch) {
      return {
        width: Number(sizeMatch[1]),
        height: Number(sizeMatch[2]),
        maxBytes: APLUS_MAX_UPLOAD_BYTES,
        label: 'A+',
      }
    }
    const spec = slot ? findAPlusModuleSpec(slot) : undefined
    if (spec) {
      return {
        width: spec.uploadWidth,
        height: spec.uploadHeight,
        maxBytes: APLUS_MAX_UPLOAD_BYTES,
        label: 'A+',
      }
    }
    return { width: 970, height: 600, maxBytes: APLUS_MAX_UPLOAD_BYTES, label: 'A+' }
  }
  if (workflow === 'amazon-listing') {
    return { width: 2000, height: 2000, maxBytes: LISTING_MAX_UPLOAD_BYTES, label: 'Amazon' }
  }
  if (workflow === 'tiktok-main') {
    return { width: 1200, height: 1200, maxBytes: TIKTOK_MAX_UPLOAD_BYTES, label: 'TikTok' }
  }
  if (workflow === 'tiktok-detail') {
    return { width: 1200, height: 1600, maxBytes: TIKTOK_MAX_UPLOAD_BYTES, label: 'TikTok' }
  }
  return null
}

function mergeChunks(chunks: Uint8Array[]): Uint8Array {
  const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const merged = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

function getArchiveFileName(projectName: string, mode: ProjectExportMode) {
  const base = exportName(projectName)
  if (mode === 'both') return `${base}_平台规范包.zip`
  if (mode === 'platform-ready') return `${base}_平台直传图.zip`
  return `${base}_定稿.zip`
}

async function buildProjectArchiveStream(
  project: GenerationProject,
  tasks: TaskRecord[],
  readImage = ensureImageCached,
  options: ProjectArchiveOptions = {},
) {
  const mode = options.mode ?? 'original'
  const renderPlatformImage = options.renderPlatformImage ?? renderPlatformSpecImageBytes
  const entries = projectFinalEntries(project, tasks)
  if (!entries.length) throw new Error('请先为图片位选择定稿。')

  const chunks: Uint8Array[] = []
  let zipError: Error | null = null
  const zip = new Zip((err, chunk) => {
    if (err) {
      zipError = err
      return
    }
    if (chunk.length > 0) chunks.push(chunk)
  })

  const pushStored = (filePath: string, bytes: Uint8Array) => {
    const passEntry = new ZipPassThrough(filePath)
    zip.add(passEntry)
    passEntry.push(bytes, true)
    if (zipError) throw zipError
  }

  const manifest: Array<{
    file: string
    platformFile?: string
    platformSize?: string
    slotId: string
    taskId: string
    imageId: string
  }> = []

  for (const [index, entry] of entries.entries()) {
    const dataUrl = await readImage(entry.imageId)
    if (!dataUrl)
      throw new Error(`图片位 ${entry.task.category?.amazonSlot ?? index + 1} 的定稿图片已丢失，请重新生成。`)
    const { ext, bytes } = dataUrlToBytes(dataUrl)
    const baseName = `${String(index + 1).padStart(2, '0')}_${exportName(entry.task.category?.workflow ?? 'image')}_${exportName(entry.task.category?.amazonSlot ?? 'image')}`
    const originalFile = mode === 'both' ? `originals/${baseName}.${ext}` : `${baseName}.${ext}`

    if (mode === 'original' || mode === 'both') {
      pushStored(originalFile, bytes)
    }

    let platformFile: string | undefined
    let platformSize: string | undefined
    if (mode === 'platform-ready' || mode === 'both') {
      const spec = getPlatformExportSpecForTask(entry.task, project)
      if (spec) {
        const rendered = await renderPlatformImage(dataUrl, spec)
        platformSize = `${rendered.width}x${rendered.height}`
        platformFile =
          mode === 'both'
            ? `platform-ready/${baseName}_${platformSize}.${rendered.ext}`
            : `${baseName}_${platformSize}.${rendered.ext}`
        pushStored(platformFile, rendered.bytes)
      } else if (mode === 'platform-ready') {
        pushStored(originalFile, bytes)
      }
    }

    manifest.push({
      file: mode === 'platform-ready' ? (platformFile ?? originalFile) : originalFile,
      ...(mode === 'both' && platformFile ? { platformFile, platformSize } : {}),
      slotId: entry.slotId,
      taskId: entry.task.id,
      imageId: entry.imageId,
    })
  }

  const manifestEntry = new ZipDeflate('manifest.json', { level: 6 })
  zip.add(manifestEntry)
  manifestEntry.push(
    strToU8(
      JSON.stringify(
        {
          projectId: project.id,
          projectName: project.name,
          exportMode: mode,
          exportedAt: new Date().toISOString(),
          images: manifest,
        },
        null,
        2,
      ),
    ),
    true,
  )
  zip.end()
  if (zipError) throw zipError

  return { fileName: getArchiveFileName(project.name, mode), chunks, count: entries.length }
}

export async function buildProjectArchive(
  project: GenerationProject,
  tasks: TaskRecord[],
  readImage = ensureImageCached,
  options: ProjectArchiveOptions = {},
) {
  const streamed = await buildProjectArchiveStream(project, tasks, readImage, options)
  return {
    fileName: streamed.fileName,
    bytes: mergeChunks(streamed.chunks),
    count: streamed.count,
  }
}

export async function downloadProjectFinals(
  project: GenerationProject,
  tasks: TaskRecord[],
  options: ProjectArchiveOptions = {},
) {
  const archive = await buildProjectArchiveStream(project, tasks, ensureImageCached, options)
  const url = URL.createObjectURL(new Blob(archive.chunks as BlobPart[], { type: 'application/zip' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = archive.fileName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_REVOKE_DELAY_MS)
  return archive.count
}
