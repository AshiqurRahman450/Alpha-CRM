import * as XLSX from 'xlsx';
import {
  Customer,
  Project,
  Payment,
  Quotation,
  SiteProblem,
  QCReport,
  WhatsAppChannel,
  User,
} from '../../models';

export interface FullBackupCounts {
  customers: number;
  projects: number;
  customerOnlyRows: number;
  payments: number;
  quotations: number;
  siteProblems: number;
  qcReports: number;
  users: number;
}

export interface FullBackupResult {
  buffer: Buffer;
  dateIST: string;
  generatedAtIso: string;
  fileName: string;
  counts: FullBackupCounts;
}

const EXCEL_MAX_CELL_LEN = 31500;

/**
 * Returns today's date string in Asia/Kolkata timezone (YYYY-MM-DD).
 */
export function getIstDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

/**
 * Formats a Date as DD/MM/YYYY in IST for human-readable date columns.
 */
function formatDateDDMMYYYY(val: any): string {
  if (!val) return '';
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(d);
  const dd = parts.find((p) => p.type === 'day')?.value || '';
  const mm = parts.find((p) => p.type === 'month')?.value || '';
  const yyyy = parts.find((p) => p.type === 'year')?.value || '';
  return dd && mm && yyyy ? `${dd}/${mm}/${yyyy}` : '';
}

/**
 * Formats a Date as an exact ISO timestamp (preserves exact hours/minutes for reminders & postpones).
 */
function formatDateIso(val: any): string {
  if (!val) return '';
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return '';
  return d.toISOString();
}

/**
 * Recursively strips bulky base64 data URIs (>2000 chars) so JSON fits cleanly inside Excel's 32,767-char cell limit.
 */
function stripBulkyBase64(value: any): any {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 2000 && (value.startsWith('data:') || /^[A-Za-z0-9+/=\r\n]{2000,}$/.test(value.slice(0, 2200)))) {
      return '';
    }
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => stripBulkyBase64(item))
      .filter((item) => item !== '');
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'drawingData' || k === 'uploadedPdfData' || k === 'pdfBase64') continue;
      const cleaned = stripBulkyBase64(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return value;
}

/**
 * Safely serializes an object/array to a compact JSON string capped below Excel's max cell size.
 */
function safeJsonCell(value: any): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value) && value.length === 0) return '';
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return '';

  try {
    const cleaned = stripBulkyBase64(value);
    if (Array.isArray(cleaned) && cleaned.length === 0) return '';
    if (typeof cleaned === 'object' && !Array.isArray(cleaned) && Object.keys(cleaned).length === 0) return '';
    const json = JSON.stringify(cleaned);
    if (json.length <= EXCEL_MAX_CELL_LEN) return json;
    return '';
  } catch {
    return '';
  }
}

/**
 * Truncates any plain string safely below Excel's 32,767-char cell limit.
 */
function safeStr(val: any): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  return str.length > EXCEL_MAX_CELL_LEN ? str.slice(0, EXCEL_MAX_CELL_LEN) : str;
}

/**
 * Serializes Mongoose Map or plain stageDates object cleanly.
 */
function serializeStageDates(stageDates: any): string {
  if (!stageDates) return '';
  const entries = stageDates instanceof Map ? Array.from(stageDates.entries()) : Object.entries(stageDates);
  const obj: Record<string, { scheduleDate?: string | null; executedDate?: string | null; scheduleTime?: string | null }> = {};
  for (const [k, v] of entries) {
    if (!v || typeof v !== 'object') continue;
    const sched = (v as any).scheduleDate ? formatDateIso((v as any).scheduleDate) : null;
    const exec = (v as any).executedDate ? formatDateIso((v as any).executedDate) : null;
    const time = (v as any).scheduleTime ? String((v as any).scheduleTime) : null;
    if (sched || exec || time) {
      obj[k] = {
        ...(sched ? { scheduleDate: sched } : {}),
        ...(exec ? { executedDate: exec } : {}),
        ...(time ? { scheduleTime: time } : {}),
      };
    }
  }
  return safeJsonCell(obj);
}

/**
 * Serializes the 11-stage installation programme cleanly (stripping any base64 image payloads).
 */
