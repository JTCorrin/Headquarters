import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
} from 'npm:pdf-lib@1.17.1'

export type DocumentExtractionStatus =
  | 'extracted'
  | 'no_extractable_text'
  | 'unsupported_format'
  | 'extraction_failed'

export interface DocumentTextExtraction {
  status: DocumentExtractionStatus
  text: string
  page_count?: number
  warning?: string
}

export const MAX_DOCUMENT_EXTRACT_BYTES = 15 * 1024 * 1024 // 15 MiB
const MAX_ZIP_ENTRIES = 512
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
const MAX_PDF_XOBJECT_DEPTH = 4

function normalizeMimeType(value: string): string {
  return value.toLowerCase().split(';')[0]?.trim() ?? ''
}

function normalizeText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function sliceExtractedText(
  fullText: string,
  rawOffset?: number,
  rawMaxChars?: number,
): {
  text: string
  total_chars: number
  offset: number
  returned_chars: number
  truncated: boolean
  next_offset: number | null
} {
  const total = fullText.length
  const maxChars = typeof rawMaxChars === 'number' && Number.isInteger(rawMaxChars)
    ? Math.max(500, Math.min(30_000, rawMaxChars))
    : 20_000
  const offset = typeof rawOffset === 'number' && Number.isInteger(rawOffset)
    ? Math.max(0, Math.min(total, rawOffset))
    : 0
  const end = Math.min(total, offset + maxChars)
  const slice = fullText.slice(offset, end)
  const truncated = end < total
  return {
    text: slice,
    total_chars: total,
    offset,
    returned_chars: slice.length,
    truncated,
    next_offset: truncated ? end : null,
  }
}

// ---------------------------------------------------------------------------
// XML & RTF helpers
// ---------------------------------------------------------------------------

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&'
        case 'lt':
          return '<'
        case 'gt':
          return '>'
        case 'quot':
          return '"'
        case 'apos':
          return "'"
        default: {
          const code = entity.startsWith('#x')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10)
          if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match
          try {
            return String.fromCodePoint(code)
          } catch {
            return match
          }
        }
      }
    },
  )
}

function stripXmlTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, ''))
}

export function extractRtfText(raw: string): string {
  const skipDestinations = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'headerl',
    'headerr',
    'headerf',
    'footerl',
    'footerr',
    'footerf',
    'listtable',
    'listoverridetable',
    'revtbl',
    'rsidtbl',
    'generator',
    'themedata',
    'colorschememapping',
    'datastore',
    'xmlnstbl',
  ])

  const out: string[] = []
  const stack: Array<{ skip: boolean; uc: number }> = [{ skip: false, uc: 1 }]
  let i = 0
  const len = raw.length

  while (i < len) {
    const ch = raw[i]
    const top = stack[stack.length - 1] ?? { skip: false, uc: 1 }

    if (ch === '{') {
      stack.push({ skip: top.skip, uc: top.uc })
      i++
      continue
    }
    if (ch === '}') {
      if (stack.length > 1) stack.pop()
      i++
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i++
      continue
    }
    if (ch === '\\') {
      i++
      if (i >= len) break
      const next = raw[i]
      if (next === '\\' || next === '{' || next === '}') {
        if (!top.skip) out.push(next)
        i++
        continue
      }
      if (next === '~') {
        if (!top.skip) out.push(' ')
        i++
        continue
      }
      if (next === '-') {
        i++
        continue
      }
      if (next === '_') {
        if (!top.skip) out.push('-')
        i++
        continue
      }
      if (next === '*') {
        top.skip = true
        i++
        continue
      }
      if (next === "'" && i + 2 < len) {
        const hex = raw.slice(i + 1, i + 3)
        const byte = Number.parseInt(hex, 16)
        if (!top.skip && Number.isFinite(byte)) {
          out.push(winAnsiByteToChar(byte))
        }
        i += 3
        continue
      }
      if (next === '\r' || next === '\n') {
        if (!top.skip) out.push('\n')
        i++
        continue
      }

      // Control word: [a-zA-Z]+ followed by optional signed integer and optional trailing space
      const wordStart = i
      while (i < len && /[a-zA-Z]/.test(raw[i])) i++
      const word = raw.slice(wordStart, i)
      let numStr = ''
      if (i < len && (raw[i] === '-' || /[0-9]/.test(raw[i]))) {
        const numStart = i
        if (raw[i] === '-') i++
        while (i < len && /[0-9]/.test(raw[i])) i++
        numStr = raw.slice(numStart, i)
      }
      if (i < len && raw[i] === ' ') i++

      if (skipDestinations.has(word)) {
        top.skip = true
        continue
      }
      if (word === 'uc' && numStr) {
        const uc = Number.parseInt(numStr, 10)
        if (Number.isFinite(uc) && uc >= 0) top.uc = uc
        continue
      }
      if (word === 'u' && numStr) {
        let code = Number.parseInt(numStr, 10)
        if (code < 0) code += 65536
        if (!top.skip && Number.isFinite(code) && code > 0) {
          out.push(String.fromCharCode(code))
        }
        // Skip uc fallback replacement chars
        let skipped = 0
        while (skipped < top.uc && i < len) {
          if (raw[i] === '\\' && raw[i + 1] === "'" && i + 3 < len) {
            i += 4
          } else {
            i++
          }
          skipped++
        }
        continue
      }
      if (!top.skip) {
        if (word === 'par' || word === 'line' || word === 'row') out.push('\n')
        else if (word === 'tab' || word === 'cell') out.push('\t')
        else if (word === 'emdash') out.push('—')
        else if (word === 'endash') out.push('–')
        else if (word === 'lquote') out.push('‘')
        else if (word === 'rquote') out.push('’')
        else if (word === 'ldblquote') out.push('“')
        else if (word === 'rdblquote') out.push('”')
        else if (word === 'bullet') out.push('•')
      }
      continue
    }

    if (!top.skip) out.push(ch)
    i++
  }

  return normalizeText(out.join(''))
}

