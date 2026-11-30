import { strFromU8, unzipSync } from 'fflate'

const MAX_XLSX_ENTRIES = 512
const MAX_XLSX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
const MAX_ROWS = 200_000
const MAX_COLS = 256

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
}

function resolveRelativePath(baseDir: string, target: string): string {
  const cleaned = target.replace(/\\/g, '/')
  if (cleaned.startsWith('/')) return normalizeZipPath(cleaned)
  const parts = (baseDir ? `${baseDir}/${cleaned}` : cleaned).split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return resolved.join('/').toLowerCase()
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&#x([0-9a-fA-F]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function getXmlAttr(attrs: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)(?:[A-Za-z_][\\w.-]*:)?${escapeRegExp(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
  const match = attrs.match(pattern)
  if (!match) return undefined
  return decodeXmlEntities(match[1] ?? match[2] ?? '')
}

function getXmlExactAttr(attrs: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
  const match = attrs.match(pattern)
  if (!match) return undefined
  return decodeXmlEntities(match[1] ?? match[2] ?? '')
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = []
  const siRegex = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1].replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/g, '')
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
    let value = ''
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRegex.exec(inner)) !== null) {
      value += decodeXmlEntities(tMatch[1])
    }
    strings.push(value)
  }
  return strings
}

function isBuiltInDateFormat(numFmtId: number): boolean {
  return (
    (numFmtId >= 14 && numFmtId <= 22) ||
    (numFmtId >= 27 && numFmtId <= 36) ||
    (numFmtId >= 45 && numFmtId <= 47) ||
    (numFmtId >= 50 && numFmtId <= 58) ||
    (numFmtId >= 71 && numFmtId <= 81)
  )
}

function isDateFormatCode(formatCode: string): boolean {
  const cleaned = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
  return /[ymdhs]/i.test(cleaned)
}

function parseDateStyleIndices(stylesXml: string): Set<number> {
  const customFormats = new Map<number, string>()
  const numFmtRegex = /<numFmt\b([^>]*?)\/?>/g
  let numFmtMatch: RegExpExecArray | null
  while ((numFmtMatch = numFmtRegex.exec(stylesXml)) !== null) {
    const idAttr = getXmlExactAttr(numFmtMatch[1], 'numFmtId')
    const codeAttr = getXmlExactAttr(numFmtMatch[1], 'formatCode')
    if (idAttr && codeAttr !== undefined) {
      const id = Number(idAttr)
      if (Number.isInteger(id)) customFormats.set(id, codeAttr)
    }
  }

  const dateStyles = new Set<number>()
  const cellXfsMatch = stylesXml.match(/<cellXfs(?:\s[^>]*)?>([\s\S]*?)<\/cellXfs>/)
  if (!cellXfsMatch) return dateStyles

  const xfRegex = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g
  let index = 0
  let xfMatch: RegExpExecArray | null
  while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const numFmtIdAttr = getXmlExactAttr(xfMatch[1], 'numFmtId')
    const numFmtId = numFmtIdAttr ? Number(numFmtIdAttr) : Number.NaN
    if (Number.isInteger(numFmtId)) {
      const customCode = customFormats.get(numFmtId)
      if (isBuiltInDateFormat(numFmtId) || (customCode !== undefined && isDateFormatCode(customCode))) {
        dateStyles.add(index)
      }
    }
    index += 1
  }
  return dateStyles
}

function parseColumnIndex(ref: string): number {
  const match = ref.match(/^([A-Za-z]+)\d+$/)
  if (!match) return -1
  let col = 0
  const letters = match[1].toUpperCase()
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return col - 1
}

function excelSerialToDate(serial: number, date1904: boolean): Date {
  const baseMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
  const adjustedSerial = !date1904 && serial > 60 ? serial - 1 : serial
  return new Date(baseMs + Math.round(adjustedSerial * 86_400_000))
}

function resolveFirstWorksheetPath(files: Map<string, Uint8Array>): { sheetPath: string; date1904: boolean } {
  const workbookBytes = files.get('xl/workbook.xml')
  const workbookXml = workbookBytes ? strFromU8(workbookBytes) : ''
  const prMatch = workbookXml.match(/<workbookPr\b([^>]*?)\/?>/)
  const date1904Attr = prMatch ? getXmlExactAttr(prMatch[1], 'date1904') : undefined
  const date1904 = date1904Attr === '1' || date1904Attr?.toLowerCase() === 'true'

  const sheetMatch = workbookXml.match(/<sheet\b([^>]*?)\/?>/)
  const relId = sheetMatch ? getXmlAttr(sheetMatch[1], 'id') : undefined

  const relsBytes = files.get('xl/_rels/workbook.xml.rels')
  if (relsBytes && relId) {
    const relsXml = strFromU8(relsBytes)
    const relRegex = /<Relationship\b([^>]*?)\/?>/g
    let relMatch: RegExpExecArray | null
    while ((relMatch = relRegex.exec(relsXml)) !== null) {
      if (getXmlExactAttr(relMatch[1], 'Id') === relId) {
        const target = getXmlExactAttr(relMatch[1], 'Target')
        if (target) {
          return { sheetPath: resolveRelativePath('xl', target), date1904 }
        }
      }
    }
  }

  return { sheetPath: 'xl/worksheets/sheet1.xml', date1904 }
}

