import ExcelJS from 'exceljs';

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

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};

const HEADER_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF0F2744' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'medium', color: { argb: 'FF0F2744' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'medium', color: { argb: 'FF1E3A5F' } },
  left: { style: 'thin', color: { argb: 'FF94A3B8' } },
  bottom: { style: 'double', color: { argb: 'FF1E3A5F' } },
  right: { style: 'thin', color: { argb: 'FF94A3B8' } },
};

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

function applySectionHeader(ws: ExcelJS.Worksheet, rowNum: number, colCount: number, text: string) {
  ws.mergeCells(rowNum, 1, rowNum, colCount);
  const cell = ws.getCell(rowNum, 1);
  cell.value = text;
  cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2744' } };
  cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(rowNum).height = 24;
}

function styleTableHeaderRow(ws: ExcelJS.Worksheet, rowNum: number, colCount: number) {
  const row = ws.getRow(rowNum);
  row.height = 26;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = HEADER_BORDER;
  }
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

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Alpha Elevators CRM';
  workbook.lastModifiedBy = exportedByName || 'Alpha Elevators CRM';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.views = [
    {
      x: 0,
      y: 0,
      width: 24000,
      height: 14000,
      firstSheet: 0,
      activeTab: 0,
      visibility: 'visible',
    },
  ];

  // Pre-compute normalized MIS project records
  const misRecords = projects.map((p, idx) => {
    const customer = (p.customerId && typeof p.customerId === 'object' ? p.customerId : {}) as any;
    const effectiveOrderDate = p.orderDate || p.createdAt;
    const orderValue = Number(p.orderValue || 0);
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
    const bdmOrStaff = (p.assignedEmployee || customer.assignedEmployee || '').trim() || 'Unassigned';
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

  // =========================================================================
  // SHEET 1: MIS Report (Final Management Format with AutoFilter & SUBTOTAL)
  // =========================================================================
  const wsMis = workbook.addWorksheet('MIS Report', {
    properties: { defaultRowHeight: 21, tabColor: { argb: 'FF0F2744' } },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9, // A4
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
    },
  });

  const MIS_COL_COUNT = 27;
  const MIS_WIDTHS = [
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
    17, // P: Amount Paid (₹)
    17, // Q: Pending Balance (₹)
    13, // R: Collection %
    18, // S: Assigned TL
    18, // T: BDM / Sales Staff
    18, // U: Project Executive
    15, // V: Expected Delivery
    15, // W: Next Update Date
    14, // X: WhatsApp Group
    18, // Y: Quotation No
    22, // Z: Transport / Tracking
    34, // AA: Remarks / Notes
  ];
  MIS_WIDTHS.forEach((w, i) => {
    wsMis.getColumn(i + 1).width = w;
  });

  // Row 1: Title Banner
  wsMis.mergeCells(1, 1, 1, MIS_COL_COUNT);
  const titleCell = wsMis.getCell(1, 1);
  titleCell.value = 'ALPHA ELEVATORS — PROJECT MANAGEMENT MIS REPORT';
  titleCell.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2744' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsMis.getRow(1).height = 32;

  // Row 2: Applied Filters & Metadata Bar
  wsMis.mergeCells(2, 1, 2, MIS_COL_COUNT);
  const subCell = wsMis.getCell(2, 1);
  subCell.value = `Filters Applied: ${appliedFiltersText || 'All Active Projects'}   |   Generated: ${exportTimestamp}${
    exportedByName ? `   |   Prepared By: ${exportedByName}` : ''
  }   |   Tip: Use column filter arrows (▾) below — KPI cards & Grand Total update automatically!`;
  subCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E3A8A' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsMis.getRow(2).height = 22;

  wsMis.getRow(3).height = 7;

  // Row 4: Dynamic KPI Summary Strip (recalculates live with Excel AutoFilter via SUBTOTAL!)
  const firstDataRow = 7;
  const lastDataRow = misRecords.length > 0 ? firstDataRow + misRecords.length - 1 : firstDataRow;
  wsMis.getRow(4).height = 26;

  const setKpiBlock = (
    labelStartCol: number,
    labelEndCol: number,
    valStartCol: number,
    valEndCol: number,
    label: string,
    val: ExcelJS.CellValue,
    numFmt: string,
    accentFill: string,
    accentFont: string
  ) => {
    if (labelEndCol > labelStartCol) wsMis.mergeCells(4, labelStartCol, 4, labelEndCol);
    if (valEndCol > valStartCol) wsMis.mergeCells(4, valStartCol, 4, valEndCol);

    const lblCell = wsMis.getCell(4, labelStartCol);
    lblCell.value = label;
    lblCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF334155' } };
    lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    lblCell.alignment = { vertical: 'middle', horizontal: 'center' };
    for (let c = labelStartCol; c <= labelEndCol; c++) {
      wsMis.getCell(4, c).border = THIN_BORDER;
    }

    const vCell = wsMis.getCell(4, valStartCol);
    vCell.value = val;
    vCell.numFmt = numFmt;
    vCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: accentFont } };
    vCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: accentFill } };
    vCell.alignment = { vertical: 'middle', horizontal: 'center' };
    for (let c = valStartCol; c <= valEndCol; c++) {
      wsMis.getCell(4, c).border = THIN_BORDER;
    }
  };

  setKpiBlock(
    1,
    2,
    3,
    3,
    'PROJECTS',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(103,D${firstDataRow}:D${lastDataRow})`, result: misRecords.length }
      : 0,
    '#,##0',
    'FFE0E7FF',
    'FF312E81'
  );
  setKpiBlock(
    5,
    6,
    7,
    8,
    'ORDER VALUE',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,O${firstDataRow}:O${lastDataRow})`, result: grandOrderValue }
      : 0,
    '"₹"#,##0',
    'FFE0F2FE',
    'FF0C4A6E'
  );
  setKpiBlock(
    10,
    11,
    12,
    13,
    'COLLECTED',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,P${firstDataRow}:P${lastDataRow})`, result: grandTotalPaid }
      : 0,
    '"₹"#,##0',
    'FFD1FAE5',
    'FF065F46'
  );
  setKpiBlock(
    15,
    16,
    17,
    18,
    'PENDING BALANCE',
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,Q${firstDataRow}:Q${lastDataRow})`, result: grandBalance }
      : 0,
    '"₹"#,##0',
    'FFFFE4E6',
    'FF9F1239'
  );
  setKpiBlock(
    20,
    21,
    22,
    22,
    'COLLECTION %',
    misRecords.length > 0 ? { formula: 'IF(G4>0,L4/G4,0)', result: grandCollectionRatio } : 0,
    '0.0%',
    'FFCCFBF1',
    'FF115E59'
  );

  wsMis.getRow(5).height = 7;

  // Row 6: Table Header Row (with AutoFilter!)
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
  const headerRow = wsMis.getRow(6);
  MIS_HEADERS.forEach((h, i) => {
    headerRow.getCell(i + 1).value = h;
  });
  styleTableHeaderRow(wsMis, 6, MIS_COL_COUNT);

  // Data Rows (7..lastDataRow)
  misRecords.forEach((rec, i) => {
    const rowNum = firstDataRow + i;
    const row = wsMis.getRow(rowNum);
    row.height = 22;
    const isAlt = i % 2 === 1;
    const baseFill = isAlt ? 'FFF8FAFC' : 'FFFFFFFF';

    const values: ExcelJS.CellValue[] = [
      rec.slNo,
      rec.orderMonth,
      rec.orderDateStr,
      rec.projectCode,
      rec.customerCode,
      rec.customerName,
      rec.projectName,
      rec.phone,
      rec.cityOrSite,
      rec.liftModel,
      rec.floors,
      rec.shaftModel,
      rec.stageLabel,
      rec.paymentLabel,
      rec.orderValue,
      rec.totalPaid,
      rec.balanceAmount,
      { formula: `IF(O${rowNum}>0,P${rowNum}/O${rowNum},0)`, result: rec.collectionRatio },
      rec.assignedTl,
      rec.bdmOrStaff,
      rec.projectExecutive,
      rec.expectedDeliveryStr,
      rec.nextUpdateStr,
      rec.waStatus,
      rec.quotationOfferNo,
      rec.transportSummary,
      rec.remarks,
    ];

    values.forEach((val, colIdx) => {
      const c = colIdx + 1;
      const cell = row.getCell(c);
      cell.value = val;
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: baseFill } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: 'left' };

      // Column-specific formatting & color badges
      if ([1, 2, 3, 4, 5, 8, 11, 13, 14, 18, 19, 22, 23, 24, 25].includes(c)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      }
      if (c === 4) {
        cell.font = { name: 'Consolas', size: 9.5, bold: true, color: { argb: 'FF1E3A8A' } };
      } else if (c === 6) {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      } else if (c === 13) {
        const stColor = getStageColors(rec.stageKey);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: stColor.fill } };
        cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: stColor.font } };
      } else if (c === 14) {
        const payColor = getPaymentStatusColors(rec.paymentLabel);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: payColor.fill } };
        cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: payColor.font } };
      } else if (c === 15) {
        cell.numFmt = '"₹"#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
      } else if (c === 16) {
        cell.numFmt = '"₹"#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
      } else if (c === 17) {
        cell.numFmt = '"₹"#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: rec.balanceAmount > 0,
          color: { argb: rec.balanceAmount > 0 ? 'FFBE123C' : 'FF64748B' },
        };
      } else if (c === 18) {
        cell.numFmt = '0.0%';
        cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF0F766E' } };
      } else if (c === 24) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: rec.waLinked ? 'FFD1FAE5' : 'FFFFE4E6' },
        };
        cell.font = {
          name: 'Calibri',
          size: 9.5,
          bold: true,
          color: { argb: rec.waLinked ? 'FF065F46' : 'FF9F1239' },
        };
      } else if (c === 27) {
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      }
    });
  });

  // Grand Total Row (placed directly below data & OUTSIDE AutoFilter range so filtering keeps totals pinned!)
  const totalRowNum = misRecords.length > 0 ? lastDataRow + 1 : firstDataRow;
  const totalRow = wsMis.getRow(totalRowNum);
  totalRow.height = 25;
  for (let c = 1; c <= MIS_COL_COUNT; c++) {
    const cell = totalRow.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F2744' } };
    cell.border = TOTAL_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  }
  totalRow.getCell(2).value = 'GRAND TOTAL';
  totalRow.getCell(2).alignment = { vertical: 'middle', horizontal: 'left' };
  totalRow.getCell(4).value =
    misRecords.length > 0
      ? { formula: `SUBTOTAL(103,D${firstDataRow}:D${lastDataRow})`, result: misRecords.length }
      : 0;
  totalRow.getCell(4).numFmt = '0" Projects"';

  totalRow.getCell(15).value =
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,O${firstDataRow}:O${lastDataRow})`, result: grandOrderValue }
      : 0;
  totalRow.getCell(15).numFmt = '"₹"#,##0';
  totalRow.getCell(15).alignment = { vertical: 'middle', horizontal: 'right' };

  totalRow.getCell(16).value =
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,P${firstDataRow}:P${lastDataRow})`, result: grandTotalPaid }
      : 0;
  totalRow.getCell(16).numFmt = '"₹"#,##0';
  totalRow.getCell(16).alignment = { vertical: 'middle', horizontal: 'right' };
  totalRow.getCell(16).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF065F46' } };

  totalRow.getCell(17).value =
    misRecords.length > 0
      ? { formula: `SUBTOTAL(9,Q${firstDataRow}:Q${lastDataRow})`, result: grandBalance }
      : 0;
  totalRow.getCell(17).numFmt = '"₹"#,##0';
  totalRow.getCell(17).alignment = { vertical: 'middle', horizontal: 'right' };
  totalRow.getCell(17).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF9F1239' } };

  totalRow.getCell(18).value =
    misRecords.length > 0
      ? { formula: `IF(O${totalRowNum}>0,P${totalRowNum}/O${totalRowNum},0)`, result: grandCollectionRatio }
      : 0;
  totalRow.getCell(18).numFmt = '0.0%';

  // Enable Excel AutoFilter across header + data rows ONLY (excluding Grand Total row)
  wsMis.autoFilter = {
    from: { row: 6, column: 1 },
    to: { row: misRecords.length > 0 ? lastDataRow : 6, column: MIS_COL_COUNT },
  };
  wsMis.views = [{ state: 'frozen', ySplit: 6, xSplit: 0 }];

  // =========================================================================
  // SHEET 2: MIS Summary (Month-Wise, Stage-Wise, TL-Wise, Staff-Wise, Payment)
  // =========================================================================
  const wsSummary = workbook.addWorksheet('MIS Summary', {
    properties: { defaultRowHeight: 20, tabColor: { argb: 'FF4F46E5' } },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  [30, 14, 20, 20, 20, 16].forEach((w, i) => {
    wsSummary.getColumn(i + 1).width = w;
  });

  wsSummary.mergeCells(1, 1, 1, 6);
  const sumTitle = wsSummary.getCell(1, 1);
  sumTitle.value = 'ALPHA ELEVATORS — EXECUTIVE MIS SUMMARY DASHBOARD';
  sumTitle.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  sumTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2744' } };
  sumTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsSummary.getRow(1).height = 30;

  let curRow = 3;

  // Block 1: Report Overview & Applied Filters
  applySectionHeader(wsSummary, curRow++, 6, '1. REPORT OVERVIEW & APPLIED FILTERS');
  const overviewItems: Array<[string, ExcelJS.CellValue, string?]> = [
    ['Export Date & Time', exportTimestamp],
    ['Prepared By', exportedByName || 'Alpha Elevators CRM'],
    ['Applied Filters', appliedFiltersText || 'All Projects'],
    ['Total Projects', misRecords.length, '#,##0'],
    ['Total Order Value (₹)', grandOrderValue, '"₹"#,##0'],
    ['Total Payment Collected (₹)', grandTotalPaid, '"₹"#,##0'],
    ['Total Pending Balance (₹)', grandBalance, '"₹"#,##0'],
    ['Overall Collection %', grandCollectionRatio, '0.0%'],
  ];
  overviewItems.forEach(([label, val, fmt], idx) => {
    wsSummary.mergeCells(curRow, 2, curRow, 6);
    const lblC = wsSummary.getCell(curRow, 1);
    lblC.value = label;
    lblC.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
    lblC.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    lblC.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    lblC.border = THIN_BORDER;

    const valC = wsSummary.getCell(curRow, 2);
    valC.value = val;
    if (fmt) valC.numFmt = fmt;
    valC.font = {
      name: 'Calibri',
      size: 10.5,
      bold: idx >= 3,
      color: { argb: idx === 5 ? 'FF047857' : idx === 6 ? 'FFBE123C' : 'FF0F172A' },
    };
    valC.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
    valC.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    for (let c = 2; c <= 6; c++) wsSummary.getCell(curRow, c).border = THIN_BORDER;
    wsSummary.getRow(curRow).height = 21;
    curRow++;
  });

  curRow += 1;

  interface BreakdownBucket {
    label: string;
    sortKey?: string;
    count: number;
    orderValue: number;
    paid: number;
    balance: number;
  }

  const writeBreakdownTable = (
    sectionTitle: string,
    firstColLabel: string,
    buckets: BreakdownBucket[],
    lastColMode: 'collectionPct' | 'sharePct' = 'collectionPct'
  ) => {
    applySectionHeader(wsSummary, curRow++, 6, sectionTitle);
    const hdrRowNum = curRow++;
    const hdrs = [
      firstColLabel,
      'Projects',
      'Order Value (₹)',
      'Collected (₹)',
      'Pending Balance (₹)',
      lastColMode === 'collectionPct' ? 'Collection %' : 'Share of Projects',
    ];
    hdrs.forEach((h, idx) => {
      wsSummary.getCell(hdrRowNum, idx + 1).value = h;
    });
    styleTableHeaderRow(wsSummary, hdrRowNum, 6);

    const startR = curRow;
    buckets.forEach((b, i) => {
      const r = wsSummary.getRow(curRow);
      r.height = 21;
      const bg = i % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
      const pctVal =
        lastColMode === 'collectionPct'
          ? b.orderValue > 0
            ? b.paid / b.orderValue
            : 0
          : misRecords.length > 0
          ? b.count / misRecords.length
          : 0;

      const vals: ExcelJS.CellValue[] = [
        b.label,
        b.count,
        b.orderValue,
        b.paid,
        b.balance,
        lastColMode === 'collectionPct'
          ? { formula: `IF(C${curRow}>0,D${curRow}/C${curRow},0)`, result: pctVal }
          : misRecords.length > 0
          ? { formula: `B${curRow}/${misRecords.length}`, result: pctVal }
          : 0,
      ];

      vals.forEach((v, colIdx) => {
        const c = colIdx + 1;
        const cell = r.getCell(c);
        cell.value = v;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        cell.border = THIN_BORDER;
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: c === 1 || c === 2,
          color: {
            argb: c === 4 ? 'FF047857' : c === 5 && b.balance > 0 ? 'FFBE123C' : 'FF0F172A',
          },
        };
        if (c === 1) {
          cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        } else if (c === 2) {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '#,##0';
        } else if (c === 6) {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.numFmt = '0.0%';
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = '"₹"#,##0';
        }
      });
      curRow++;
    });

    const endR = curRow - 1;
    const totRow = wsSummary.getRow(curRow);
    totRow.height = 23;
    for (let c = 1; c <= 6; c++) {
      const cell = totRow.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F2744' } };
      cell.border = TOTAL_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : c === 2 || c === 6 ? 'center' : 'right' };
    }
    totRow.getCell(1).value = 'TOTAL';
    totRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    totRow.getCell(2).value =
      buckets.length > 0 ? { formula: `SUM(B${startR}:B${endR})`, result: misRecords.length } : 0;
    totRow.getCell(2).numFmt = '#,##0';
    totRow.getCell(3).value =
      buckets.length > 0 ? { formula: `SUM(C${startR}:C${endR})`, result: grandOrderValue } : 0;
    totRow.getCell(3).numFmt = '"₹"#,##0';
    totRow.getCell(4).value =
      buckets.length > 0 ? { formula: `SUM(D${startR}:D${endR})`, result: grandTotalPaid } : 0;
    totRow.getCell(4).numFmt = '"₹"#,##0';
    totRow.getCell(5).value =
      buckets.length > 0 ? { formula: `SUM(E${startR}:E${endR})`, result: grandBalance } : 0;
    totRow.getCell(5).numFmt = '"₹"#,##0';
    totRow.getCell(6).value =
      lastColMode === 'collectionPct'
        ? buckets.length > 0
          ? { formula: `IF(C${curRow}>0,D${curRow}/C${curRow},0)`, result: grandCollectionRatio }
          : 0
        : misRecords.length > 0
        ? 1
        : 0;
    totRow.getCell(6).numFmt = '0.0%';

    curRow += 2;
  };

  const aggregateBy = (
    keyFn: (r: (typeof misRecords)[number]) => { key: string; label: string; sortKey?: string },
    sortFn?: (a: BreakdownBucket, b: BreakdownBucket) => number
  ): BreakdownBucket[] => {
    const map = new Map<string, BreakdownBucket>();
    for (const r of misRecords) {
      const { key, label, sortKey } = keyFn(r);
      const existing = map.get(key) || { label, sortKey, count: 0, orderValue: 0, paid: 0, balance: 0 };
      existing.count += 1;
      existing.orderValue += r.orderValue;
      existing.paid += r.totalPaid;
      existing.balance += r.balanceAmount;
      map.set(key, existing);
    }
    const list = Array.from(map.values());
    if (sortFn) return list.sort(sortFn);
    return list.sort((a, b) => b.count - a.count || b.orderValue - a.orderValue);
  };

  // Block 2: Month-Wise Breakdown
  const monthBuckets = aggregateBy(
    (r) => ({ key: r.orderMonthSortKey, label: r.orderMonth, sortKey: r.orderMonthSortKey }),
    (a, b) => String(b.sortKey || '').localeCompare(String(a.sortKey || ''))
  );
  writeBreakdownTable('2. MONTH-WISE ORDER BREAKDOWN', 'Order Month', monthBuckets, 'collectionPct');

  // Block 3: Stage-Wise Breakdown
  const stageOrderIndex = new Map<string, number>(milestoneStages.map((s, idx) => [s.label, idx]));
  const stageBuckets = aggregateBy(
    (r) => ({ key: r.stageLabel, label: r.stageLabel }),
    (a, b) => (stageOrderIndex.get(a.label) ?? 99) - (stageOrderIndex.get(b.label) ?? 99)
  );
  writeBreakdownTable('3. STAGE-WISE PIPELINE BREAKDOWN', 'Current Stage', stageBuckets, 'sharePct');

  // Block 4: Assigned TL Breakdown
  const tlBuckets = aggregateBy((r) => ({ key: r.assignedTl, label: r.assignedTl }));
  writeBreakdownTable('4. TEAM LEAD (TL) WISE BREAKDOWN', 'Assigned TL', tlBuckets, 'collectionPct');

  // Block 5: BDM / Staff Breakdown
  const staffBuckets = aggregateBy((r) => ({ key: r.bdmOrStaff, label: r.bdmOrStaff }));
  writeBreakdownTable('5. BDM / STAFF-WISE BREAKDOWN', 'BDM / Executive', staffBuckets, 'collectionPct');

  // Block 6: Payment Status Breakdown
  const payOrder = ['Fully Paid', 'Advance Paid', 'Partial Paid', 'Pending'];
  const paymentBuckets = aggregateBy(
    (r) => ({ key: r.paymentLabel, label: r.paymentLabel }),
    (a, b) => payOrder.indexOf(a.label) - payOrder.indexOf(b.label)
  );
  writeBreakdownTable('6. PAYMENT STATUS BREAKDOWN', 'Payment Status', paymentBuckets, 'collectionPct');

  wsSummary.views = [{ state: 'frozen', ySplit: 1, xSplit: 0 }];

  // =========================================================================
  // SHEET 3: Stage Milestone Matrix (1-Row-Per-Project Milestone Dates + AutoFilter)
  // =========================================================================
  const wsMatrix = workbook.addWorksheet('Stage Milestone Matrix', {
    properties: { defaultRowHeight: 20, tabColor: { argb: 'FF0D9488' } },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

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

  wsMatrix.mergeCells(1, 1, 1, matrixColCount);
  const mxTitle = wsMatrix.getCell(1, 1);
  mxTitle.value = 'ALPHA ELEVATORS — STAGE MILESTONE MATRIX (EXECUTED / SCHEDULED DATES)';
  mxTitle.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  mxTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2744' } };
  mxTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsMatrix.getRow(1).height = 28;

  wsMatrix.mergeCells(2, 1, 2, matrixColCount);
  const mxSub = wsMatrix.getCell(2, 1);
  mxSub.value = 'Legend: Green = Executed Date (DD/MM/YYYY)   |   Amber "Sch:" = Scheduled Date   |   Use AutoFilter (▾) to filter any stage, TL, or month.';
  mxSub.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF334155' } };
  mxSub.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  mxSub.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsMatrix.getRow(2).height = 19;

  const mxHdrRow = wsMatrix.getRow(3);
  matrixHeaders.forEach((h, i) => {
    mxHdrRow.getCell(i + 1).value = h;
    wsMatrix.getColumn(i + 1).width =
      i === 0 ? 7 : i === 4 ? 22 : i === 5 ? 24 : i < 8 ? 15 : 16;
  });
  styleTableHeaderRow(wsMatrix, 3, matrixColCount);

  misRecords.forEach((rec, idx) => {
    const rNum = 4 + idx;
    const row = wsMatrix.getRow(rNum);
    row.height = 21;
    const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

    const baseVals = [
      rec.slNo,
      rec.orderMonth,
      rec.orderDateStr,
      rec.projectCode,
      rec.customerName,
      rec.stageLabel,
      rec.assignedTl,
      rec.bdmOrStaff,
    ];
    baseVals.forEach((v, i) => {
      const cell = row.getCell(i + 1);
      cell.value = v;
      cell.font = {
        name: i === 3 ? 'Consolas' : 'Calibri',
        size: 9.5,
        bold: i === 3 || i === 4,
        color: { argb: i === 3 ? 'FF1E3A8A' : 'FF0F172A' },
      };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: i === 4 ? 'left' : 'center' };
    });

    milestoneStages.forEach((st, stIdx) => {
      const col = matrixBaseHeaders.length + stIdx + 1;
      const cell = row.getCell(col);
      const datesObj = getStageDates(rec.raw, st.key, st.aliases);
      const execStr = datesObj?.executedDate ? formatDate(datesObj.executedDate) : '';
      const schStr = datesObj?.scheduleDate ? formatDate(datesObj.scheduleDate) : '';

      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      if (execStr) {
        cell.value = execStr;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
        cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF065F46' } };
      } else if (schStr) {
        cell.value = `Sch: ${schStr}`;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
        cell.font = { name: 'Calibri', size: 9, color: { argb: 'FF92400E' } };
      } else {
        cell.value = '—';
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        cell.font = { name: 'Calibri', size: 9, color: { argb: 'FF94A3B8' } };
      }
    });
  });

  wsMatrix.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: misRecords.length > 0 ? 3 + misRecords.length : 3, column: matrixColCount },
  };
  wsMatrix.views = [{ state: 'frozen', ySplit: 3, xSplit: 5 }];

  // =========================================================================
  // SHEET 4: All Stages (Raw Data) — Styled + AutoFilter Preserved
  // =========================================================================
  const wsRaw = workbook.addWorksheet('All Stages (Raw Data)', {
    properties: { defaultRowHeight: 19, tabColor: { argb: 'FF64748B' } },
  });

  if (rawRows.length > 0) {
    const rawKeys = Object.keys(rawRows[0]);
    const rawHdrRow = wsRaw.getRow(1);
    rawKeys.forEach((k, i) => {
      rawHdrRow.getCell(i + 1).value = k;
      let maxLen = k.length;
      const sample = Math.min(rawRows.length, 60);
      for (let r = 0; r < sample; r++) {
        const s = rawRows[r][k] !== undefined && rawRows[r][k] !== null ? String(rawRows[r][k]) : '';
        if (s.length > maxLen) maxLen = s.length;
      }
      wsRaw.getColumn(i + 1).width = Math.min(Math.max(maxLen + 3, 13), 42);
    });
    styleTableHeaderRow(wsRaw, 1, rawKeys.length);

    const currencyCols = new Set([
      'Order Value',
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

    rawRows.forEach((obj, idx) => {
      const r = wsRaw.getRow(idx + 2);
      const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
      rawKeys.forEach((k, colIdx) => {
        const cell = r.getCell(colIdx + 1);
        cell.value = obj[k] !== undefined && obj[k] !== null ? obj[k] : '';
        cell.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF0F172A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        cell.border = THIN_BORDER;
        if (currencyCols.has(k) && typeof obj[k] === 'number') {
          cell.numFmt = '"₹"#,##0';
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
        }
      });
    });

    wsRaw.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: rawRows.length + 1, column: rawKeys.length },
    };
    wsRaw.views = [{ state: 'frozen', ySplit: 1, xSplit: 0 }];
  } else {
    wsRaw.getCell(1, 1).value = 'No project records matched the selected filters.';
  }

  // =========================================================================
  // SHEET 5: Installation Programme (Conditional, Styled + AutoFilter)
  // =========================================================================
  if (installationRows.length > 0) {
    const wsInst = workbook.addWorksheet('Installation Programme', {
      properties: { defaultRowHeight: 19, tabColor: { argb: 'FF0284C7' } },
    });
    const instKeys = Object.keys(installationRows[0]);
    const instHdrRow = wsInst.getRow(1);
    instKeys.forEach((k, i) => {
      instHdrRow.getCell(i + 1).value = k;
      let maxLen = k.length;
      const sample = Math.min(installationRows.length, 60);
      for (let r = 0; r < sample; r++) {
        const s = installationRows[r][k] !== undefined && installationRows[r][k] !== null ? String(installationRows[r][k]) : '';
        if (s.length > maxLen) maxLen = s.length;
      }
      wsInst.getColumn(i + 1).width = Math.min(Math.max(maxLen + 3, 13), 40);
    });
    styleTableHeaderRow(wsInst, 1, instKeys.length);

    installationRows.forEach((obj, idx) => {
      const r = wsInst.getRow(idx + 2);
      const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
      instKeys.forEach((k, colIdx) => {
        const cell = r.getCell(colIdx + 1);
        cell.value = obj[k] !== undefined && obj[k] !== null ? obj[k] : '';
        cell.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF0F172A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: 'middle', horizontal: k === 'Sl No' || k === 'Status' ? 'center' : 'left' };
      });
    });

    wsInst.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: installationRows.length + 1, column: instKeys.length },
    };
    wsInst.views = [{ state: 'frozen', ySplit: 1, xSplit: 0 }];
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