// ---------------------------------------------------------------------------
// Zero-dependency ZIP reader (method 0 stored + method 8 deflate-raw)
// ---------------------------------------------------------------------------

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  // Copy into a clean ArrayBuffer-backed view so strict TS/Web Streams accept it.
  const copy = new Uint8Array(compressed.byteLength)
  copy.set(compressed)
  const writePromise = writer.write(copy).then(() => writer.close())
  const reader = ds.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
          throw new Error('Decompressed entry exceeds safety limit')
        }
        chunks.push(value)
      }
    }
    await writePromise
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export async function readZipEntries(
  bytes: Uint8Array,
  wantedPredicate?: (name: string) => boolean,
): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const minEocd = 22
  if (bytes.byteLength < minEocd) {
    throw new Error('Archive too small')
  }

  // Locate End of Central Directory record (0x06054b50) scanning backwards from end (max 65557 bytes)
  const searchStart = Math.max(0, bytes.byteLength - 65557)
  let eocdOffset = -1
  for (let pos = bytes.byteLength - minEocd; pos >= searchStart; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive (missing EOCD)')
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const centralDirOffset = view.getUint32(eocdOffset + 16, true)
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('ZIP archive exceeds entry safety limit')
  }

  const utf8 = new TextDecoder('utf-8', { fatal: false })
  const entries = new Map<string, Uint8Array>()
  let cdPos = centralDirOffset
  let totalUncompressed = 0

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cdPos + 46 > bytes.byteLength || view.getUint32(cdPos, true) !== 0x02014b50) {
      break
    }
    const compressionMethod = view.getUint16(cdPos + 10, true)
    const compressedSize = view.getUint32(cdPos + 20, true)
    const uncompressedSize = view.getUint32(cdPos + 24, true)
    const nameLen = view.getUint16(cdPos + 28, true)
    const extraLen = view.getUint16(cdPos + 30, true)
    const commentLen = view.getUint16(cdPos + 32, true)
    const localHeaderOffset = view.getUint32(cdPos + 42, true)

    const name = utf8.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen))
    cdPos += 46 + nameLen + extraLen + commentLen

    if (name.endsWith('/')) continue
    if (wantedPredicate && !wantedPredicate(name)) continue
    if (uncompressedSize > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) continue

    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      continue
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) continue

    const rawSlice = bytes.subarray(dataStart, dataEnd)
    let inflated: Uint8Array
    if (compressionMethod === 0) {
      inflated = rawSlice
    } else if (compressionMethod === 8) {
      inflated = await inflateRaw(rawSlice)
    } else {
      continue
    }

    totalUncompressed += inflated.byteLength
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      break
    }
    entries.set(name, inflated)
  }

  return entries
}

// ---------------------------------------------------------------------------
// Office Open XML & OpenDocument extractors
// ---------------------------------------------------------------------------

function extractWordXmlText(xml: string): string {
  // Replace structural elements before stripping remaining XML tags.
  const structured = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
  return normalizeText(stripXmlTags(structured))
}

