import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { readFirstWorksheetRows } from './xlsxReader'

function buildWorkbook(options: {
  sheetXml: string
  sharedStringsXml?: string
  stylesXml?: string
  workbookXml?: string
  relsXml?: string
  sheetPath?: string
}) {
  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(
      options.workbookXml ??
        `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Reviews" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      options.relsXml ??
        `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
    ),
    [options.sheetPath ?? 'xl/worksheets/sheet1.xml']: strToU8(options.sheetXml),
  }
  if (options.sharedStringsXml) files['xl/sharedStrings.xml'] = strToU8(options.sharedStringsXml)
  if (options.stylesXml) files['xl/styles.xml'] = strToU8(options.stylesXml)
  return zipSync(files).buffer as ArrayBuffer
}

describe('xlsxReader', () => {
  it('reads shared strings, rich text, inline strings, booleans, formulas, entities, and sparse columns', () => {
    const buffer = buildWorkbook({
      sharedStringsXml: `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Header &amp; Title</t></si>
  <si><r><t>Rich </t></r><r><t>&lt;tag&gt;&#39;s</t></r><rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si>
</sst>`,
      sheetXml: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="C1" t="inlineStr"><is><t>Inline _x0026_ Text</t></is></c>
      <c r="AA1" t="b"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>1</v></c>
      <c r="B2" t="str"><v>FormulaText</v></c>
      <c r="C2"><v>5</v></c>
    </row>
  </sheetData>
</worksheet>`,
    })

    const rows = readFirstWorksheetRows(buffer)
    expect(rows).toHaveLength(2)
    expect(rows[0][0]).toBe('Header & Title')
    expect(rows[0][1]).toBe('')
    expect(rows[0][2]).toBe('Inline & Text')
    expect(rows[0][26]).toBe('TRUE')
    expect(rows[1]).toEqual(["Rich <tag>'s", 'FormulaText', '5'])
  })

  it('converts 1900 and 1904 Excel serial dates using built-in and custom styles', () => {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
    <xf numFmtId="164"/>
  </cellXfs>
</styleSheet>`
    const buffer1900 = buildWorkbook({
      stylesXml,
      sheetXml: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" s="1"><v>46023</v></c><c r="B1" s="2"><v>46024</v></c></row>
  </sheetData>
</worksheet>`,
    })
    const rows1900 = readFirstWorksheetRows(buffer1900)
    expect((rows1900[0][0] as Date).toISOString().slice(0, 10)).toBe('2026-01-01')
    expect((rows1900[0][1] as Date).toISOString().slice(0, 10)).toBe('2026-01-02')

    const buffer1904 = buildWorkbook({
      stylesXml,
      workbookXml: `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr date1904="1"/>
  <sheets><sheet name="Reviews" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
      sheetXml: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" s="1"><v>0</v></c></row></sheetData>
</worksheet>`,
    })
    const rows1904 = readFirstWorksheetRows(buffer1904)
    expect((rows1904[0][0] as Date).toISOString().slice(0, 10)).toBe('1904-01-01')
  })

  it('resolves non-default first worksheet paths from workbook relationships', () => {
    const buffer = buildWorkbook({
      relsXml: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/custom-sheet.xml"/>
</Relationships>`,
      sheetPath: 'xl/worksheets/custom-sheet.xml',
      sheetXml: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>body</t></is></c></row></sheetData>
</worksheet>`,
    })
    expect(readFirstWorksheetRows(buffer)).toEqual([['body']])
  })

  it('throws clear errors on invalid archives or missing worksheets', () => {
    expect(() => readFirstWorksheetRows(new Uint8Array([1, 2, 3]).buffer)).toThrow('无法解析 XLSX')
    const missingSheet = zipSync({ 'xl/workbook.xml': strToU8('<workbook/>') }).buffer as ArrayBuffer
    expect(() => readFirstWorksheetRows(missingSheet)).toThrow('没有可读取的工作表')
  })

  it('rejects archives exceeding entry limits', () => {
    const files: Record<string, Uint8Array> = {}
    for (let i = 0; i < 520; i += 1) files[`extra/${i}.txt`] = new Uint8Array(0)
    const oversized = zipSync(files).buffer as ArrayBuffer
    expect(() => readFirstWorksheetRows(oversized)).toThrow('XLSX 文件过大或包含异常压缩结构')
  })
})