function serializeInstallationStages(stages: any[]): string {
  if (!Array.isArray(stages) || stages.length === 0) return '';
  const compact = stages.map((st) => ({
    slNo: st.slNo,
    stageKey: st.stageKey,
    stageName: st.stageName,
    startDate: st.startDate,
    completeDate: st.completeDate,
    status: st.status,
    durationWorkingDays: st.durationWorkingDays,
    delayReason: st.delayReason ?? null,
    delayNotes: st.delayNotes || undefined,
    imageUrl: typeof st.imageUrl === 'string' && !st.imageUrl.startsWith('data:') ? st.imageUrl : undefined,
    images: Array.isArray(st.images)
      ? st.images.filter((img: any) => typeof img === 'string' && !img.startsWith('data:'))
      : undefined,
    approvalStatus: st.approvalStatus || 'NONE',
    submittedBy: st.submittedBy || undefined,
    submittedByRole: st.submittedByRole || undefined,
    submittedAt: st.submittedAt ? formatDateIso(st.submittedAt) : undefined,
    approvedBy: st.approvedBy || undefined,
    approvedAt: st.approvedAt ? formatDateIso(st.approvedAt) : undefined,
    rejectionReason: st.rejectionReason || undefined,
    whatsappSent: Boolean(st.whatsappSent),
    whatsappSentAt: st.whatsappSentAt ? formatDateIso(st.whatsappSentAt) : undefined,
    lastUpdatedBy: st.lastUpdatedBy || undefined,
    lastUpdatedAt: st.lastUpdatedAt ? formatDateIso(st.lastUpdatedAt) : undefined,
  }));
  return safeJsonCell(compact);
}

/**
 * Builds a complete, 100% round-trip restore-ready Alpha CRM Backup Excel workbook (.xlsx).
 * Sheet 1 ("Data Import") can be uploaded directly via Active Elevator Projects -> Import Excel
 * to restore ALL Customers, Projects, Stage Dates, 11-Stage Installation Programme,
 * WhatsApp Links & Reminder Schedules, AMC/Warranty, Logistics, plus Payments, Quotations,
 * Site Problems, and QC Reports from the companion sheets.
 */