async function extractDocxText(bytes: Uint8Array): Promise<string> {
  const entries = await readZipEntries(
    bytes,
    (name) =>
      name === 'word/document.xml' ||
      /^word\/header\d+\.xml$/i.test(name) ||
      /^word\/footer\d+\.xml$/i.test(name),
  )
  const utf8 = new TextDecoder('utf-8', { fatal: false })
  const parts: string[] = []

  const ordered = [
    ...Array.from(entries.keys()).filter((k) => /^word\/header\d+\.xml$/i.test(k)).sort(),
    ...(entries.has('word/document.xml') ? ['word/document.xml'] : []),
    ...Array.from(entries.keys()).filter((k) => /^word\/footer\d+\.xml$/i.test(k)).sort(),
  ]

  for (const key of ordered) {
    const raw = entries.get(key)
    if (!raw) continue
    const text = extractWordXmlText(utf8.decode(raw))
    if (text) parts.push(text)
  }

  return normalizeText(parts.join('\n\n'))
}

async function extractXlsxText(bytes: Uint8Array): Promise<string> {
  const entries = await readZipEntries(
    bytes,
    (name) =>
      name === 'xl/sharedStrings.xml' ||
      name === 'xl/workbook.xml' ||
      /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  )
  const utf8 = new TextDecoder('utf-8', { fatal: false })

  // Parse shared strings
  const sharedStrings: string[] = []
  const ssBytes = entries.get('xl/sharedStrings.xml')
  if (ssBytes) {
    const ssXml = utf8.decode(ssBytes)
    const siMatches = ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)
    for (const match of siMatches) {
      sharedStrings.push(stripXmlTags(match[1] ?? ''))
    }
  }

  // Parse sheet names in workbook order
  const sheetNames: string[] = []
  const wbBytes = entries.get('xl/workbook.xml')
  if (wbBytes) {
    const wbXml = utf8.decode(wbBytes)
    const sheetMatches = wbXml.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\/?>/g)
    for (const match of sheetMatches) {
      sheetNames.push(decodeXmlEntities(match[1] ?? ''))
    }
  }

  const sheetFiles = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(a.match(/sheet(\d+)\.xml/i)?.[1] ?? '0', 10)
      const nb = Number.parseInt(b.match(/sheet(\d+)\.xml/i)?.[1] ?? '0', 10)
      return na - nb
    })

  const sections: string[] = []
  sheetFiles.forEach((file, idx) => {
    const raw = entries.get(file)
    if (!raw) return
    const xml = utf8.decode(raw)
    const rows: string[] = []
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowXml = rowMatch[1] ?? ''
      const cells: string[] = []
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1] ?? ''
        const inner = cellMatch[2] ?? ''
        const typeMatch = attrs.match(/\bt="([^"]+)"/)
        const cellType = typeMatch?.[1] ?? ''

        let value = ''
        if (cellType === 's') {
          const vMatch = inner.match(/<v>([^<]*)<\/v>/)
          const idxNum = Number.parseInt(vMatch?.[1] ?? '', 10)
          value = Number.isFinite(idxNum) ? (sharedStrings[idxNum] ?? '') : ''
        } else if (cellType === 'inlineStr') {
          value = stripXmlTags(inner)
        } else {
          const vMatch = inner.match(/<v>([^<]*)<\/v>/)
          value = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : ''
          if (cellType === 'b') {
            value = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value
          }
        }
        cells.push(value.replace(/[\r\n\t]+/g, ' ').trim())
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells.join('\t'))
      }
    }
    if (rows.length > 0) {
      const title = sheetNames[idx] ?? `Sheet ${idx + 1}`
      sections.push(`=== Sheet: ${title} ===\n${rows.join('\n')}`)
    }
  })

  return normalizeText(sections.join('\n\n'))
}

async function extractPptxText(bytes: Uint8Array): Promise<string> {
  const entries = await readZipEntries(
    bytes,
    (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name),
  )
  const utf8 = new TextDecoder('utf-8', { fatal: false })
  const slideFiles = Array.from(entries.keys()).sort((a, b) => {
    const na = Number.parseInt(a.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10)
    const nb = Number.parseInt(b.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10)
    return na - nb
  })

  const slides: string[] = []
  slideFiles.forEach((file, idx) => {
    const raw = entries.get(file)
    if (!raw) return
    const xml = utf8.decode(raw)
    const structured = xml
      .replace(/<a:br\b[^>]*\/>/g, '\n')
      .replace(/<\/a:p>/g, '\n')
    const text = normalizeText(stripXmlTags(structured))
    if (text) {
      slides.push(`--- Slide ${idx + 1} ---\n${text}`)
    }
  })
  return normalizeText(slides.join('\n\n'))
}

