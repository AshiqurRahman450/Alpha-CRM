import zlib from 'zlib';

export interface MisExportStageMeta {
  key: string;
  label: string;
  shortLabel?: string;
  aliases: string[];
}

export interface MisExportOptions {
  projects: any[];
  rawRows: Record<string, any>[];
  installationRows: Record<string, any>[];
  milestoneStages: MisExportStageMeta[];
  appliedFiltersText: string;
  exportedByName?: string;
  formatStageLabel: (status?: string) => string;
  formatDate: (val: any) => string;
  getStageDates: (p: any, stageKey: string, aliases?: string[]) => any;
}

// =============================================================================
// Minimal, Strict ECMA-376 OOXML (.xlsx) + ZIP Builder (Zero npm dependencies)
// =============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    // Central Directory Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // DEFLATE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function escapeXml(val: any): string {
  const s = val === undefined || val === null ? '' : String(val);
  // Remove illegal XML 1.0 control characters
  const cleaned = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(col1Based: number): string {
  let n = col1Based;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cellRef(row1Based: number, col1Based: number): string {
  return `${colIndexToLetter(col1Based)}${row1Based}`;
}

interface FontSpec {
  name?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string; // ARGB e.g. 'FF0F172A'
}

interface StyleSpec {
  font?: FontSpec;
  fill?: string; // ARGB solid fill
  border?: 'none' | 'thin' | 'header' | 'total';
  numFmtId?: number;
  hAlign?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'center' | 'bottom';
  wrapText?: boolean;
  indent?: number;
}

const NUM_FMT = {
  GENERAL: 0,
  INR: 164,        // "₹"#,##0
  PCT: 165,        // 0.0%
  INT: 166,        // #,##0
  PROJECTS: 167,   // 0" Projects"
};

class StyleRegistry {
  private fonts: string[] = [];
  private fontMap = new Map<string, number>();

  private fills: string[] = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ];
  private fillMap = new Map<string, number>();

  private borders: string[] = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>', // 0: none
    '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>', // 1: thin
    '<border><left style="thin"><color rgb="FF334155"/></left><right style="thin"><color rgb="FF334155"/></right><top style="thin"><color rgb="FF0F2744"/></top><bottom style="medium"><color rgb="FF0F2744"/></bottom><diagonal/></border>', // 2: header
    '<border><left style="thin"><color rgb="FF94A3B8"/></left><right style="thin"><color rgb="FF94A3B8"/></right><top style="medium"><color rgb="FF1E3A5F"/></top><bottom style="double"><color rgb="FF1E3A5F"/></bottom><diagonal/></border>', // 3: total
  ];

  private xfs: string[] = [];
  private xfMap = new Map<string, number>();

  constructor() {
    // Register default font 0 and xf 0
    this.getFontId({ name: 'Calibri', size: 10, color: 'FF0F172A' });
    this.register({ font: { name: 'Calibri', size: 10, color: 'FF0F172A' } });
  }

  private getFontId(f?: FontSpec): number {
    const name = f?.name || 'Calibri';
    const size = f?.size || 10;
    const bold = Boolean(f?.bold);
    const italic = Boolean(f?.italic);
    const color = f?.color || 'FF0F172A';
    const key = `${name}|${size}|${bold}|${italic}|${color}`;
    const existing = this.fontMap.get(key);
    if (existing !== undefined) return existing;
    const xml = `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}<sz val="${size}"/><color rgb="${color}"/><name val="${escapeXml(name)}"/></font>`;
    const idx = this.fonts.length;
    this.fonts.push(xml);
    this.fontMap.set(key, idx);
    return idx;
  }

  private getFillId(argb?: string): number {
    if (!argb) return 0;
    const existing = this.fillMap.get(argb);
    if (existing !== undefined) return existing;
    const xml = `<fill><patternFill patternType="solid"><fgColor rgb="${argb}"/><bgColor indexed="64"/></patternFill></fill>`;
    const idx = this.fills.length;
    this.fills.push(xml);
    this.fillMap.set(argb, idx);
    return idx;
  }

  private getBorderId(b?: StyleSpec['border']): number {
    if (b === 'thin') return 1;
    if (b === 'header') return 2;
    if (b === 'total') return 3;
    return 0;
  }

  register(spec: StyleSpec): number {
    const fontId = this.getFontId(spec.font);
    const fillId = this.getFillId(spec.fill);
    const borderId = this.getBorderId(spec.border);
    const numFmtId = spec.numFmtId ?? 0;
    const hAlign = spec.hAlign || 'left';
    const vAlign = spec.vAlign || 'center';
    const wrapText = Boolean(spec.wrapText);
    const indent = spec.indent || 0;

    const key = `${fontId}|${fillId}|${borderId}|${numFmtId}|${hAlign}|${vAlign}|${wrapText}|${indent}`;
    const existing = this.xfMap.get(key);
    if (existing !== undefined) return existing;

    const alignAttrs = [
      `horizontal="${hAlign}"`,
      `vertical="${vAlign}"`,
      wrapText ? 'wrapText="1"' : '',
      indent > 0 ? `indent="${indent}"` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const xml = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="${fillId > 0 ? 1 : 0}" applyBorder="${borderId > 0 ? 1 : 0}" applyNumberFormat="${numFmtId > 0 ? 1 : 0}" applyAlignment="1"><alignment ${alignAttrs}/></xf>`;
    const idx = this.xfs.length;
    this.xfs.push(xml);
    this.xfMap.set(key, idx);
    return idx;
  }

  toXml(): string {
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<numFmts count="4">` +
      `<numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0"/>` +
      `<numFmt numFmtId="165" formatCode="0.0%"/>` +
      `<numFmt numFmtId="166" formatCode="#,##0"/>` +
      `<numFmt numFmtId="167" formatCode="0&quot; Projects&quot;"/>` +
      `</numFmts>` +
      `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
    );
  }
}

interface CellEntry {
  col: number;
  value?: string | number | { formula: string; result?: number };
  styleId: number;
}

interface RowEntry {
  height?: number;
  cells: Map<number, CellEntry>;
}

class SheetBuilder {
  name: string;
  tabColor?: string;
  landscape = true;
  fitToWidth = 1;
  fitToHeight = 0;
  defaultRowHeight = 20;
  colWidths: number[] = [];
  rows = new Map<number, RowEntry>();
  merges: string[] = [];
  autoFilterRef?: string;
  freezeRows = 0;
  freezeCols = 0;
  isFirstSelected = false;

  constructor(name: string, tabColor?: string) {
    // Enforce Excel 31-char sheet name limit and strip forbidden characters
    this.name = name.replace(/[:\\/?*\[\]]/g, ' ').trim().slice(0, 31);
    this.tabColor = tabColor;
  }

  setRowHeight(row: number, height: number) {
    const entry: RowEntry = this.rows.get(row) || { cells: new Map() };
    entry.height = height;
    this.rows.set(row, entry);
  }

  setCell(
    row: number,
    col: number,
    value: string | number | { formula: string; result?: number } | undefined,
    styleId: number
  ) {
    const entry: RowEntry = this.rows.get(row) || { cells: new Map() };
    entry.cells.set(col, { col, value, styleId });
    this.rows.set(row, entry);
  }

  merge(r1: number, c1: number, r2: number, c2: number, styleIdForFill?: number) {
    if (r1 !== r2 || c1 !== c2) {
      this.merges.push(`${cellRef(r1, c1)}:${cellRef(r2, c2)}`);
    }
    if (styleIdForFill !== undefined) {
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          if (r === r1 && c === c1) continue;
          const rowEntry = this.rows.get(r);
          if (!rowEntry || !rowEntry.cells.has(c)) {
            this.setCell(r, c, undefined, styleIdForFill);
          }
        }
      }
    }
  }

  toXml(): string {
    const sortedRowNums = Array.from(this.rows.keys()).sort((a, b) => a - b);
    let maxRow = 1;
    let maxCol = Math.max(1, this.colWidths.length);

    for (const rNum of sortedRowNums) {
      if (rNum > maxRow) maxRow = rNum;
      const entry = this.rows.get(rNum)!;
      for (const cNum of entry.cells.keys()) {
        if (cNum > maxCol) maxCol = cNum;
      }
    }

    const sheetPrInner = [
      this.tabColor ? `<tabColor rgb="${this.tabColor}"/>` : '',
      '<pageSetUpPr fitToPage="1"/>',
    ]
      .filter(Boolean)
      .join('');

    let paneXml = '';
    if (this.freezeRows > 0 || this.freezeCols > 0) {
      const attrs = [
        this.freezeCols > 0 ? `xSplit="${this.freezeCols}"` : '',
        this.freezeRows > 0 ? `ySplit="${this.freezeRows}"` : '',
        `topLeftCell="${cellRef(this.freezeRows + 1, this.freezeCols + 1)}"`,
        `activePane="${this.freezeCols > 0 && this.freezeRows > 0 ? 'bottomRight' : this.freezeCols > 0 ? 'topRight' : 'bottomLeft'}"`,
        'state="frozen"',
      ]
        .filter(Boolean)
        .join(' ');
      paneXml = `<pane ${attrs}/>`;
    }

    const sheetViewXml = `<sheetView${this.isFirstSelected ? ' tabSelected="1"' : ''} workbookViewId="0">${paneXml}</sheetView>`;

    const colsXml =
      this.colWidths.length > 0
        ? `<cols>${this.colWidths
            .map(
              (w, idx) =>
                `<col min="${idx + 1}" max="${idx + 1}" width="${Number(w).toFixed(2)}" customWidth="1"/>`
            )
            .join('')}</cols>`
        : '';

    const rowsXml = sortedRowNums
      .map((rNum) => {
        const entry = this.rows.get(rNum)!;
        const sortedCols = Array.from(entry.cells.keys()).sort((a, b) => a - b);
        const cellsXml = sortedCols
          .map((cNum) => {
            const cell = entry.cells.get(cNum)!;
            const ref = cellRef(rNum, cNum);
            const val = cell.value;

            if (val === undefined || val === null || val === '') {
              return `<c r="${ref}" s="${cell.styleId}"/>`;
            }
            if (typeof val === 'number') {
              if (!Number.isFinite(val)) {
                return `<c r="${ref}" s="${cell.styleId}"/>`;
              }
              return `<c r="${ref}" s="${cell.styleId}"><v>${val}</v></c>`;
            }
            if (typeof val === 'object' && 'formula' in val) {
              const resTag =
                typeof val.result === 'number' && Number.isFinite(val.result)
                  ? `<v>${val.result}</v>`
                  : '';
              return `<c r="${ref}" s="${cell.styleId}"><f>${escapeXml(val.formula)}</f>${resTag}</c>`;
            }
            return `<c r="${ref}" s="${cell.styleId}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`;
          })
          .join('');

        const htAttr =
          entry.height !== undefined ? ` ht="${entry.height}" customHeight="1"` : '';
        return `<row r="${rNum}"${htAttr}>${cellsXml}</row>`;
      })
      .join('');

    const autoFilterXml = this.autoFilterRef ? `<autoFilter ref="${this.autoFilterRef}"/>` : '';
    const mergesXml =
      this.merges.length > 0
        ? `<mergeCells count="${this.merges.length}">${this.merges
            .map((m) => `<mergeCell ref="${m}"/>`)
            .join('')}</mergeCells>`
        : '';

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheetPr>${sheetPrInner}</sheetPr>` +
      `<dimension ref="A1:${cellRef(maxRow, maxCol)}"/>` +
      `<sheetViews>${sheetViewXml}</sheetViews>` +
      `<sheetFormatPr defaultRowHeight="${this.defaultRowHeight}"/>` +
      colsXml +
      `<sheetData>${rowsXml}</sheetData>` +
      autoFilterXml +
      mergesXml +
      `<pageMargins left="0.35" right="0.35" top="0.45" bottom="0.45" header="0.2" footer="0.2"/>` +
      `<pageSetup paperSize="9" orientation="${this.landscape ? 'landscape' : 'portrait'}" fitToWidth="${this.fitToWidth}" fitToHeight="${this.fitToHeight}"/>` +
      `</worksheet>`
    );
  }
}

function assembleXlsxWorkbook(sheets: SheetBuilder[], styles: StyleRegistry): Buffer {
  const sheetOverrides = sheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    sheetOverrides +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookSheetsXml = sheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join('');

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000" activeTab="0"/></bookViews>` +
    `<sheets>${workbookSheetsXml}</sheets>` +
    `<calcPr fullCalcOnLoad="1"/>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets
      .map(
        (_s, idx) =>
          `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const zipEntries: Array<{ name: string; content: string }> = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: styles.toXml() },
  ];

  sheets.forEach((s, idx) => {
    zipEntries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: s.toXml(),
    });
  });

  return buildZipBuffer(zipEntries);
}

