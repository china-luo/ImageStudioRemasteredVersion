import { afterEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { createLocalVocSummary, parseReviewsCsv, parseReviewsXlsx, renderVocDashboardHtml } from './vocAmazonReviewsApi'

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? char,
  )
}

function colLetters(index: number): string {
  let n = index + 1
  let result = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

function workbookBytes(rows: unknown[][]) {
  const sharedStrings: string[] = []
  const stringMap = new Map<string, number>()
  const intern = (text: string) => {
    const existing = stringMap.get(text)
    if (existing !== undefined) return existing
    const idx = sharedStrings.length
    sharedStrings.push(text)
    stringMap.set(text, idx)
    return idx
  }

  const rowXml = rows
    .map((row, rIdx) => {
      const cells = row
        .map((val, cIdx) => {
          const ref = `${colLetters(cIdx)}${rIdx + 1}`
          if (val instanceof Date) {
            const serial = (val.getTime() - Date.UTC(1899, 11, 31)) / 86_400_000
            const adjusted = serial >= 60 ? serial + 1 : serial
            return `<c r="${ref}" s="1"><v>${adjusted}</v></c>`
          }
          if (typeof val === 'number') {
            return `<c r="${ref}"><v>${val}</v></c>`
          }
          const idx = intern(String(val ?? ''))
          return `<c r="${ref}" t="s"><v>${idx}</v></c>`
        })
        .join('')
      return `<row r="${rIdx + 1}">${cells}</row>`
    })
    .join('')

  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Reviews" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    ),
    'xl/sharedStrings.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('')}</sst>`,
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
    ),
  }
  return zipSync(files).buffer as ArrayBuffer
}

describe('local VOC analysis', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('imports quoted CSV and discards rows with no valid review body', () => {
    const envelope = parseReviewsCsv(
      `title,rating,body,date
"Great, compact",5,"Works great, easy to use",2026-01-01
Bad,1,"Broke after two days and packaging was damaged",2026-01-02
Empty,5,,2026-01-03`,
      'paste',
    )
    expect(envelope.meta).toMatchObject({
      source: 'paste',
      rowsInFile: 3,
      rowsUsed: 2,
      rowsDropped: 1,
      columnsDetected: { body: 'body' },
    })
    expect(envelope.reviews[0]).toMatchObject({
      title: 'Great, compact',
      rating: 5,
      body: 'Works great, easy to use',
      date: '2026-01-01',
    })
    expect(() => parseReviewsCsv('title,rating,body\nToo short,1,x')).toThrow('没有可用的有效评论')
    expect(() => parseReviewsCsv('body\n"No closing quote')).toThrow('未闭合的引号')
  })

  it('accepts pasted Excel cells and uses the review body rather than the title or ID', () => {
    const envelope = parseReviewsCsv(
      'review_id\treview_title\tstar rating\treview_text\r\nID01\t满意\t5.0 out of 5 stars\t"做工不错\n外观好看"',
      'paste',
    )
    expect(envelope.reviews[0]).toMatchObject({ title: '满意', rating: 5, body: '做工不错\n外观好看' })
  })

  it('parses, analyzes, and exports XLSX without calling fetch', () => {
    const fetchMock = vi.fn(() => {
      throw new Error('网络不可用')
    })
    vi.stubGlobal('fetch', fetchMock)
    const envelope = parseReviewsXlsx(
      workbookBytes([
        ['标题', '评分', '内容', '日期'],
        ['Great', 5, 'Works great and feels sturdy', '2026-01-01'],
        ['Bad', 1, 'Broke quickly after delivery <example>', '2026-01-02'],
        ['Empty', 5, '', '2026-01-03'],
      ]),
    )
    expect(envelope.meta).toMatchObject({ source: 'xlsx', rowsUsed: 2, rowsDropped: 1 })
    expect(envelope.reviews[1]).toMatchObject({ title: 'Bad', rating: 1, date: '2026-01-02' })
    const summary = createLocalVocSummary(envelope)
    expect(summary.ratings).toEqual({ high: 1, medium: 0, low: 1, unrated: 0 })
    expect(summary.lowRatingTopics[0]).toMatchObject({ label: '质量或耐用性', count: 1 })
    expect(summary.highRatingTopics[0]).toMatchObject({ label: '质量或耐用性', count: 1 })
    const html = renderVocDashboardHtml('<SKU>', summary)
    expect(html).toContain('&lt;SKU&gt;')
    expect(html).toContain('&lt;example&gt;')
    expect(html).not.toContain('<example>')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps invalid and missing ratings separate and does not label a topic as sentiment', () => {
    const envelope = parseReviewsCsv(
      'rating,body\n,Good value for the price\n0,Not rated\n6,Invalid score\n3,Just okay\n5,Not durable after all',
    )
    const summary = createLocalVocSummary(envelope)
    expect(summary.ratings).toEqual({ high: 1, medium: 1, low: 0, unrated: 3 })
    expect(summary.lowRatingTopics).toEqual([])
    expect(summary.otherTopics[0]).toMatchObject({ label: '价格或性价比', count: 1 })
    expect(summary.highRatingTopics[0]).toEqual({ label: '质量或耐用性', count: 1, quote: 'Not durable after all' })
  })
})