async function extractOpenDocumentText(bytes: Uint8Array): Promise<string> {
  const entries = await readZipEntries(bytes, (name) => name === 'content.xml')
  const raw = entries.get('content.xml')
  if (!raw) return ''
  const xml = new TextDecoder('utf-8', { fatal: false }).decode(raw)
  const structured = xml
    .replace(/<text:tab\b[^>]*\/>/g, '\t')
    .replace(/<text:line-break\b[^>]*\/>/g, '\n')
    .replace(/<text:s\b[^>]*\/>/g, ' ')
    .replace(/<\/table:table-cell>/g, '\t')
    .replace(/<\/table:table-row>/g, '\n')
    .replace(/<\/text:(?:p|h)>/g, '\n')
  return normalizeText(stripXmlTags(structured))
}

// ---------------------------------------------------------------------------
// PDF text extraction using pdf-lib (already bundled in api-v1)
// ---------------------------------------------------------------------------

const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: '€',
  0x82: '‚',
  0x83: 'ƒ',
  0x84: '„',
  0x85: '…',
  0x86: '†',
  0x87: '‡',
  0x88: 'ˆ',
  0x89: '‰',
  0x8a: 'Š',
  0x8b: '‹',
  0x8c: 'Œ',
  0x8e: 'Ž',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
  0x98: '˜',
  0x99: '™',
  0x9a: 'š',
  0x9b: '›',
  0x9c: 'œ',
  0x9e: 'ž',
  0x9f: 'Ÿ',
}

function winAnsiByteToChar(byte: number): string {
  if (byte >= 0x80 && byte <= 0x9f && WIN_ANSI_HIGH[byte]) {
    return WIN_ANSI_HIGH[byte]
  }
  return String.fromCharCode(byte)
}

function decodeWinAnsiBytes(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += winAnsiByteToChar(bytes[i])
  }
  return out
}

interface ToUnicodeCMap {
  map: Map<string, string>
  keyByteLengths: number[]
}

function hexToUtf16BeString(hex: string): string {
  const cleaned = hex.length % 2 === 1 ? `0${hex}` : hex
  if (cleaned.length === 2) {
    const code = Number.parseInt(cleaned, 16)
    return Number.isFinite(code) ? String.fromCharCode(code) : ''
  }
  let out = ''
  for (let i = 0; i + 4 <= cleaned.length; i += 4) {
    const code = Number.parseInt(cleaned.slice(i, i + 4), 16)
    if (Number.isFinite(code) && code !== 0) {
      out += String.fromCharCode(code)
    }
  }
  return out
}

function parseToUnicodeCMap(cmapText: string): ToUnicodeCMap | null {
  const map = new Map<string, string>()
  const lengths = new Set<number>()

  const addEntry = (srcHex: string, dstHex: string) => {
    const src = srcHex.trim().toUpperCase()
    const dst = dstHex.trim().toUpperCase()
    if (!src || !dst || src.length % 2 !== 0) return
    const decoded = hexToUtf16BeString(dst)
    if (decoded) {
      map.set(src, decoded)
      lengths.add(src.length / 2)
    }
  }

  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const body = block[1] ?? ''
    for (const pair of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      addEntry(pair[1] ?? '', pair[2] ?? '')
    }
  }

  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1] ?? ''
    // Form 1: <start> <end> <dstStart>
    for (
      const range of body.matchAll(
        /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
      )
    ) {
      const startHex = (range[1] ?? '').toUpperCase()
      const endHex = (range[2] ?? '').toUpperCase()
      const dstHex = (range[3] ?? '').toUpperCase()
      const start = Number.parseInt(startHex, 16)
      const end = Number.parseInt(endHex, 16)
      const dstStart = Number.parseInt(dstHex, 16)
      if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(dstStart)) continue
      const span = Math.min(end - start, 512)
      const srcWidth = startHex.length
      const dstWidth = Math.max(4, dstHex.length)
      for (let offset = 0; offset <= span; offset++) {
        const s = (start + offset).toString(16).toUpperCase().padStart(srcWidth, '0')
        const d = (dstStart + offset).toString(16).toUpperCase().padStart(dstWidth, '0')
        addEntry(s, d)
      }
    }
    // Form 2: <start> <end> [<dst1> <dst2> ...]
    for (
      const range of body.matchAll(
        /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/g,
      )
    ) {
      const startHex = (range[1] ?? '').toUpperCase()
      const endHex = (range[2] ?? '').toUpperCase()
      const list = range[3] ?? ''
      const start = Number.parseInt(startHex, 16)
      const end = Number.parseInt(endHex, 16)
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      const targets = Array.from(list.matchAll(/<([0-9a-fA-F]+)>/g)).map((m) => m[1] ?? '')
      const srcWidth = startHex.length
      const count = Math.min(targets.length, end - start + 1, 512)
      for (let offset = 0; offset < count; offset++) {
        const s = (start + offset).toString(16).toUpperCase().padStart(srcWidth, '0')
        addEntry(s, targets[offset] ?? '')
      }
    }
  }

  if (map.size === 0) return null
  return {
    map,
    keyByteLengths: Array.from(lengths).sort((a, b) => b - a),
  }
}

