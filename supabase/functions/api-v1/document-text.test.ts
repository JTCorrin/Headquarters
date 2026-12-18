import { assert, assertEquals } from 'jsr:@std/assert@1'
import { PDFDocument, StandardFonts } from 'npm:pdf-lib@1.17.1'
import { extractDocumentText, extractRtfText, sliceExtractedText } from './document-text.ts'

/** Builds a minimal uncompressed (method 0) ZIP archive from name -> text entries. */
function buildStoredZip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name)
    const dataBytes = enc.encode(content)

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, 0, true) // stored
    lv.setUint32(18, dataBytes.length, true)
    lv.setUint32(22, dataBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(dataBytes, 30 + nameBytes.length)
    localParts.push(local)

    const cd = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, 0, true) // stored
    cv.setUint32(20, dataBytes.length, true)
    cv.setUint32(24, dataBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    cd.set(nameBytes, 46)
    centralParts.push(cd)

    offset += local.length
  }

  const cdOffset = offset
  const cdSize = centralParts.reduce((s, p) => s + p.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, centralParts.length, true)
  ev.setUint16(10, centralParts.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, cdOffset, true)

  const out = new Uint8Array(cdOffset + cdSize + eocd.length)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

Deno.test('extractDocumentText extracts multi-page PDF text via pdf-lib', async () => {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)

  const page1 = pdf.addPage([595, 842])
  page1.drawText('Master Service Agreement', { x: 50, y: 780, size: 16, font })
  page1.drawText('Renewal Term: 12 months auto-renew', { x: 50, y: 740, size: 12, font })

  const page2 = pdf.addPage([595, 842])
  page2.drawText('Schedule A: Monthly fee GBP 1,250', { x: 50, y: 780, size: 12, font })

  const bytes = await pdf.save()
  const result = await extractDocumentText(bytes, 'application/pdf', 'msa.pdf')

  assertEquals(result.status, 'extracted')
  assertEquals(result.page_count, 2)
  assert(result.text.includes('Master Service Agreement'))
  assert(result.text.includes('Renewal Term: 12 months auto-renew'))
  assert(result.text.includes('Schedule A: Monthly fee GBP 1,250'))
})

Deno.test('extractDocumentText reports no_extractable_text for blank/image-only PDF', async () => {
  const pdf = await PDFDocument.create()
  pdf.addPage([595, 842])
  const bytes = await pdf.save()

  const result = await extractDocumentText(bytes, 'application/pdf', 'scan.pdf')
  assertEquals(result.status, 'no_extractable_text')
  assertEquals(result.page_count, 1)
  assertEquals(result.text, '')
  assert(typeof result.warning === 'string' && result.warning.length > 0)
})

Deno.test('extractDocumentText extracts plain text and CSV', async () => {
  const csv = new TextEncoder().encode('\uFEFFItem,Amount\r\nMonitoring,450\r\nSupport,150\r\n')
  const result = await extractDocumentText(csv, 'text/csv', 'prices.csv')
  assertEquals(result.status, 'extracted')
  assertEquals(result.text, 'Item,Amount\nMonitoring,450\nSupport,150')
})

Deno.test('extractRtfText strips destinations and decodes escapes', () => {
  const rtf =
    '{\\rtf1\\ansi{\\fonttbl\\f0 Arial;}{\\*\\generator test;}Fee: \\\'a3500\\par Notice: 30 days\\tab net}'
  const text = extractRtfText(rtf)
  assertEquals(text, 'Fee: £500\nNotice: 30 days\tnet')
})

Deno.test('extractDocumentText extracts DOCX paragraphs and tables', async () => {
  const docx = buildStoredZip({
    'word/document.xml':
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>Guardian &amp; Partners</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Tier</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  })
  const result = await extractDocumentText(
    docx,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'proposal.docx',
  )
  assertEquals(result.status, 'extracted')
  assert(result.text.includes('Guardian & Partners'))
  assert(result.text.includes('Tier'))
  assert(result.text.includes('Price'))
})

Deno.test('extractDocumentText extracts XLSX sheets and shared strings', async () => {
  const xlsx = buildStoredZip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Pricing" sheetId="1"/></sheets></workbook>',
    'xl/sharedStrings.xml':
      '<sst><si><t>Plan</t></si><si><t>Enterprise</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c t="s"><v>0</v></c><c t="inlineStr"><is><t>GBP</t></is></c></row>' +
      '<row r="2"><c t="s"><v>1</v></c><c><v>999</v></c></row>' +
      '</sheetData></worksheet>',
  })
  const result = await extractDocumentText(
    xlsx,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'pricing.xlsx',
  )
  assertEquals(result.status, 'extracted')
  assert(result.text.includes('=== Sheet: Pricing ==='))
  assert(result.text.includes('Plan\tGBP'))
  assert(result.text.includes('Enterprise\t999'))
})

Deno.test('extractDocumentText extracts PPTX slides and ODT content', async () => {
  const pptx = buildStoredZip({
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Overview Slide</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Next Steps</a:t></a:r></a:p></p:sld>',
  })
  const pptResult = await extractDocumentText(
    pptx,
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'deck.pptx',
  )
  assertEquals(pptResult.status, 'extracted')
  assert(pptResult.text.includes('--- Slide 1 ---'))
  assert(pptResult.text.includes('Overview Slide'))
  assert(pptResult.text.includes('--- Slide 2 ---'))
  assert(pptResult.text.includes('Next Steps'))

  const odt = buildStoredZip({
    'content.xml': '<office:document-content><text:p>Hello ODT World</text:p></office:document-content>',
  })
  const odtResult = await extractDocumentText(
    odt,
    'application/vnd.oasis.opendocument.text',
    'notes.odt',
  )
  assertEquals(odtResult.status, 'extracted')
  assertEquals(odtResult.text, 'Hello ODT World')
})

Deno.test('extractDocumentText returns unsupported_format for images', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const result = await extractDocumentText(png, 'image/png', 'receipt.png')
  assertEquals(result.status, 'unsupported_format')
  assertEquals(result.text, '')
  assert(typeof result.warning === 'string' && result.warning.includes('image/png'))
})

Deno.test('sliceExtractedText paginates long text cleanly', () => {
  const body = 'A'.repeat(1200)
  const first = sliceExtractedText(body, 0, 500)
  assertEquals(first.total_chars, 1200)
  assertEquals(first.returned_chars, 500)
  assertEquals(first.truncated, true)
  assertEquals(first.next_offset, 500)

  const last = sliceExtractedText(body, 1000, 500)
  assertEquals(last.returned_chars, 200)
  assertEquals(last.truncated, false)
  assertEquals(last.next_offset, null)
})
