import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate'
import type { GenerationProject, TaskRecord } from '../types'
import { dataUrlToBytes } from './backupCodec'
import { ensureImageCached } from './imageCache'
import { projectFinalEntries } from './generationProjects'

const DOWNLOAD_URL_REVOKE_DELAY_MS = 60_000

export function exportName(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 80) || 'project'
  )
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

async function buildProjectArchiveStream(
  project: GenerationProject,
  tasks: TaskRecord[],
  readImage = ensureImageCached,
) {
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

  const manifest: Array<{ file: string; slotId: string; taskId: string; imageId: string }> = []
  for (const [index, entry] of entries.entries()) {
    const dataUrl = await readImage(entry.imageId)
    if (!dataUrl)
      throw new Error(`图片位 ${entry.task.category?.amazonSlot ?? index + 1} 的定稿图片已丢失，请重新生成。`)
    const { ext, bytes } = dataUrlToBytes(dataUrl)
    const file = `${String(index + 1).padStart(2, '0')}_${exportName(entry.task.category?.workflow ?? 'image')}_${exportName(entry.task.category?.amazonSlot ?? 'image')}.${ext}`
    const passEntry = new ZipPassThrough(file)
    zip.add(passEntry)
    passEntry.push(bytes, true)
    if (zipError) throw zipError
    manifest.push({ file, slotId: entry.slotId, taskId: entry.task.id, imageId: entry.imageId })
  }

  const manifestEntry = new ZipDeflate('manifest.json', { level: 6 })
  zip.add(manifestEntry)
  manifestEntry.push(
    strToU8(
      JSON.stringify(
        { projectId: project.id, projectName: project.name, exportedAt: new Date().toISOString(), images: manifest },
        null,
        2,
      ),
    ),
    true,
  )
  zip.end()
  if (zipError) throw zipError

  return { fileName: `${exportName(project.name)}_定稿.zip`, chunks, count: entries.length }
}

export async function buildProjectArchive(
  project: GenerationProject,
  tasks: TaskRecord[],
  readImage = ensureImageCached,
) {
  const streamed = await buildProjectArchiveStream(project, tasks, readImage)
  return {
    fileName: streamed.fileName,
    bytes: mergeChunks(streamed.chunks),
    count: streamed.count,
  }
}

export async function downloadProjectFinals(project: GenerationProject, tasks: TaskRecord[]) {
  const archive = await buildProjectArchiveStream(project, tasks)
  const url = URL.createObjectURL(new Blob(archive.chunks as BlobPart[], { type: 'application/zip' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = archive.fileName
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_REVOKE_DELAY_MS)
  return archive.count
}