function decodePdfBytesWithCMap(bytes: Uint8Array, cmap: ToUnicodeCMap | null): string {
  if (!cmap) return decodeWinAnsiBytes(bytes)
  let out = ''
  let i = 0
  while (i < bytes.length) {
    let matched = false
    for (const byteLen of cmap.keyByteLengths) {
      if (i + byteLen > bytes.length) continue
      let hex = ''
      for (let j = 0; j < byteLen; j++) {
        hex += bytes[i + j].toString(16).toUpperCase().padStart(2, '0')
      }
      const mapped = cmap.map.get(hex)
      if (mapped !== undefined) {
        out += mapped
        i += byteLen
        matched = true
        break
      }
    }
    if (!matched) {
      const b = bytes[i]
      if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b)
      i++
    }
  }
  return out
}

function readStreamBytes(stream: unknown): Uint8Array | null {
  if (stream instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(stream).decode()
    } catch {
      return stream.contents
    }
  }
  if (stream instanceof PDFStream) {
    try {
      return stream.getContents()
    } catch {
      return null
    }
  }
  return null
}

function resolveResources(
  pdf: PDFDocument,
  dict: PDFDict,
): { fonts: Map<string, ToUnicodeCMap | null>; xobjects: Map<string, PDFRawStream> } {
  const fonts = new Map<string, ToUnicodeCMap | null>()
  const xobjects = new Map<string, PDFRawStream>()

  // Walk up /Parent if page inherits /Resources
  let resources: PDFDict | undefined
  let cursor: PDFDict | undefined = dict
  for (let hops = 0; hops < 6 && cursor; hops++) {
    const resObj = cursor.lookup(PDFName.of('Resources'))
    if (resObj instanceof PDFDict) {
      resources = resObj
      break
    }
    const parent: unknown = cursor.lookup(PDFName.of('Parent'))
    cursor = parent instanceof PDFDict ? parent : undefined
  }
  if (!resources) return { fonts, xobjects }

  const fontDict = resources.lookup(PDFName.of('Font'))
  if (fontDict instanceof PDFDict) {
    for (const [key, val] of fontDict.entries()) {
      const fontName = key.decodeText()
      const resolved = val instanceof PDFRef ? pdf.context.lookup(val) : val
      let cmap: ToUnicodeCMap | null = null
      if (resolved instanceof PDFDict) {
        const toUnicode = resolved.lookup(PDFName.of('ToUnicode'))
        const cmapBytes = readStreamBytes(toUnicode)
        if (cmapBytes) {
          const cmapStr = new TextDecoder('latin1').decode(cmapBytes)
          cmap = parseToUnicodeCMap(cmapStr)
        }
      }
      fonts.set(fontName, cmap)
    }
  }

  const xobjDict = resources.lookup(PDFName.of('XObject'))
  if (xobjDict instanceof PDFDict) {
    for (const [key, val] of xobjDict.entries()) {
      const resolved = val instanceof PDFRef ? pdf.context.lookup(val) : val
      if (resolved instanceof PDFRawStream) {
        const subtype = resolved.dict.lookup(PDFName.of('Subtype'))
        if (subtype instanceof PDFName && subtype.decodeText() === 'Form') {
          xobjects.set(key.decodeText(), resolved)
        }
      }
    }
  }

  return { fonts, xobjects }
}

type PdfToken =
  | { type: 'str'; bytes: Uint8Array }
  | { type: 'num'; value: number }
  | { type: 'name'; value: string }
  | { type: 'op'; value: string }
  | { type: 'arr'; items: PdfToken[] }