function extractInlineString(cellBody: string): string {
  const isMatch = cellBody.match(/<is(?:\s[^>]*)?>([\s\S]*?)<\/is>/)
  if (!isMatch) return ''
  const cleaned = isMatch[1].replace(/<rPh(?:\s[^>]*)?>[\s\S]*?<\/rPh>/g, '')
  const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
  let value = ''
  let tMatch: RegExpExecArray | null
  while ((tMatch = tRegex.exec(cleaned)) !== null) {
    value += decodeXmlEntities(tMatch[1])
  }
  return value
}

function extractRawValue(cellBody: string): string {
  const vMatch = cellBody.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)
  return vMatch ? decodeXmlEntities(vMatch[1]) : ''
}

export function readFirstWorksheetRows(buffer: ArrayBuffer): unknown[][] {
  let entryCount = 0
  let declaredBytes = 0
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(new Uint8Array(buffer), {
      filter(file) {
        entryCount += 1
        declaredBytes += file.originalSize || 0
        if (entryCount > MAX_XLSX_ENTRIES || declaredBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
          throw new Error('XLSX 文件过大或包含异常压缩结构')
        }
        return true
      },
    })
  } catch (error) {
    if (error instanceof Error && error.message.includes('XLSX 文件过大')) throw error
    throw new Error('无法解析 XLSX 压缩包，请确认文件未损坏')
  }

  let actualBytes = 0
  const files = new Map<string, Uint8Array>()
  for (const [name, bytes] of Object.entries(unzipped)) {
    actualBytes += bytes.byteLength
    if (actualBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new Error('XLSX 文件过大或包含异常压缩结构')
    }
    files.set(normalizeZipPath(name), bytes)
  }

  const { sheetPath, date1904 } = resolveFirstWorksheetPath(files)
  const sheetBytes = files.get(sheetPath)
  if (!sheetBytes) {
    throw new Error('XLSX 文件没有可读取的工作表')
  }

  const sharedStringsBytes = files.get('xl/sharedstrings.xml')
  const sharedStrings = sharedStringsBytes ? parseSharedStrings(strFromU8(sharedStringsBytes)) : []
  const stylesBytes = files.get('xl/styles.xml')
  const dateStyleIndices = stylesBytes ? parseDateStyleIndices(strFromU8(stylesBytes)) : new Set<number>()

  const sheetXml = strFromU8(sheetBytes)
  const sheetDataMatch = sheetXml.match(/<sheetData(?:\s[^>]*)?>([\s\S]*?)<\/sheetData>/)
  if (!sheetDataMatch) return []

  const rows: unknown[][] = []
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  let parsedRows = 0
  while ((rowMatch = rowRegex.exec(sheetDataMatch[1])) !== null) {
    if (++parsedRows > MAX_ROWS) break
    const rowBody = rowMatch[1]
    const rowValues: unknown[] = []
    let nextCol = 0
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1]
      const body = cellMatch[2] ?? ''
      const refAttr = getXmlExactAttr(attrs, 'r')
      const colIndex = refAttr ? parseColumnIndex(refAttr) : nextCol
      const col = colIndex >= 0 ? colIndex : nextCol
      nextCol = col + 1
      if (col >= MAX_COLS) continue

      const type = getXmlExactAttr(attrs, 't') ?? 'n'
      const styleAttr = getXmlExactAttr(attrs, 's')
      const styleIndex = styleAttr ? Number(styleAttr) : Number.NaN

      let cellValue: unknown = ''
      if (type === 'inlineStr') {
        cellValue = extractInlineString(body)
      } else {
        const raw = extractRawValue(body)
        if (type === 's') {
          const ssIndex = Number(raw)
          cellValue = Number.isInteger(ssIndex) && ssIndex >= 0 ? (sharedStrings[ssIndex] ?? '') : ''
        } else if (type === 'b') {
          cellValue = raw === '1' || raw.toLowerCase() === 'true' ? 'TRUE' : 'FALSE'
        } else if (type === 'str' || type === 'e') {
          cellValue = raw
        } else if (type === 'd') {
          const parsedDate = new Date(raw)
          cellValue = Number.isNaN(parsedDate.getTime()) ? raw : parsedDate
        } else if (raw !== '' && Number.isInteger(styleIndex) && dateStyleIndices.has(styleIndex)) {
          const numeric = Number(raw)
          cellValue = Number.isFinite(numeric) ? excelSerialToDate(numeric, date1904) : raw
        } else {
          cellValue = raw
        }
      }

      while (rowValues.length < col) rowValues.push('')
      rowValues[col] = cellValue
    }

    if (rowValues.some((value) => (value instanceof Date ? true : String(value ?? '').trim().length > 0))) {
      rows.push(rowValues)
    }
  }

  return rows
}