// =============================================================================
// MIS Formatting & Business Logic
// =============================================================================

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatOrderMonth(val: any): string {
  if (!val) return 'Unspecified';
  const d = new Date(val);
  if (isNaN(d.getTime())) return 'Unspecified';
  return `${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

function getOrderMonthSortKey(val: any): string {
  if (!val) return '0000-00';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '0000-00';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatPaymentStatusLabel(rawStatus?: string, orderValue = 0, totalPaid = 0): string {
  if (rawStatus === 'FULLY_PAID' || (orderValue > 0 && totalPaid >= orderValue)) return 'Fully Paid';
  if (rawStatus === 'ADVANCE_PAID') return 'Advance Paid';
  if (rawStatus === 'PARTIAL_PAID') return 'Partial Paid';
  return 'Pending';
}

function getPaymentStatusColors(label: string): { fill: string; font: string } {
  switch (label) {
    case 'Fully Paid':
      return { fill: 'FFD1FAE5', font: 'FF065F46' };
    case 'Advance Paid':
      return { fill: 'FFE0F2FE', font: 'FF075985' };
    case 'Partial Paid':
      return { fill: 'FFFEF3C7', font: 'FF92400E' };
    default:
      return { fill: 'FFFFE4E6', font: 'FF9F1239' };
  }
}

function getStageColors(stageKey?: string): { fill: string; font: string } {
  const s = String(stageKey || '').toUpperCase();
  if (s === 'COMPLETED') return { fill: 'FFD1FAE5', font: 'FF065F46' };
  if (s === 'TESTING' || s === 'INSTALLATION_DONE_PAYMENT_PENDING') return { fill: 'FFCCFBF1', font: 'FF115E59' };
  if (s === 'INSTALLATION') return { fill: 'FFEDE9FE', font: 'FF5B21B6' };
  if (['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'].includes(s)) {
    return { fill: 'FFE0F2FE', font: 'FF075985' };
  }
  if (['MANUFACTURING', 'PRODUCTION_IN_PROGRESS', 'ENGINEERING', 'QUALITY_CHECK'].includes(s)) {
    return { fill: 'FFFEF3C7', font: 'FF92400E' };
  }
  return { fill: 'FFF1F5F9', font: 'FF334155' };
}

function resolveTransportSummary(p: any): string {
  if (p.transportMode === 'INDIVIDUAL_VEHICLE') {
    const parts = [p.vehicleNumber, p.transporterName].filter(Boolean);
    return parts.length > 0 ? `Vehicle: ${parts.join(' - ')}` : 'Individual Vehicle';
  }
  const lr = p.vrlLrNumber || p.trackingNumber;
  return lr ? `VRL: ${lr}` : '—';
}

export async function buildProjectsMisWorkbookBuffer(options: MisExportOptions): Promise<Buffer> {
  const {
    projects,
    rawRows,
    installationRows,
    milestoneStages,
    appliedFiltersText,
    exportedByName,
    formatStageLabel,
    formatDate,
    getStageDates,
  } = options;

  const styles = new StyleRegistry();

  // Reusable Named Styles
  const S_TITLE = styles.register({
    font: { size: 15, bold: true, color: 'FFFFFFFF' },
    fill: 'FF0F2744',
    hAlign: 'left',
    indent: 1,
  });
  const S_SUBTITLE = styles.register({
    font: { size: 10, bold: true, color: 'FF1E3A8A' },
    fill: 'FFEEF2FF',
    hAlign: 'left',
    indent: 1,
  });
  const S_SECTION = styles.register({
    font: { size: 11, bold: true, color: 'FFFFFFFF' },
    fill: 'FF0F2744',
    hAlign: 'left',
    indent: 1,
  });
  const S_LEGEND = styles.register({
    font: { size: 9.5, italic: true, color: 'FF334155' },
    fill: 'FFF1F5F9',
    hAlign: 'left',
    indent: 1,
  });
  const S_HDR = styles.register({
    font: { size: 10, bold: true, color: 'FFFFFFFF' },
    fill: 'FF1E3A5F',
    border: 'header',
    hAlign: 'center',
    wrapText: true,
  });
  const S_KPI_LBL = styles.register({
    font: { size: 9, bold: true, color: 'FF334155' },
    fill: 'FFE2E8F0',
    border: 'thin',
    hAlign: 'center',
  });
  const S_TOTAL_CENTER = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'center',
  });
  const S_TOTAL_LEFT = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'left',
    indent: 1,
  });
  const S_TOTAL_PROJECTS = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'center',
    numFmtId: NUM_FMT.PROJECTS,
  });
  const S_TOTAL_INT = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'center',
    numFmtId: NUM_FMT.INT,
  });
  const S_TOTAL_INR = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'right',
    numFmtId: NUM_FMT.INR,
  });
  const S_TOTAL_INR_GREEN = styles.register({
    font: { size: 10.5, bold: true, color: 'FF065F46' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'right',
    numFmtId: NUM_FMT.INR,
  });
  const S_TOTAL_INR_AMBER = styles.register({
    font: { size: 10.5, bold: true, color: 'FF92400E' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'right',
    numFmtId: NUM_FMT.INR,
  });
  const S_TOTAL_INR_ROSE = styles.register({
    font: { size: 10.5, bold: true, color: 'FF9F1239' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'right',
    numFmtId: NUM_FMT.INR,
  });
  const S_TOTAL_PCT = styles.register({
    font: { size: 10.5, bold: true, color: 'FF0F2744' },
    fill: 'FFE0E7FF',
    border: 'total',
    hAlign: 'center',
    numFmtId: NUM_FMT.PCT,
  });

  // Pre-compute normalized MIS project records
  const misRecords = projects.map((p, idx) => {
    const customer = (p.customerId && typeof p.customerId === 'object' ? p.customerId : {}) as any;
    const effectiveOrderDate = p.orderDate || p.createdAt;
    const orderValue = Number(p.orderValue || 0);
    const liftDiscountAmount = Number(p.liftDiscountAmount || 0);
    const shaftDiscountAmount = Number(p.shaftDiscountAmount || 0);
    const discountAmount = Math.max(0, liftDiscountAmount + shaftDiscountAmount);
    const totalPaid = Number(p.totalPaid || 0);
    const balanceAmount = Math.max(
      0,
      p.balanceAmount !== undefined && p.balanceAmount !== null
        ? Number(p.balanceAmount)
        : orderValue - totalPaid
    );
    const collectionRatio = orderValue > 0 ? totalPaid / orderValue : 0;
    const paymentLabel = formatPaymentStatusLabel(p.paymentStatus, orderValue, totalPaid);
    const stageLabel = formatStageLabel(p.projectStatus);
    const assignedTl = (p.assignedTl || customer.assignedTl || '').trim() || 'Unassigned';
    const bdmOrStaff =
      (
        p.resolvedBdmName ||
        (customer.bdmId && typeof customer.bdmId === 'object' ? customer.bdmId.name : '') ||
        customer.bdmName ||
        (p.bdmId && typeof p.bdmId === 'object' ? p.bdmId.name : '') ||
        p.bdmName ||
        customer.assignedEmployee ||
        p.assignedEmployee ||
        ''
      ).trim() || 'Unassigned';
    const projectExecutive = (p.projectExecutive || p.projectManager || '').trim() || '—';
    const cityOrSite = (customer.city || p.siteAddress || customer.address || '').trim() || '—';
    const waLinked = Boolean(p.whatsappGroupId || p.whatsapp?.groupId);

    return {
      slNo: idx + 1,
      raw: p,
      customer,
      orderMonth: formatOrderMonth(effectiveOrderDate),
      orderMonthSortKey: getOrderMonthSortKey(effectiveOrderDate),
      orderDateStr: formatDate(effectiveOrderDate) || '—',
      projectCode: p.projectId || '—',
      customerCode: p.customerCode || customer.customerId || '—',
      customerName: customer.fullName || p.projectName || 'Customer',
      projectName: p.projectName || '—',
      phone: customer.phoneNumber || customer.whatsappNumber || '—',
      cityOrSite,
      liftModel: p.liftModel || '—',
      floors: p.numberOfFloors || '—',
      shaftModel: p.shaftModel || '—',
      stageKey: p.projectStatus || '',
      stageLabel,
      paymentLabel,
      orderValue,
      discountAmount,
      totalPaid,
      balanceAmount,
      collectionRatio,
      assignedTl,
      bdmOrStaff,
      projectExecutive,
      expectedDeliveryStr: p.expectedDeliveryDate ? formatDate(p.expectedDeliveryDate) : '—',
      nextUpdateStr: p.nextUpdateAt ? formatDate(p.nextUpdateAt) : '—',
      waStatus: waLinked ? 'Linked' : 'Unlinked',
      waLinked,
      quotationOfferNo: p.quotationOfferNo || '—',
      transportSummary: resolveTransportSummary(p),
      remarks: (p.notes || customer.notes || '').replace(/\s+/g, ' ').trim(),
    };
  });

  const grandOrderValue = misRecords.reduce((s, r) => s + r.orderValue, 0);
  const grandDiscountAmount = misRecords.reduce((s, r) => s + r.discountAmount, 0);
  const grandTotalPaid = misRecords.reduce((s, r) => s + r.totalPaid, 0);
  const grandBalance = misRecords.reduce((s, r) => s + r.balanceAmount, 0);
  const grandCollectionRatio = grandOrderValue > 0 ? grandTotalPaid / grandOrderValue : 0;
  const exportTimestamp = new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const sheets: SheetBuilder[] = [];

  // =========================================================================
  // SHEET 1: MIS Report (Final Management Format with AutoFilter & SUBTOTAL)
  // =========================================================================
  const wsMis = new SheetBuilder('MIS Report', 'FF0F2744');
  wsMis.isFirstSelected = true;
  wsMis.defaultRowHeight = 21;
  wsMis.colWidths = [
    7,  // A: Sl No
    13, // B: Order Month
    13, // C: Order Date
    13, // D: Project Code
    13, // E: Customer Code
    23, // F: Customer Name
    25, // G: Project / Residence Name
    16, // H: Phone Number
    20, // I: City / Site Location
    24, // J: Lift Model
    9,  // K: Floors
    16, // L: Shaft Model
    26, // M: Current Stage
    15, // N: Payment Status
    17, // O: Order Value (₹)
    17, // P: Discount Amount (₹)
    17, // Q: Amount Paid (₹)
    17, // R: Pending Balance (₹)
    13, // S: Collection %
    18, // T: Assigned TL
    18, // U: BDM / Sales Staff
    18, // V: Project Executive
    15, // W: Expected Delivery
    15, // X: Next Update Date
    14, // Y: WhatsApp Group
    18, // Z: Quotation No
    22, // AA: Transport / Tracking
    34, // AB: Remarks / Notes
  ];
  const MIS_COL_COUNT = wsMis.colWidths.length;

  // Row 1: Title Banner
  wsMis.setRowHeight(1, 32);
  wsMis.setCell(1, 1, 'ALPHA ELEVATORS — PROJECT MANAGEMENT MIS REPORT', S_TITLE);
  wsMis.merge(1, 1, 1, MIS_COL_COUNT, S_TITLE);

  // Row 2: Applied Filters & Metadata Bar
  wsMis.setRowHeight(2, 22);
  wsMis.setCell(
    2,
    1,
    `Filters Applied: ${appliedFiltersText || 'All Active Projects'}   |   Generated: ${exportTimestamp}${
      exportedByName ? `   |   Prepared By: ${exportedByName}` : ''
    }   |   Tip: Use column filter arrows (▾) below — KPI strip & Grand Total update automatically!`,
    S_SUBTITLE
  );
  wsMis.merge(2, 1, 2, MIS_COL_COUNT, S_SUBTITLE);

  wsMis.setRowHeight(3, 7);

  // Row 4: Dynamic KPI Summary Strip (SUBTOTAL formulas recalculate live on Excel AutoFilter!)
  const firstDataRow = 7;
  const lastDataRow = misRecords.length > 0 ? firstDataRow + misRecords.length - 1 : firstDataRow;
  wsMis.setRowHeight(4, 26);

  const addKpiBlock = (
    lblStart: number,
    lblEnd: number,
    valStart: number,
    valEnd: number,
    label: string,
    val: number | { formula: string; result: number },
    numFmtId: number,
    fillArgb: string,
    fontArgb: string
  ) => {
    wsMis.setCell(4, lblStart, label, S_KPI_LBL);
    wsMis.merge(4, lblStart, 4, lblEnd, S_KPI_LBL);
    const valStyle = styles.register({
      font: { size: 11, bold: true, color: fontArgb },
      fill: fillArgb,
      border: 'thin',
      hAlign: 'center',
      numFmtId,
    });
    wsMis.setCell(4, valStart, val, valStyle);
    wsMis.merge(4, valStart, 4, valEnd, valStyle);
  };

  addKpiBlock(
    1,
    2,
    3,
    3,
    'PROJECTS',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(103,D${firstDataRow}:D${lastDataRow})`, result: misRecords.length }
      : 0,
    NUM_FMT.INT,
    'FFE0E7FF',
    'FF312E81'
  );
  addKpiBlock(
    5,
    6,
    7,
    8,
    'ORDER VALUE',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,O${firstDataRow}:O${lastDataRow})`, result: grandOrderValue }
      : 0,
    NUM_FMT.INR,
    'FFE0F2FE',
    'FF0C4A6E'
  );
  addKpiBlock(
    10,
    11,
    12,
    13,
    'DISCOUNT',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,P${firstDataRow}:P${lastDataRow})`, result: grandDiscountAmount }
      : 0,
    NUM_FMT.INR,
    'FFFEF3C7',
    'FF92400E'
  );
  addKpiBlock(
    15,
    16,
    17,
    18,
    'COLLECTED',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,Q${firstDataRow}:Q${lastDataRow})`, result: grandTotalPaid }
      : 0,
    NUM_FMT.INR,
    'FFD1FAE5',
    'FF065F46'
  );
  addKpiBlock(
    20,
    21,
    22,
    23,
    'PENDING BALANCE',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,R${firstDataRow}:R${lastDataRow})`, result: grandBalance }
      : 0,
    NUM_FMT.INR,
    'FFFFE4E6',
    'FF9F1239'
  );
  addKpiBlock(
    25,
    26,
    27,
    28,
    'COLLECTION %',
    misRecords.length > 0 ? { formula: 'IF(G4>0,Q4/G4,0)', result: grandCollectionRatio } : 0,
    NUM_FMT.PCT,
    'FFCCFBF1',
    'FF115E59'
  );

  wsMis.setRowHeight(5, 7);

  // Row 6: Table Header Row (AutoFilter enabled!)
  const MIS_HEADERS = [
    'Sl No',
    'Order Month',
    'Order Date',
    'Project Code',
    'Customer Code',
    'Customer Name',
    'Project / Residence Name',
    'Phone Number',
    'City / Site Location',
    'Lift Model',
    'Floors',
    'Shaft Model',
    'Current Stage',
    'Payment Status',
    'Order Value (₹)',
    'Discount Amount (₹)',
    'Amount Paid (₹)',
    'Pending Balance (₹)',
    'Collection %',
    'Assigned TL',
    'BDM / Sales Staff',
    'Project Executive',
    'Expected Delivery',
    'Next Update Date',
    'WhatsApp Group',
    'Quotation No',
    'Transport / Tracking',
    'Remarks / Notes',
  ];
  wsMis.setRowHeight(6, 28);
  MIS_HEADERS.forEach((h, i) => wsMis.setCell(6, i + 1, h, S_HDR));

  // Data Rows (7..lastDataRow)
  misRecords.forEach((rec, i) => {
    const rowNum = firstDataRow + i;
    wsMis.setRowHeight(rowNum, 22);
    const bg = i % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

    const sLeft = styles.register({ fill: bg, border: 'thin', hAlign: 'left' });
    const sCenter = styles.register({ fill: bg, border: 'thin', hAlign: 'center' });
    const sCode = styles.register({
      font: { name: 'Consolas', size: 9.5, bold: true, color: 'FF1E3A8A' },
      fill: bg,
      border: 'thin',
      hAlign: 'center',
    });
    const sCust = styles.register({
      font: { size: 10, bold: true, color: 'FF0F172A' },
      fill: bg,
      border: 'thin',
      hAlign: 'left',
    });
    const stCol = getStageColors(rec.stageKey);
    const sStage = styles.register({
      font: { size: 9.5, bold: true, color: stCol.font },
      fill: stCol.fill,
      border: 'thin',
      hAlign: 'center',
    });
    const payCol = getPaymentStatusColors(rec.paymentLabel);
    const sPay = styles.register({
      font: { size: 9.5, bold: true, color: payCol.font },
      fill: payCol.fill,
      border: 'thin',
      hAlign: 'center',
    });
    const sOrderVal = styles.register({
      font: { size: 10, bold: true, color: 'FF0F172A' },
      fill: bg,
      border: 'thin',
      hAlign: 'right',
      numFmtId: NUM_FMT.INR,
    });
    const sDiscount = styles.register({
      font: { size: 10, bold: rec.discountAmount > 0, color: rec.discountAmount > 0 ? 'FF92400E' : 'FF64748B' },
      fill: bg,
      border: 'thin',
      hAlign: 'right',
      numFmtId: NUM_FMT.INR,
    });
    const sPaid = styles.register({
      font: { size: 10, bold: true, color: 'FF047857' },
      fill: bg,
      border: 'thin',
      hAlign: 'right',
      numFmtId: NUM_FMT.INR,
    });
    const sBal = styles.register({
      font: { size: 10, bold: rec.balanceAmount > 0, color: rec.balanceAmount > 0 ? 'FFBE123C' : 'FF64748B' },
      fill: bg,
      border: 'thin',
      hAlign: 'right',
      numFmtId: NUM_FMT.INR,
    });
    const sPct = styles.register({
      font: { size: 9.5, bold: true, color: 'FF0F766E' },
      fill: bg,
      border: 'thin',
      hAlign: 'center',
      numFmtId: NUM_FMT.PCT,
    });
    const sWa = styles.register({
      font: { size: 9.5, bold: true, color: rec.waLinked ? 'FF065F46' : 'FF9F1239' },
      fill: rec.waLinked ? 'FFD1FAE5' : 'FFFFE4E6',
      border: 'thin',
      hAlign: 'center',
    });
    const sWrap = styles.register({ fill: bg, border: 'thin', hAlign: 'left', wrapText: true });

    wsMis.setCell(rowNum, 1, rec.slNo, sCenter);
    wsMis.setCell(rowNum, 2, rec.orderMonth, sCenter);
    wsMis.setCell(rowNum, 3, rec.orderDateStr, sCenter);
    wsMis.setCell(rowNum, 4, rec.projectCode, sCode);
    wsMis.setCell(rowNum, 5, rec.customerCode, sCenter);
    wsMis.setCell(rowNum, 6, rec.customerName, sCust);
    wsMis.setCell(rowNum, 7, rec.projectName, sLeft);
    wsMis.setCell(rowNum, 8, rec.phone, sCenter);
    wsMis.setCell(rowNum, 9, rec.cityOrSite, sLeft);
    wsMis.setCell(rowNum, 10, rec.liftModel, sLeft);
    wsMis.setCell(rowNum, 11, rec.floors, sCenter);
    wsMis.setCell(rowNum, 12, rec.shaftModel, sLeft);
    wsMis.setCell(rowNum, 13, rec.stageLabel, sStage);
    wsMis.setCell(rowNum, 14, rec.paymentLabel, sPay);
    wsMis.setCell(rowNum, 15, rec.orderValue, sOrderVal);
    wsMis.setCell(rowNum, 16, rec.discountAmount, sDiscount);
    wsMis.setCell(rowNum, 17, rec.totalPaid, sPaid);
    wsMis.setCell(rowNum, 18, rec.balanceAmount, sBal);
    wsMis.setCell(
      rowNum,
      19,
      { formula: `IF(O${rowNum}>0,Q${rowNum}/O${rowNum},0)`, result: rec.collectionRatio },
      sPct
    );
    wsMis.setCell(rowNum, 20, rec.assignedTl, sCenter);
    wsMis.setCell(rowNum, 21, rec.bdmOrStaff, sLeft);
    wsMis.setCell(rowNum, 22, rec.projectExecutive, sLeft);
    wsMis.setCell(rowNum, 23, rec.expectedDeliveryStr, sCenter);
    wsMis.setCell(rowNum, 24, rec.nextUpdateStr, sCenter);
    wsMis.setCell(rowNum, 25, rec.waStatus, sWa);
    wsMis.setCell(rowNum, 26, rec.quotationOfferNo, sCenter);
    wsMis.setCell(rowNum, 27, rec.transportSummary, sLeft);
    wsMis.setCell(rowNum, 28, rec.remarks, sWrap);
  });

  // Grand Total Row (placed directly below data & OUTSIDE AutoFilter range)
  const totalRowNum = misRecords.length > 0 ? lastDataRow + 1 : firstDataRow;
  wsMis.setRowHeight(totalRowNum, 25);
  for (let c = 1; c <= MIS_COL_COUNT; c++) {
    wsMis.setCell(totalRowNum, c, undefined, S_TOTAL_CENTER);
  }
  wsMis.setCell(totalRowNum, 2, 'GRAND TOTAL', S_TOTAL_LEFT);
  wsMis.setCell(
    totalRowNum,
    4,
    misRecords.length > 0
      ? { formula: `SUBTOTAL(103,D${firstDataRow}:D${lastDataRow})`, result: misRecords.length }
      : 0,
    S_TOTAL_PROJECTS
  );
  wsMis.setCell(
    totalRowNum,
    15,
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,O${firstDataRow}:O${lastDataRow})`, result: grandOrderValue }
      : 0,
    S_TOTAL_INR
  );
  wsMis.setCell(
    totalRowNum,
    16,
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,P${firstDataRow}:P${lastDataRow})`, result: grandDiscountAmount }
      : 0,
    S_TOTAL_INR_AMBER
  );
  wsMis.setCell(
    totalRowNum,
    17,
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,Q${firstDataRow}:Q${lastDataRow})`, result: grandTotalPaid }
      : 0,
    S_TOTAL_INR_GREEN
  );
  wsMis.setCell(
    totalRowNum,
    18,
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,R${firstDataRow}:R${lastDataRow})`, result: grandBalance }
      : 0,
    S_TOTAL_INR_ROSE
  );
  wsMis.setCell(
    totalRowNum,
    19,
    misRecords.length > 0
      ? { formula: `IF(O${totalRowNum}>0,Q${totalRowNum}/O${totalRowNum},0)`, result: grandCollectionRatio }
      : 0,
    S_TOTAL_PCT
  );

  wsMis.autoFilterRef = `A6:${colIndexToLetter(MIS_COL_COUNT)}${misRecords.length > 0 ? lastDataRow : 6}`;
  wsMis.freezeRows = 6;
  sheets.push(wsMis);

  // =========================================================================
  // SHEET 2: MIS Summary (Month, Stage, TL, Staff, Payment Breakdowns)
  // =========================================================================
  const wsSummary = new SheetBuilder('MIS Summary', 'FF4F46E5');
  wsSummary.colWidths = [32, 14, 20, 20, 20, 20, 16];

  wsSummary.setRowHeight(1, 30);
  wsSummary.setCell(1, 1, 'ALPHA ELEVATORS — EXECUTIVE MIS SUMMARY DASHBOARD', S_TITLE);
  wsSummary.merge(1, 1, 1, 7, S_TITLE);

  let curRow = 3;

  // Section 1: Overview
  wsSummary.setRowHeight(curRow, 24);
  wsSummary.setCell(curRow, 1, '1. REPORT OVERVIEW & APPLIED FILTERS', S_SECTION);
  wsSummary.merge(curRow, 1, curRow, 7, S_SECTION);
  curRow++;

  const sOvLbl = styles.register({
    font: { size: 10, bold: true, color: 'FF1E293B' },
    fill: 'FFF1F5F9',
    border: 'thin',
    hAlign: 'left',
    indent: 1,
  });

  const overviewItems: Array<[string, string | number, number, string]> = [
    ['Export Date & Time', exportTimestamp, 0, 'FF0F172A'],
    ['Prepared By', exportedByName || 'Alpha Elevators CRM', 0, 'FF0F172A'],
    ['Applied Filters', appliedFiltersText || 'All Projects', 0, 'FF1E3A8A'],
    ['Total Projects', misRecords.length, NUM_FMT.INT, 'FF0F172A'],
    ['Total Order Value (₹)', grandOrderValue, NUM_FMT.INR, 'FF0F172A'],
    ['Total Discount Amount (₹)', grandDiscountAmount, NUM_FMT.INR, 'FF92400E'],
    ['Total Payment Collected (₹)', grandTotalPaid, NUM_FMT.INR, 'FF047857'],
    ['Total Pending Balance (₹)', grandBalance, NUM_FMT.INR, 'FFBE123C'],
    ['Overall Collection %', grandCollectionRatio, NUM_FMT.PCT, 'FF0F766E'],
  ];

  overviewItems.forEach(([label, val, numFmtId, color], idx) => {
    wsSummary.setRowHeight(curRow, 21);
    wsSummary.setCell(curRow, 1, label, sOvLbl);
    const valSt = styles.register({
      font: { size: 10.5, bold: idx >= 2, color },
      fill: 'FFFFFFFF',
      border: 'thin',
      hAlign: 'left',
      indent: 1,
      numFmtId,
    });
    wsSummary.setCell(curRow, 2, val, valSt);
    wsSummary.merge(curRow, 2, curRow, 7, valSt);
    curRow++;
  });
  curRow += 1;

  interface BreakdownBucket {
    label: string;
    sortKey?: string;
    count: number;
    orderValue: number;
    discount: number;
    paid: number;
    balance: number;
  }

  const aggregateBy = (
    keyFn: (r: (typeof misRecords)[number]) => { key: string; label: string; sortKey?: string },
    sortFn?: (a: BreakdownBucket, b: BreakdownBucket) => number
  ): BreakdownBucket[] => {
    const map = new Map<string, BreakdownBucket>();
    for (const r of misRecords) {
      const { key, label, sortKey } = keyFn(r);
      const existing = map.get(key) || { label, sortKey, count: 0, orderValue: 0, discount: 0, paid: 0, balance: 0 };
      existing.count += 1;
      existing.orderValue += r.orderValue;
      existing.discount += r.discountAmount;
      existing.paid += r.totalPaid;
      existing.balance += r.balanceAmount;
      map.set(key, existing);
    }
    const list = Array.from(map.values());
    if (sortFn) return list.sort(sortFn);
    return list.sort((a, b) => b.count - a.count || b.orderValue - a.orderValue);
  };

  const writeBreakdownTable = (
    sectionTitle: string,
    firstColLabel: string,
    buckets: BreakdownBucket[],
    lastColMode: 'collectionPct' | 'sharePct' = 'collectionPct'
  ) => {
    wsSummary.setRowHeight(curRow, 24);
    wsSummary.setCell(curRow, 1, sectionTitle, S_SECTION);
    wsSummary.merge(curRow, 1, curRow, 7, S_SECTION);
    curRow++;

    const hdrRow = curRow++;
    wsSummary.setRowHeight(hdrRow, 25);
    [
      firstColLabel,
      'Projects',
      'Order Value (₹)',
      'Discount Amount (₹)',
      'Collected (₹)',
      'Pending Balance (₹)',
      lastColMode === 'collectionPct' ? 'Collection %' : 'Share of Projects',
    ].forEach((h, i) => wsSummary.setCell(hdrRow, i + 1, h, S_HDR));

    const startR = curRow;
    buckets.forEach((b, i) => {
      const bg = i % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
      wsSummary.setRowHeight(curRow, 21);
      const pctVal =
        lastColMode === 'collectionPct'
          ? b.orderValue > 0
            ? b.paid / b.orderValue
            : 0
          : misRecords.length > 0
          ? b.count / misRecords.length
          : 0;

      wsSummary.setCell(
        curRow,
        1,
        b.label,
        styles.register({ font: { bold: true, color: 'FF0F172A' }, fill: bg, border: 'thin', hAlign: 'left', indent: 1 })
      );
      wsSummary.setCell(
        curRow,
        2,
        b.count,
        styles.register({ font: { bold: true, color: 'FF0F172A' }, fill: bg, border: 'thin', hAlign: 'center', numFmtId: NUM_FMT.INT })
      );
      wsSummary.setCell(
        curRow,
        3,
        b.orderValue,
        styles.register({ fill: bg, border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR })
      );
      wsSummary.setCell(
        curRow,
        4,
        b.discount,
        styles.register({ font: { color: b.discount > 0 ? 'FF92400E' : 'FF64748B' }, fill: bg, border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR })
      );
      wsSummary.setCell(
        curRow,
        5,
        b.paid,
        styles.register({ font: { color: 'FF047857' }, fill: bg, border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR })
      );
      wsSummary.setCell(
        curRow,
        6,
        b.balance,
        styles.register({ font: { color: b.balance > 0 ? 'FFBE123C' : 'FF64748B' }, fill: bg, border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR })
      );
      wsSummary.setCell(
        curRow,
        7,
        lastColMode === 'collectionPct'
          ? { formula: `IF(C${curRow}>0,E${curRow}/C${curRow},0)`, result: pctVal }
          : misRecords.length > 0
          ? { formula: `B${curRow}/${misRecords.length}`, result: pctVal }
          : 0,
        styles.register({ fill: bg, border: 'thin', hAlign: 'center', numFmtId: NUM_FMT.PCT })
      );
      curRow++;
    });

    const endR = curRow - 1;
    wsSummary.setRowHeight(curRow, 23);
    wsSummary.setCell(curRow, 1, 'TOTAL', S_TOTAL_LEFT);
    wsSummary.setCell(
      curRow,
      2,
      buckets.length > 0 ? { formula: `SUM(B${startR}:B${endR})`, result: misRecords.length } : 0,
      S_TOTAL_INT
    );
    wsSummary.setCell(
      curRow,
      3,
      buckets.length > 0 ? { formula: `SUM(C${startR}:C${endR})`, result: grandOrderValue } : 0,
      S_TOTAL_INR
    );
    wsSummary.setCell(
      curRow,
      4,
      buckets.length > 0 ? { formula: `SUM(D${startR}:D${endR})`, result: grandDiscountAmount } : 0,
      S_TOTAL_INR_AMBER
    );
    wsSummary.setCell(
      curRow,
      5,
      buckets.length > 0 ? { formula: `SUM(E${startR}:E${endR})`, result: grandTotalPaid } : 0,
      S_TOTAL_INR_GREEN
    );
    wsSummary.setCell(
      curRow,
      6,
      buckets.length > 0 ? { formula: `SUM(F${startR}:F${endR})`, result: grandBalance } : 0,
      S_TOTAL_INR_ROSE
    );
    wsSummary.setCell(
      curRow,
      7,
      lastColMode === 'collectionPct'
        ? buckets.length > 0
          ? { formula: `IF(C${curRow}>0,E${curRow}/C${curRow},0)`, result: grandCollectionRatio }
          : 0
        : misRecords.length > 0
        ? 1
        : 0,
      S_TOTAL_PCT
    );
    curRow += 2;
  };

  writeBreakdownTable(
    '2. MONTH-WISE ORDER BREAKDOWN',
    'Order Month',
    aggregateBy(
      (r) => ({ key: r.orderMonthSortKey, label: r.orderMonth, sortKey: r.orderMonthSortKey }),
      (a, b) => String(b.sortKey || '').localeCompare(String(a.sortKey || ''))
    ),
    'collectionPct'
  );

  const stageOrderIndex = new Map<string, number>(milestoneStages.map((s, idx) => [s.label, idx]));
  writeBreakdownTable(
    '3. STAGE-WISE PIPELINE BREAKDOWN',
    'Current Stage',
    aggregateBy(
      (r) => ({ key: r.stageLabel, label: r.stageLabel }),
      (a, b) => (stageOrderIndex.get(a.label) ?? 99) - (stageOrderIndex.get(b.label) ?? 99)
    ),
    'sharePct'
  );

  writeBreakdownTable(
    '4. TEAM LEAD (TL) WISE BREAKDOWN',
    'Assigned TL',
    aggregateBy((r) => ({ key: r.assignedTl, label: r.assignedTl })),
    'collectionPct'
  );

  writeBreakdownTable(
    '5. BDM / STAFF-WISE BREAKDOWN',
    'BDM / Executive',
    aggregateBy((r) => ({ key: r.bdmOrStaff, label: r.bdmOrStaff })),
    'collectionPct'
  );

  const payOrder = ['Fully Paid', 'Advance Paid', 'Partial Paid', 'Pending'];
  writeBreakdownTable(
    '6. PAYMENT STATUS BREAKDOWN',
    'Payment Status',
    aggregateBy(
      (r) => ({ key: r.paymentLabel, label: r.paymentLabel }),
      (a, b) => payOrder.indexOf(a.label) - payOrder.indexOf(b.label)
    ),
    'collectionPct'
  );

  wsSummary.freezeRows = 1;
  sheets.push(wsSummary);

  // =========================================================================
  // SHEET 3: Stage Milestone Matrix (1-Row-Per-Project Dates + AutoFilter)
  // =========================================================================
  const wsMatrix = new SheetBuilder('Stage Milestone Matrix', 'FF0D9488');
  const matrixBaseHeaders = [
    'Sl No',
    'Order Month',
    'Order Date',
    'Project Code',
    'Customer Name',
    'Current Stage',
    'Assigned TL',
    'BDM / Staff',
  ];
  const matrixHeaders = [...matrixBaseHeaders, ...milestoneStages.map((s) => s.shortLabel || s.label)];
  const matrixColCount = matrixHeaders.length;
  wsMatrix.colWidths = matrixHeaders.map((_h, i) =>
    i === 0 ? 7 : i === 4 ? 22 : i === 5 ? 24 : i < 8 ? 15 : 16
  );

  wsMatrix.setRowHeight(1, 28);
  wsMatrix.setCell(1, 1, 'ALPHA ELEVATORS — STAGE MILESTONE MATRIX (EXECUTED / SCHEDULED DATES)', S_TITLE);
  wsMatrix.merge(1, 1, 1, matrixColCount, S_TITLE);

  wsMatrix.setRowHeight(2, 19);
  wsMatrix.setCell(
    2,
    1,
    'Legend: Green = Executed Date (DD/MM/YYYY)   |   Amber "Sch:" = Scheduled Date   |   Use AutoFilter (▾) to filter any stage, TL, or month.',
    S_LEGEND
  );
  wsMatrix.merge(2, 1, 2, matrixColCount, S_LEGEND);

  wsMatrix.setRowHeight(3, 28);
  matrixHeaders.forEach((h, i) => wsMatrix.setCell(3, i + 1, h, S_HDR));

  const sExecDate = styles.register({
    font: { size: 9.5, bold: true, color: 'FF065F46' },
    fill: 'FFD1FAE5',
    border: 'thin',
    hAlign: 'center',
  });
  const sSchDate = styles.register({
    font: { size: 9, color: 'FF92400E' },
    fill: 'FFFEF3C7',
    border: 'thin',
    hAlign: 'center',
  });

  misRecords.forEach((rec, idx) => {
    const rNum = 4 + idx;
    wsMatrix.setRowHeight(rNum, 21);
    const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    const sC = styles.register({ font: { size: 9.5 }, fill: bg, border: 'thin', hAlign: 'center' });
    const sCode = styles.register({ font: { name: 'Consolas', size: 9.5, bold: true, color: 'FF1E3A8A' }, fill: bg, border: 'thin', hAlign: 'center' });
    const sName = styles.register({ font: { size: 9.5, bold: true }, fill: bg, border: 'thin', hAlign: 'left' });
    const sDash = styles.register({ font: { size: 9, color: 'FF94A3B8' }, fill: bg, border: 'thin', hAlign: 'center' });

    wsMatrix.setCell(rNum, 1, rec.slNo, sC);
    wsMatrix.setCell(rNum, 2, rec.orderMonth, sC);
    wsMatrix.setCell(rNum, 3, rec.orderDateStr, sC);
    wsMatrix.setCell(rNum, 4, rec.projectCode, sCode);
    wsMatrix.setCell(rNum, 5, rec.customerName, sName);
    wsMatrix.setCell(rNum, 6, rec.stageLabel, sC);
    wsMatrix.setCell(rNum, 7, rec.assignedTl, sC);
    wsMatrix.setCell(rNum, 8, rec.bdmOrStaff, sC);

    milestoneStages.forEach((st, stIdx) => {
      const col = matrixBaseHeaders.length + stIdx + 1;
      const datesObj = getStageDates(rec.raw, st.key, st.aliases);
      const execStr = datesObj?.executedDate ? formatDate(datesObj.executedDate) : '';
      const schStr = datesObj?.scheduleDate ? formatDate(datesObj.scheduleDate) : '';
      if (execStr) {
        wsMatrix.setCell(rNum, col, execStr, sExecDate);
      } else if (schStr) {
        wsMatrix.setCell(rNum, col, `Sch: ${schStr}`, sSchDate);
      } else {
        wsMatrix.setCell(rNum, col, '—', sDash);
      }
    });
  });

  wsMatrix.autoFilterRef = `A3:${colIndexToLetter(matrixColCount)}${misRecords.length > 0 ? 3 + misRecords.length : 3}`;
  wsMatrix.freezeRows = 3;
  wsMatrix.freezeCols = 5;
  sheets.push(wsMatrix);

  // =========================================================================
  // SHEET 4: All Stages (Raw Data) — Styled + AutoFilter
  // =========================================================================
  const wsRaw = new SheetBuilder('All Stages (Raw Data)', 'FF64748B');
  if (rawRows.length > 0) {
    const rawKeys = Object.keys(rawRows[0]);
    wsRaw.colWidths = rawKeys.map((k) => {
      let maxLen = k.length;
      const sample = Math.min(rawRows.length, 60);
      for (let r = 0; r < sample; r++) {
        const s = rawRows[r][k] !== undefined && rawRows[r][k] !== null ? String(rawRows[r][k]) : '';
        if (s.length > maxLen) maxLen = s.length;
      }
      return Math.min(Math.max(maxLen + 3, 13), 42);
    });
    wsRaw.setRowHeight(1, 26);
    rawKeys.forEach((k, i) => wsRaw.setCell(1, i + 1, k, S_HDR));

    const currencyCols = new Set([
      'Order Value',
      'Discount Amount',
      'Lift Amount',
      'Lift Base Amount',
      'Lift Discount Amount',
      'Shaft Amount',
      'Shaft Base Amount',
      'Shaft Discount Amount',
      'Advance Amount',
      'Total Paid',
      'Balance Amount',
      'Payment Requested Amount',
    ]);

    const sRawWhite = styles.register({ font: { size: 9.5 }, fill: 'FFFFFFFF', border: 'thin', hAlign: 'left' });
    const sRawAlt = styles.register({ font: { size: 9.5 }, fill: 'FFF8FAFC', border: 'thin', hAlign: 'left' });
    const sRawInrWhite = styles.register({ font: { size: 9.5 }, fill: 'FFFFFFFF', border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR });
    const sRawInrAlt = styles.register({ font: { size: 9.5 }, fill: 'FFF8FAFC', border: 'thin', hAlign: 'right', numFmtId: NUM_FMT.INR });

    rawRows.forEach((obj, idx) => {
      const rNum = idx + 2;
      const isAlt = idx % 2 === 1;
      rawKeys.forEach((k, colIdx) => {
        const rawVal = obj[k];
        const isCurrency = currencyCols.has(k) && typeof rawVal === 'number';
        const styleId = isCurrency
          ? isAlt
            ? sRawInrAlt
            : sRawInrWhite
          : isAlt
          ? sRawAlt
          : sRawWhite;
        wsRaw.setCell(
          rNum,
          colIdx + 1,
          rawVal !== undefined && rawVal !== null ? rawVal : '',
          styleId
        );
      });
    });

    wsRaw.autoFilterRef = `A1:${colIndexToLetter(rawKeys.length)}${rawRows.length + 1}`;
    wsRaw.freezeRows = 1;
  } else {
    wsRaw.colWidths = [45];
    wsRaw.setCell(1, 1, 'No project records matched the selected filters.', S_LEGEND);
  }
  sheets.push(wsRaw);

  // =========================================================================
  // SHEET 5: Installation Programme (Conditional, Styled + AutoFilter)
  // =========================================================================
  if (installationRows.length > 0) {
    const wsInst = new SheetBuilder('Installation Programme', 'FF0284C7');
    const instKeys = Object.keys(installationRows[0]);
    wsInst.colWidths = instKeys.map((k) => {
      let maxLen = k.length;
      const sample = Math.min(installationRows.length, 60);
      for (let r = 0; r < sample; r++) {
        const s = installationRows[r][k] !== undefined && installationRows[r][k] !== null ? String(installationRows[r][k]) : '';
        if (s.length > maxLen) maxLen = s.length;
      }
      return Math.min(Math.max(maxLen + 3, 13), 40);
    });
    wsInst.setRowHeight(1, 26);
    instKeys.forEach((k, i) => wsInst.setCell(1, i + 1, k, S_HDR));

    const sInstWhite = styles.register({ font: { size: 9.5 }, fill: 'FFFFFFFF', border: 'thin', hAlign: 'left' });
    const sInstAlt = styles.register({ font: { size: 9.5 }, fill: 'FFF8FAFC', border: 'thin', hAlign: 'left' });
    const sInstCenterWhite = styles.register({ font: { size: 9.5 }, fill: 'FFFFFFFF', border: 'thin', hAlign: 'center' });
    const sInstCenterAlt = styles.register({ font: { size: 9.5 }, fill: 'FFF8FAFC', border: 'thin', hAlign: 'center' });

    installationRows.forEach((obj, idx) => {
      const rNum = idx + 2;
      const isAlt = idx % 2 === 1;
      instKeys.forEach((k, colIdx) => {
        const isCenter = k === 'Sl No' || k === 'Status';
        const styleId = isCenter
          ? isAlt
            ? sInstCenterAlt
            : sInstCenterWhite
          : isAlt
          ? sInstAlt
          : sInstWhite;
        const val = obj[k];
        wsInst.setCell(rNum, colIdx + 1, val !== undefined && val !== null ? val : '', styleId);
      });
    });

    wsInst.autoFilterRef = `A1:${colIndexToLetter(instKeys.length)}${installationRows.length + 1}`;
    wsInst.freezeRows = 1;
    sheets.push(wsInst);
  }

  return assembleXlsxWorkbook(sheets, styles);
}