function tokenizePdfContent(bytes: Uint8Array): PdfToken[] {
  const tokens: PdfToken[] = []
  const len = bytes.length
  let i = 0

  const isWhitespace = (b: number) =>
    b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20
  const isDelimiter = (b: number) =>
    b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d ||
    b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25

  const parseLiteralString = (): Uint8Array => {
    i++ // skip '('
    const out: number[] = []
    let depth = 1
    while (i < len && depth > 0) {
      const b = bytes[i]
      if (b === 0x5c) {
        // backslash escape
        i++
        if (i >= len) break
        const e = bytes[i]
        if (e === 0x6e) {
          out.push(0x0a)
          i++
        } else if (e === 0x72) {
          out.push(0x0d)
          i++
        } else if (e === 0x74) {
          out.push(0x09)
          i++
        } else if (e === 0x62) {
          out.push(0x08)
          i++
        } else if (e === 0x66) {
          out.push(0x0c)
          i++
        } else if (e === 0x0d) {
          i++
          if (i < len && bytes[i] === 0x0a) i++
        } else if (e === 0x0a) {
          i++
        } else if (e >= 0x30 && e <= 0x37) {
          let oct = String.fromCharCode(e)
          i++
          for (let k = 0; k < 2 && i < len && bytes[i] >= 0x30 && bytes[i] <= 0x37; k++) {
            oct += String.fromCharCode(bytes[i])
            i++
          }
          out.push(Number.parseInt(oct, 8) & 0xff)
        } else {
          out.push(e)
          i++
        }
        continue
      }
      if (b === 0x28) {
        depth++
        out.push(b)
        i++
        continue
      }
      if (b === 0x29) {
        depth--
        if (depth > 0) out.push(b)
        i++
        continue
      }
      out.push(b)
      i++
    }
    return new Uint8Array(out)
  }

  const parseHexString = (): Uint8Array => {
    i++ // skip '<'
    let hex = ''
    while (i < len && bytes[i] !== 0x3e) {
      const b = bytes[i]
      if (
        (b >= 0x30 && b <= 0x39) ||
        (b >= 0x41 && b <= 0x46) ||
        (b >= 0x61 && b <= 0x66)
      ) {
        hex += String.fromCharCode(b)
      }
      i++
    }
    if (i < len && bytes[i] === 0x3e) i++
    if (hex.length % 2 === 1) hex += '0'
    const out = new Uint8Array(hex.length / 2)
    for (let j = 0; j < out.length; j++) {
      out[j] = Number.parseInt(hex.slice(j * 2, j * 2 + 2), 16)
    }
    return out
  }

  const readToken = (): PdfToken | null => {
    while (i < len) {
      const b = bytes[i]
      if (isWhitespace(b)) {
        i++
        continue
      }
      if (b === 0x25) {
        // % comment
        while (i < len && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++
        continue
      }
      break
    }
    if (i >= len) return null
    const b = bytes[i]

    if (b === 0x28) return { type: 'str', bytes: parseLiteralString() }
    if (b === 0x3c) {
      if (i + 1 < len && bytes[i + 1] === 0x3c) {
        // Dictionary << ... >> — skip until matching >>
        i += 2
        let depth = 1
        while (i + 1 < len && depth > 0) {
          if (bytes[i] === 0x3c && bytes[i + 1] === 0x3c) {
            depth++
            i += 2
          } else if (bytes[i] === 0x3e && bytes[i + 1] === 0x3e) {
            depth--
            i += 2
          } else {
            i++
          }
        }
        return readToken()
      }
      return { type: 'str', bytes: parseHexString() }
    }
    if (b === 0x5b) {
      i++ // skip '['
      const items: PdfToken[] = []
      while (i < len) {
        while (i < len && isWhitespace(bytes[i])) i++
        if (i >= len) break
        if (bytes[i] === 0x5d) {
          i++
          break
        }
        const item = readToken()
        if (!item) break
        items.push(item)
      }
      return { type: 'arr', items }
    }
    if (b === 0x2f) {
      i++ // skip '/'
      let name = ''
      while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) {
        name += String.fromCharCode(bytes[i])
        i++
      }
      return { type: 'name', value: name }
    }
    if (b === 0x5d || b === 0x3e || b === 0x7b || b === 0x7d) {
      i++
      return readToken()
    }

    let word = ''
    while (i < len && !isWhitespace(bytes[i]) && !isDelimiter(bytes[i])) {
      word += String.fromCharCode(bytes[i])
      i++
    }
    if (!word) return null
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { type: 'num', value: Number(word) }
    }
    return { type: 'op', value: word }
  }

  while (i < len) {
    const tok = readToken()
    if (!tok) break
    tokens.push(tok)
  }
  return tokens
}