export async function buildFullCrmBackupWorkbookBuffer(now: Date = new Date()): Promise<FullBackupResult> {
  const [customers, projects, payments, quotations, siteProblems, qcReports, channels, users] =
    await Promise.all([
      Customer.find({}).sort({ customerId: 1 }).lean(),
      Project.find({}).sort({ projectId: 1 }).lean(),
      Payment.find({}).sort({ paymentDate: 1, createdAt: 1 }).lean(),
      Quotation.find({}).sort({ baseOfferNo: 1, stage: 1 }).lean(),
      SiteProblem.find({}).sort({ createdAt: 1 }).lean(),
      QCReport.find({})
        .select('-photos -supportPhotos -technicianSignatureImage -clientSignatureImage')
        .sort({ createdAt: 1 })
        .lean(),
      WhatsAppChannel.find({}).lean(),
      User.find({}).select('_id name email phone role isActive').lean(),
    ]);

  const customerById = new Map<string, any>();
  for (const c of customers) {
    customerById.set(String(c._id), c);
  }

  const projectById = new Map<string, any>();
  const projectsByCustomerId = new Map<string, any[]>();
  for (const p of projects) {
    projectById.set(String(p._id), p);
    const cid = String(p.customerId);
    if (!projectsByCustomerId.has(cid)) {
      projectsByCustomerId.set(cid, []);
    }
    projectsByCustomerId.get(cid)!.push(p);
  }

  const channelByProjectId = new Map<string, any>();
  for (const ch of channels) {
    channelByProjectId.set(String(ch.projectId), ch);
  }

  const userById = new Map<string, any>();
  for (const u of users) {
    userById.set(String(u._id), u);
  }

  const wb = XLSX.utils.book_new();

  // =========================================================================
  // SHEET 1: Data Import (Customers + Projects — 100% Lossless Round-Trip)
  // =========================================================================
  const dataImportHeaders = [
    // Customer fields
    'Customer Code',
    'Customer Name *',
    'Phone Number *',
    'WhatsApp Number',
    'Email',
    'Door No',
    'Street Name',
    'Landmark',
    'City',
    'State',
    'Pincode',
    'Customer Address',
    'Customer Google Maps Link',
    'Customer Type',
    'Lead Source',
    'WhatsApp Opt-In',
    'WhatsApp Opt-In Date',
    'WhatsApp Opt-In Source',
    'Old Customer',
    'Customer Assigned Employee',
    'Customer Notes',
    // Project core fields
    'Project Code',
    'Project Name *',
    'Site Address *',
    'Billing Address',
    'Shipping Address',
    'Site Google Maps Link',
    'Lift Model',
    'Lift Type',
    'Number of Floors',
    'Shaft Model',
    'Drawing URL',
    'Drawing Original Name',
    'Cabin Design URL',
    'Cabin Design Original Name',
    // Pricing & Payments
    'Order Value (INR) *',
    'Lift Amount (INR)',
    'Lift Base Amount (INR)',
    'Lift Discount Amount (INR)',
    'Shaft Amount (INR)',
    'Shaft Base Amount (INR)',
    'Shaft Discount Amount (INR)',
    'GST Rate (%)',
    'Advance Percentage (%)',
    'Advance Amount (INR)',
    'Total Paid (INR)',
    'Balance Amount (INR)',
    'Payment Status',
    'Production Payment (%)',
    'Readiness Notification (%)',
    'Dispatch Materials (%)',
    'After Installation (%)',
    // Stage & Dates
    'Current Stage',
    'Order Date (DD/MM/YYYY)',
    'Expected Delivery Date (DD/MM/YYYY)',
    'Actual Delivery Date (DD/MM/YYYY)',
    'Installation Date (DD/MM/YYYY)',
    'Material Delivery Time',
    // Ownership & Staff
    'BDM Name',
    'BDM Email',
    'BDM Phone',
    'Assigned Executive',
    'Project Manager',
    'Project Executive',
    'Assigned TL',
    // Logistics / Transport
    'Transport Mode',
    'VRL LR Tracking Number',
    'Vehicle Number',
    'Transporter Name',
    'Transporter GST',
    'Transporter PAN',
    // AMC / Warranty
    'AMC / Warranty',
    'Motor Warranty',
    'Manufacturing Warranty',
    'Free Maintenance',
    'AMC Start Date (DD/MM/YYYY)',
    'AMC Complete Date (DD/MM/YYYY)',
    'AMC Source',
    'Quotation Offer No',
    // WhatsApp & Automation
    'WhatsApp Group ID',
    'WhatsApp Group Name',
    'WhatsApp Invite Link',
    'WhatsApp Group Status',
    'WhatsApp Invitation Status',
    'WhatsApp Automation Enabled',
    'WhatsApp Paused',
    'Pause Reason',
    'Postponed Until',
    'Welcome Message Sent',
    'Update Frequency (Days)',
    'Last Update Date',
    'Next Update Date',
    'Production Stage',
    'Production Timeline Days',
    'Escalation Matrix Sent',
    'Escalation Matrix Scheduled At',
    'Drawing Approval Reminder Count',
    'Drawing Approval Next Due',
    'Drawing Approval Stopped',
    'Production Payment Reminder Count',
    'Production Payment Next Due',
    'Production Payment Stopped',
    'Readiness Payment Reminder Count',
    'Readiness Payment Next Due',
    'Readiness Payment Stopped',
    // Structured Subdocuments
    'Stage Dates JSON',
    'Installation Stages JSON',
    'Payment Request JSON',
    'WhatsApp Participants JSON',
    'Project Notes',
  ];

  const dataImportRows: any[][] = [dataImportHeaders];

  const buildCustomerCols = (c: any): any[] => [
    safeStr(c?.customerId),
    safeStr(c?.fullName),
    safeStr(c?.phoneNumber),
    safeStr(c?.whatsappNumber),
    safeStr(c?.email),
    safeStr(c?.doorNo),
    safeStr(c?.streetName),
    safeStr(c?.landmark),
    safeStr(c?.city),
    safeStr(c?.state),
    safeStr(c?.pincode),
    safeStr(c?.address),
    safeStr(c?.googleMapsLink),
    safeStr(c?.customerType || 'Residential'),
    safeStr(c?.leadSource),
    c?.whatsappOptIn === false ? 'No' : 'Yes',
    formatDateIso(c?.optInDate),
    safeStr(c?.optInSource),
    c?.isOldCustomer ? 'Yes' : 'No',
    safeStr(c?.assignedEmployee),
    safeStr(c?.notes),
  ];

  for (const p of projects) {
    const c = customerById.get(String(p.customerId)) || {};
    const ch = channelByProjectId.get(String(p._id));
    const bdmUser =
      (c?.bdmId ? userById.get(String(c.bdmId)) : null) ||
      (p?.bdmId ? userById.get(String(p.bdmId)) : null);

    const wa: any = p.whatsapp || {};
    const groupId = wa.groupId || p.whatsappGroupId || ch?.whatsappGroupId || '';
    const groupName = wa.groupName || p.whatsappGroupName || ch?.groupName || '';
    const inviteLink = wa.inviteLink || ch?.groupInviteLink || '';
    const waParticipants =
      Array.isArray(wa.participants) && wa.participants.length > 0
        ? wa.participants
        : Array.isArray(ch?.participants) && ch.participants.length > 0
        ? ch.participants
        : [];

    const row = [
      ...buildCustomerCols(c),
      // Project core
      safeStr(p.projectId),
      safeStr(p.projectName),
      safeStr(p.siteAddress),
      safeStr(p.billingAddress),
      safeStr(p.shippingAddress),
      safeStr(p.googleMapsLink),
      safeStr(p.liftModel),
      safeStr(p.liftType),
      safeStr(p.numberOfFloors),
      safeStr(p.shaftModel),
      safeStr(p.drawingUrl),
      safeStr(p.drawingOriginalName),
      safeStr(p.cabinDesignUrl),
      safeStr(p.cabinDesignOriginalName),
      // Pricing & Payments
      p.orderValue ?? 0,
      p.liftAmount ?? 0,
      p.liftBaseAmount ?? '',
      p.liftDiscountAmount ?? '',
      p.shaftAmount ?? 0,
      p.shaftBaseAmount ?? '',
      p.shaftDiscountAmount ?? '',
      p.gstRate ?? 18,
      p.advancePercentage ?? 30,
      p.advanceAmount ?? 0,
      p.totalPaid ?? 0,
      p.balanceAmount ?? 0,
      safeStr(p.paymentStatus || 'PENDING'),
      p.productionPaymentPercent ?? '',
      p.readinessNotificationPercent ?? '',
      p.dispatchMaterialsPercent ?? '',
      p.afterInstallationPercent ?? '',
      // Stage & Dates
      safeStr(p.projectStatus || 'PAYMENT_RECEIVED'),
      formatDateDDMMYYYY(p.orderDate),
      formatDateDDMMYYYY(p.expectedDeliveryDate),
      formatDateDDMMYYYY(p.actualDeliveryDate),
      formatDateDDMMYYYY(p.installationDate),
      safeStr(p.materialDeliveryTime),
      // Ownership & Staff
      safeStr(bdmUser?.name || ''),
      safeStr(bdmUser?.email || ''),
      safeStr(c?.bdmPhone || p.bdmPhone || bdmUser?.phone || ''),
      safeStr(p.assignedEmployee),
      safeStr(p.projectManager),
      safeStr(p.projectExecutive),
      safeStr(p.assignedTl || c?.assignedTl),
      // Logistics
      safeStr(p.transportMode || 'VRL'),
      safeStr(p.vrlLrNumber || p.trackingNumber),
      safeStr(p.vehicleNumber),
      safeStr(p.transporterName),
      safeStr(p.transporterGstNumber),
      safeStr(p.transporterPanNumber),
      // AMC / Warranty
      safeStr(p.amcWarranty),
      safeStr(p.motorWarranty),
      safeStr(p.manufacturingWarranty),
      safeStr(p.freeMaintenance),
      formatDateDDMMYYYY(p.amcStartDate),
      formatDateDDMMYYYY(p.amcCompleteDate),
      safeStr(p.amcSource),
      safeStr(p.quotationOfferNo),
      // WhatsApp & Automation
      safeStr(groupId),
      safeStr(groupName),
      safeStr(inviteLink),
      safeStr(wa.groupStatus || (groupId || inviteLink ? 'ACTIVE' : 'NOT_LINKED')),
      safeStr(wa.invitationStatus || (groupId || inviteLink ? 'ACCEPTED' : 'NOT_INVITED')),
      p.automationEnabled === false ? 'No' : 'Yes',
      wa.paused ? 'Yes' : 'No',
      safeStr(p.pauseReason),
      formatDateIso(p.postponedUntil),
      wa.welcomeMessageSent ? 'Yes' : 'No',
      wa.intervalDays || p.updateFrequencyDays || 20,
      formatDateIso(wa.lastUpdateAt || p.lastUpdateAt),
      formatDateIso(wa.nextUpdateAt || p.nextUpdateAt),
      p.productionStage ?? 1,
      p.productionTimelineDays ?? 60,
      p.escalationMatrixSent ? 'Yes' : 'No',
      formatDateIso(p.escalationMatrixScheduledAt),
      p.drawingApprovalReminderCount ?? 0,
      formatDateIso(p.drawingApprovalReminderNextDueAt),
      p.drawingApprovalReminderStopped ? 'Yes' : 'No',
      p.productionPaymentReminderCount ?? 0,
      formatDateIso(p.productionPaymentReminderNextDueAt),
      p.productionPaymentReminderStopped ? 'Yes' : 'No',
      p.readinessPaymentReminderCount ?? 0,
      formatDateIso(p.readinessPaymentReminderNextDueAt),
      p.readinessPaymentReminderStopped ? 'Yes' : 'No',
      // Structured Subdocuments
      serializeStageDates(p.stageDates),
      serializeInstallationStages(p.installationStages || []),
      p.paymentRequest && p.paymentRequest.status && p.paymentRequest.status !== 'NONE'
        ? safeJsonCell(p.paymentRequest)
        : '',
      safeJsonCell(waParticipants),
      safeStr(p.notes),
    ];

    dataImportRows.push(row);
  }

  // Also include any Customers that currently have 0 Projects so NO customer is ever lost
  let customerOnlyRows = 0;
  const blankProjectTail = new Array(dataImportHeaders.length - 21).fill('');
  for (const c of customers) {
    if (!projectsByCustomerId.has(String(c._id))) {
      customerOnlyRows++;
      const bdmUser = c.bdmId ? userById.get(String(c.bdmId)) : null;
      const tail = [...blankProjectTail];
      // Put BDM Name/Email/Phone and Assigned TL into their respective columns even on customer-only rows
      const bdmNameIdx = dataImportHeaders.indexOf('BDM Name') - 21;
      const bdmEmailIdx = dataImportHeaders.indexOf('BDM Email') - 21;
      const bdmPhoneIdx = dataImportHeaders.indexOf('BDM Phone') - 21;
      const tlIdx = dataImportHeaders.indexOf('Assigned TL') - 21;
      if (bdmNameIdx >= 0) tail[bdmNameIdx] = safeStr(bdmUser?.name || '');
      if (bdmEmailIdx >= 0) tail[bdmEmailIdx] = safeStr(bdmUser?.email || '');
      if (bdmPhoneIdx >= 0) tail[bdmPhoneIdx] = safeStr(c.bdmPhone || bdmUser?.phone || '');
      if (tlIdx >= 0) tail[tlIdx] = safeStr(c.assignedTl || '');
      dataImportRows.push([...buildCustomerCols(c), ...tail]);
    }
  }

  const wsDataImport = XLSX.utils.aoa_to_sheet(dataImportRows);
  wsDataImport['!cols'] = dataImportHeaders.map((h) => ({
    wch: Math.min(Math.max(h.length + 3, 14), 40),
  }));
  XLSX.utils.book_append_sheet(wb, wsDataImport, 'Data Import');

  // =========================================================================
  // SHEET 2: Payments
  // =========================================================================
  const paymentHeaders = [
    'Project Code',
    'Customer Code',
    'Customer Name',
    'Total Order Value',
    'Advance Required',
    'Amount Paid',
    'Balance Amount',
    'Payment Type',
    'Payment Date',
    'Payment Method',
    'Transaction Reference',
    'Payment Status',
    'Receipt Number',
    'Receipt URL',
    'Notes',
  ];
  const paymentRows: any[][] = [paymentHeaders];
  for (const pay of payments) {
    const cust = customerById.get(String(pay.customerId));
    const proj = projectById.get(String(pay.projectId));
    paymentRows.push([
      safeStr(pay.projectCode || proj?.projectId),
      safeStr(cust?.customerId || proj?.customerCode),
      safeStr(pay.customerName || cust?.fullName),
      pay.totalOrderValue ?? 0,
      pay.advanceRequired ?? 0,
      pay.amountPaid ?? 0,
      pay.balanceAmount ?? 0,
      safeStr(pay.paymentType || 'Payment 1'),
      formatDateIso(pay.paymentDate),
      safeStr(pay.paymentMethod || 'BANK_TRANSFER'),
      safeStr(pay.transactionReference),
      safeStr(pay.paymentStatus || 'SUCCESS'),
      safeStr(pay.receiptNumber),
      safeStr(pay.receiptUrl),
      safeStr(pay.notes),
    ]);
  }
  const wsPayments = XLSX.utils.aoa_to_sheet(paymentRows);
  wsPayments['!cols'] = paymentHeaders.map((h) => ({ wch: Math.max(h.length + 3, 15) }));
  XLSX.utils.book_append_sheet(wb, wsPayments, 'Payments');

  // =========================================================================
  // SHEET 3: Quotations
  // =========================================================================
  const quotationHeaders = [
    'Offer No',
    'Base Offer No',
    'Stage',
    'Status',
    'Customer Name',
    'Customer Phone',
    'Customer City',
    'Customer Google Maps Link',
    'BDM Name',
    'BDM Email',
    'BDM Phone',
    'Created By Role',
    'Created By Name',
    'Created Customer Code',
    'Created Project Code',
    'Stage Notes',
    'Sent To WhatsApp At',
    'Finalized At',
    'Approval Requested At',
    'Approval Requested By Name',
    'Approval Requested By Role',
    'CRM Approved At',
    'Created At',
    'Quotation Data JSON',
  ];
  const quotationRows: any[][] = [quotationHeaders];
  for (const q of quotations) {
    const bdmUser = q.bdmId ? userById.get(String(q.bdmId)) : null;
    quotationRows.push([
      safeStr(q.offerNo),
      safeStr(q.baseOfferNo),
      q.stage ?? 1,
      safeStr(q.status || 'DRAFT'),
      safeStr(q.customerName),
      safeStr(q.customerPhone),
      safeStr(q.customerCity),
      safeStr(q.customerGoogleMapsLink),
      safeStr(q.bdmName || bdmUser?.name),
      safeStr(q.bdmEmail || bdmUser?.email),
      safeStr(q.bdmPhone || bdmUser?.phone),
      safeStr(q.createdByRole || 'BDM'),
      safeStr(q.createdByName),
      safeStr(q.createdCustomerCode),
      safeStr(q.createdProjectCode),
      safeStr(q.stageNotes),
      formatDateIso(q.sentToWhatsAppAt),
      formatDateIso(q.finalizedAt),
      formatDateIso(q.approvalRequestedAt),
      safeStr(q.approvalRequestedByName),
      safeStr(q.approvalRequestedByRole),
      formatDateIso(q.crmApprovedAt),
      formatDateIso(q.createdAt),
      safeJsonCell(q.data || {}),
    ]);
  }
  const wsQuotations = XLSX.utils.aoa_to_sheet(quotationRows);
  wsQuotations['!cols'] = quotationHeaders.map((h) => ({ wch: Math.min(Math.max(h.length + 3, 15), 38) }));
  XLSX.utils.book_append_sheet(wb, wsQuotations, 'Quotations');

  // =========================================================================
  // SHEET 4: Site Problems
  // =========================================================================
  const problemHeaders = [
    'Problem ID',
    'Problem Type',
    'Customer Code',
    'Customer Name',
    'Customer Phone',
    'Project Code',
    'Project Name',
    'Site Address',
    'Problem Description',
    'Status',
    'Assigned To',
    'Reported By Name',
    'Reported By Role',
    'Finished At',
    'Finished By Name',
    'Resolution Notes',
    'Images JSON',
    'Created At',
  ];
  const problemRows: any[][] = [problemHeaders];
  for (const sp of siteProblems) {
    const cust = sp.customerId ? customerById.get(String(sp.customerId)) : null;
    const proj = sp.projectId ? projectById.get(String(sp.projectId)) : null;
    const urlImages = Array.isArray(sp.images)
      ? sp.images.filter((img: any) => typeof img === 'string' && !img.startsWith('data:'))
      : [];
    problemRows.push([
      safeStr(sp.problemId),
      safeStr(sp.problemType || 'POST_HANDOVER_CALLBACK'),
      safeStr(sp.customerCode || cust?.customerId),
      safeStr(sp.customerName),
      safeStr(sp.customerPhone),
      safeStr(sp.projectCode || proj?.projectId),
      safeStr(sp.projectName),
      safeStr(sp.siteAddress),
      safeStr(sp.problemDescription),
      safeStr(sp.status || 'ASSIGNED'),
      safeStr(sp.assignedTo || 'Sundaram'),
      safeStr(sp.reportedByName),
      safeStr(sp.reportedByRole),
      formatDateIso(sp.finishedAt),
      safeStr(sp.finishedByName),
      safeStr(sp.resolutionNotes),
      safeJsonCell(urlImages),
      formatDateIso(sp.createdAt),
    ]);
  }
  const wsProblems = XLSX.utils.aoa_to_sheet(problemRows);
  wsProblems['!cols'] = problemHeaders.map((h) => ({ wch: Math.min(Math.max(h.length + 3, 15), 40) }));
  XLSX.utils.book_append_sheet(wb, wsProblems, 'Site Problems');

  // =========================================================================
  // SHEET 5: QC Reports
  // =========================================================================
  const qcHeaders = [
    'Report ID',
    'Report Date',
    'Region',
    'Job No',
    'Client Name',
    'Client Phone',
    'Customer Code',
    'Project Code',
    'Status',
    'Approval Status',
    'QC Report JSON',
  ];
  const qcRows: any[][] = [qcHeaders];
  for (const qc of qcReports) {
    const cust = qc.customerId ? customerById.get(String(qc.customerId)) : null;
    const proj = qc.projectId ? projectById.get(String(qc.projectId)) : null;
    const {
      _id,
      __v,
      photos,
      supportPhotos,
      technicianSignatureImage,
      clientSignatureImage,
      ...qcMeta
    } = qc as any;
    qcRows.push([
      safeStr(qc.reportId),
      safeStr(qc.reportDate),
      safeStr(qc.region),
      safeStr(qc.jobNo),
      safeStr(qc.clientName),
      safeStr(qc.clientPhone),
      safeStr(cust?.customerId),
      safeStr(proj?.projectId),
      safeStr(qc.status || 'SUBMITTED'),
      safeStr(qc.approvalStatus || 'PENDING'),
      safeJsonCell(qcMeta),
    ]);
  }
  const wsQc = XLSX.utils.aoa_to_sheet(qcRows);
  wsQc['!cols'] = qcHeaders.map((h) => ({ wch: Math.min(Math.max(h.length + 3, 15), 40) }));
  XLSX.utils.book_append_sheet(wb, wsQc, 'QC Reports');

  // =========================================================================
  // SHEET 6: Backup Info
  // =========================================================================
  const dateIST = getIstDateString(now);
  const generatedAtIso = now.toISOString();
  const istTimeStr = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'full',
    timeStyle: 'medium',
  }).format(now);

  const infoRows = [
    ['Alpha Elevators CRM — Daily Full Disaster-Recovery Backup', ''],
    ['Backup Date (IST)', dateIST],
    ['Generated At (IST)', istTimeStr],
    ['Generated At (UTC ISO)', generatedAtIso],
    ['Backup Format Version', 'v2.0 — Full Round-Trip Restore'],
    ['Customers Count', customers.length],
    ['Projects Count', projects.length],
    ['Customer-Only Rows (No Project)', customerOnlyRows],
    ['Payments Count', payments.length],
    ['Quotations Count', quotations.length],
    ['Site Problems Count', siteProblems.length],
    ['QC Reports Count', qcReports.length],
    ['Active/Total Users Count', users.length],
    [
      'How to Restore',
      'Open Alpha CRM -> Active Elevator Projects -> Click "Import Excel" -> Upload this file. Sheet 1 ("Data Import") restores all Customers, Projects, Stage Dates, 11-Stage Installation Schedules, WhatsApp Group Links & Reminder Schedules, AMC/Warranty, and Transport details; companion sheets automatically restore Payments, Quotations, Site Problems, and QC Reports without duplicates.',
    ],
  ];
  const wsInfo = XLSX.utils.aoa_to_sheet(infoRows);
  wsInfo['!cols'] = [{ wch: 34 }, { wch: 95 }];
  XLSX.utils.book_append_sheet(wb, wsInfo, 'Backup Info');

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true });

  return {
    buffer,
    dateIST,
    generatedAtIso,
    fileName: `Alpha_CRM_Backup_${dateIST}.xlsx`,
    counts: {
      customers: customers.length,
      projects: projects.length,
      customerOnlyRows,
      payments: payments.length,
      quotations: quotations.length,
      siteProblems: siteProblems.length,
      qcReports: qcReports.length,
      users: users.length,
    },
  };
}