function extractTextFromPdfStream(
  pdf: PDFDocument,
  streamBytes: Uint8Array,
  resources: { fonts: Map<string, ToUnicodeCMap | null>; xobjects: Map<string, PDFRawStream> },
  depth: number,
): string {
  const tokens = tokenizePdfContent(streamBytes)
  const operands: PdfToken[] = []
  const chunks: string[] = []
  let currentFont: ToUnicodeCMap | null = null
  let inText = false
  let lastY: number | null = null

  const pushNewline = () => {
    if (chunks.length > 0 && !chunks[chunks.length - 1].endsWith('\n')) {
      chunks.push('\n')
    }
  }

  const pushSpaceIfNeeded = () => {
    if (chunks.length === 0) return
    const prev = chunks[chunks.length - 1]
    if (prev && !/\s$/.test(prev)) chunks.push(' ')
  }

  for (const tok of tokens) {
    if (tok.type !== 'op') {
      operands.push(tok)
      continue
    }

    switch (tok.value) {
      case 'BT':
        inText = true
        lastY = null
        break
      case 'ET':
        inText = false
        pushNewline()
        break
      case 'Tf': {
        const fontTok = operands.length >= 2 ? operands[operands.length - 2] : undefined
        if (fontTok?.type === 'name') {
          currentFont = resources.fonts.get(fontTok.value) ?? null
        }
        break
      }
      case 'Td':
      case 'TD': {
        const tx = operands.length >= 2 && operands[operands.length - 2].type === 'num'
          ? (operands[operands.length - 2] as { type: 'num'; value: number }).value
          : 0
        const ty = operands.length >= 1 && operands[operands.length - 1].type === 'num'
          ? (operands[operands.length - 1] as { type: 'num'; value: number }).value
          : 0
        if (Math.abs(ty) > 1) {
          pushNewline()
        } else if (Math.abs(tx) > 2) {
          pushSpaceIfNeeded()
        }
        break
      }
      case 'Tm': {
        const ty = operands.length >= 6 && operands[operands.length - 1].type === 'num'
          ? (operands[operands.length - 1] as { type: 'num'; value: number }).value
          : null
        if (ty !== null && lastY !== null && Math.abs(ty - lastY) > 2) {
          pushNewline()
        } else if (lastY !== null) {
          pushSpaceIfNeeded()
        }
        if (ty !== null) lastY = ty
        break
      }
      case 'T*':
        pushNewline()
        break
      case 'Tj': {
        const strTok = operands[operands.length - 1]
        if (inText && strTok?.type === 'str') {
          chunks.push(decodePdfBytesWithCMap(strTok.bytes, currentFont))
        }
        break
      }
      case "'": {
        pushNewline()
        const strTok = operands[operands.length - 1]
        if (inText && strTok?.type === 'str') {
          chunks.push(decodePdfBytesWithCMap(strTok.bytes, currentFont))
        }
        break
      }
      case '"': {
        pushNewline()
        const strTok = operands[operands.length - 1]
        if (inText && strTok?.type === 'str') {
          chunks.push(decodePdfBytesWithCMap(strTok.bytes, currentFont))
        }
        break
      }
      case 'TJ': {
        const arrTok = operands[operands.length - 1]
        if (inText && arrTok?.type === 'arr') {
          for (const item of arrTok.items) {
            if (item.type === 'str') {
              chunks.push(decodePdfBytesWithCMap(item.bytes, currentFont))
            } else if (item.type === 'num' && item.value < -120) {
              pushSpaceIfNeeded()
            }
          }
        }
        break
      }
      case 'Do': {
        if (depth < MAX_PDF_XOBJECT_DEPTH) {
          const nameTok = operands[operands.length - 1]
          if (nameTok?.type === 'name') {
            const xobj = resources.xobjects.get(nameTok.value)
            if (xobj) {
              const xBytes = readStreamBytes(xobj)
              if (xBytes) {
                const subRes = resolveResources(pdf, xobj.dict)
                const mergedFonts = new Map(resources.fonts)
                for (const [k, v] of subRes.fonts) mergedFonts.set(k, v)
                const mergedXobjs = new Map(resources.xobjects)
                for (const [k, v] of subRes.xobjects) mergedXobjs.set(k, v)
                const subText = extractTextFromPdfStream(
                  pdf,
                  xBytes,
                  { fonts: mergedFonts, xobjects: mergedXobjs },
                  depth + 1,
                )
                if (subText) {
                  pushNewline()
                  chunks.push(subText)
                  pushNewline()
                }
              }
            }
          }
        }
        break
      }
    }

    operands.length = 0
  }

  return normalizeText(chunks.join(''))
}

async function extractPdfText(bytes: Uint8Array): Promise<DocumentTextExtraction> {
  const pdf = await PDFDocument.load(bytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  })
  const pages = pdf.getPages()
  const pageTexts: string[] = []

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]
    const resources = resolveResources(pdf, page.node)
    const contents = page.node.Contents()
    const streamParts: Uint8Array[] = []

    if (contents instanceof PDFRawStream || contents instanceof PDFStream) {
      const b = readStreamBytes(contents)
      if (b) streamParts.push(b)
    } else if (contents instanceof PDFArray) {
      for (let j = 0; j < contents.size(); j++) {
        const item = contents.lookup(j)
        const b = readStreamBytes(item)
        if (b) streamParts.push(b)
      }
    }

    if (streamParts.length === 0) continue
    let combined: Uint8Array
    if (streamParts.length === 1) {
      combined = streamParts[0]
    } else {
      const totalLen = streamParts.reduce((sum, p) => sum + p.byteLength + 1, 0)
      combined = new Uint8Array(totalLen)
      let offset = 0
      for (const p of streamParts) {
        combined.set(p, offset)
        offset += p.byteLength
        combined[offset] = 0x0a
        offset += 1
      }
    }

    const pageText = extractTextFromPdfStream(pdf, combined, resources, 0)
    if (pageText) {
      pageTexts.push(pages.length > 1 ? `--- Page ${i + 1} ---\n${pageText}` : pageText)
    }
  }

  const combinedText = normalizeText(pageTexts.join('\n\n'))
  if (!combinedText) {
    return {
      status: 'no_extractable_text',
      text: '',
      page_count: pages.length,
      warning:
        'This PDF contains no selectable text (it may be a scanned image PDF or use custom glyph outlines).',
    }
  }
  return {
    status: 'extracted',
    text: combinedText,
    page_count: pages.length,
  }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

const PLAIN_TEXT_MIME_TYPES = new Set([
  'text/plain',
  'text/csv',
  'text/vtt',
  'text/markdown',
  'application/json',
  'message/rfc822',
])

export async function extractDocumentText(
  bytes: Uint8Array,
  mimeType: string,
  filename?: string,
): Promise<DocumentTextExtraction> {
  const mime = normalizeMimeType(mimeType)
  const ext = (filename?.toLowerCase().split('.').pop() ?? '').trim()

  try {
    if (PLAIN_TEXT_MIME_TYPES.has(mime)) {
      const text = normalizeText(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
      return text
        ? { status: 'extracted', text }
        : { status: 'no_extractable_text', text: '', warning: 'Document is empty.' }
    }

    if (mime === 'application/rtf' || ext === 'rtf') {
      const text = extractRtfText(new TextDecoder('latin1').decode(bytes))
      return text
        ? { status: 'extracted', text }
        : { status: 'no_extractable_text', text: '', warning: 'No readable text found in RTF.' }
    }

    if (mime === 'application/pdf' || ext === 'pdf') {
      return await extractPdfText(bytes)
    }

    if (
      mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      ext === 'docx'
    ) {
      const text = await extractDocxText(bytes)
      return text
        ? { status: 'extracted', text }
        : { status: 'no_extractable_text', text: '', warning: 'No readable text found in DOCX.' }
    }

    if (
      mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      ext === 'xlsx'
    ) {
      const text = await extractXlsxText(bytes)
      return text
        ? { status: 'extracted', text }
        : { status: 'no_extractable_text', text: '', warning: 'No cell data found in XLSX.' }
    }

    if (
      mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
      ext === 'pptx'
    ) {
      const text = await extractPptxText(bytes)
      return text
        ? { status: 'extracted', text }
        : { status: 'no_extractable_text', text: '', warning: 'No slide text found in PPTX.' }
    }

    if (
      mime === 'application/vnd.oasis.opendocument.text' ||
      mime === 'application/vnd.oasis.opendocument.spreadsheet' ||
      mime === 'application/vnd.oasis.opendocument.presentation' ||
      ext === 'odt' ||
      ext === 'ods' ||
      ext === 'odp'
    ) {
      const text = await extractOpenDocumentText(bytes)
      return text
        ? { status: 'extracted', text }
        : {
          status: 'no_extractable_text',
          text: '',
          warning: 'No readable text found in OpenDocument file.',
        }
    }

    return {
      status: 'unsupported_format',
      text: '',
      warning:
        `Text extraction is not supported for ${mime || 'this file type'} (supported: PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP, RTF, TXT, CSV, VTT, EML).`,
    }
  } catch (error) {
    return {
      status: 'extraction_failed',
      text: '',
      warning: `Could not extract text from document: ${
        error instanceof Error ? error.message : 'unexpected parse error'
      }`,
    }
  }
}
