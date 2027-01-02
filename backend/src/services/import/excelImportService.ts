import * as XLSX from 'xlsx';
import {
  Customer,
  Project,
  Payment,
  Quotation,
  SiteProblem,
  QCReport,
  User,
  ProjectStatus,
  WhatsAppChannel,
} from '../../models';
import { getNextCustomerId, getNextProjectId } from '../../utils/idGenerators';
import { logProjectActivity } from '../activity/activityService';
import { calculateNextUpdateDate } from '../scheduler/schedulerService';

export interface ImportSummary {
  totalRows: number;
  customersCreated: number;
  customersUpdated: number;
  projectsCreated: number;
  projectsUpdated: number;
  paymentsRestored?: number;
  quotationsRestored?: number;
  siteProblemsRestored?: number;
  qcReportsRestored?: number;
  errorsCount: number;
}

export interface ImportedItem {
  rowNumber: number;
  customerCode: string;
  customerName: string;
  phone: string;
  projectCode?: string;
  projectName?: string;
  stage?: string;
  orderValue?: number;
  isNewCustomer: boolean;
  isNewProject: boolean;
}

export interface ImportError {
  rowNumber: number;
  customerName?: string;
  projectName?: string;
  reason: string;
}

export interface ImportResult {
  success: boolean;
  message: string;
  summary: ImportSummary;
  items: ImportedItem[];
  errors: ImportError[];
}

/**
 * Normalizes an arbitrary header string for fuzzy matching
 */
function normalizeKey(str: any): string {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Normalizes phone numbers to standard 10 digits when possible
 */
function normalizePhone(val: any): string {
  if (!val) return '';
  const digits = String(val).replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) {
    return digits.slice(-10);
  }
  if (digits.length > 10 && digits.startsWith('0')) {
    return digits.slice(-10);
  }
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/**
 * Flexible Date parser supporting Excel serial numbers and date strings (DD/MM/YYYY, YYYY-MM-DD, etc.)
 */
function parseExcelDate(val: any): Date | undefined {
  if (!val) return undefined;
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val;
  }
  if (typeof val === 'number') {
    // Excel serial date: days since 1899-12-30
    const utc_days = Math.floor(val - 25569);
    const utc_value = utc_days * 86400;
    const date_info = new Date(utc_value * 1000);
    if (!isNaN(date_info.getTime())) return date_info;
  }
  const str = String(val).trim();
  if (!str) return undefined;

  // Check DD/MM/YYYY or DD-MM-YYYY (anchored at 12:00 PM IST = 06:30 UTC to avoid TZ off-by-one shifts)
  const ddmmyyyy = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
  if (ddmmyyyy) {
    const day = parseInt(ddmmyyyy[1], 10);
    const month = parseInt(ddmmyyyy[2], 10) - 1;
    const year = parseInt(ddmmyyyy[3], 10);
    const d = new Date(Date.UTC(year, month, day, 6, 30, 0));
    if (!isNaN(d.getTime())) return d;
  }

  // Check YYYY-MM-DD (date-only)
  const yyyymmdd = str.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})$/);
  if (yyyymmdd) {
    const year = parseInt(yyyymmdd[1], 10);
    const month = parseInt(yyyymmdd[2], 10) - 1;
    const day = parseInt(yyyymmdd[3], 10);
    const d = new Date(Date.UTC(year, month, day, 6, 30, 0));
    if (!isNaN(d.getTime())) return d;
  }

  const direct = new Date(str);
  if (!isNaN(direct.getTime())) return direct;

  return undefined;
}

const VALID_PROJECT_STATUSES = new Set<ProjectStatus>([
  'PAYMENT_RECEIVED',
  'SITE_MEASUREMENT',
  'DESIGN',
  'CUSTOMER_APPROVAL',
  'ENGINEERING',
  'MANUFACTURING',
  'PRODUCTION_IN_PROGRESS',
  'QUALITY_CHECK',
  'DISPATCH',
  'MATERIAL_DISPATCHED',
  'MATERIAL_IN_TRANSIT',
  'DELIVERY',
  'MATERIAL_DELIVERY',
  'INSTALLATION',
  'INSTALLATION_DONE_PAYMENT_PENDING',
  'TESTING',
  'COMPLETED',
  'ON_HOLD',
  'CANCELLED',
]);

function safeParseJson<T = any>(raw: any): T | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return undefined;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return undefined;
  }
}

/**
 * Parses Stage Dates JSON back into Mongoose-compatible stageDates object with Date values.
 */
function parseStageDatesJson(
  raw: any
): Record<string, { scheduleDate?: Date | null; executedDate?: Date | null; scheduleTime?: string | null }> | undefined {
  const parsed = safeParseJson<Record<string, any>>(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const out: Record<string, { scheduleDate?: Date | null; executedDate?: Date | null; scheduleTime?: string | null }> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (!v || typeof v !== 'object') continue;
    const sched = v.scheduleDate ? parseExcelDate(v.scheduleDate) || null : null;
    const exec = v.executedDate ? parseExcelDate(v.executedDate) || null : null;
    const time = v.scheduleTime ? String(v.scheduleTime) : null;
    if (sched || exec || time) {
      out[k] = {
        scheduleDate: sched,
        executedDate: exec,
        scheduleTime: time,
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Parses Installation Stages JSON (11-stage programme) back into IInstallationStage[].
 */
function parseInstallationStagesJson(raw: any): any[] | undefined {
  const parsed = safeParseJson<any[]>(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  return parsed
    .filter((st) => st && typeof st === 'object' && st.stageKey && st.stageName)
    .map((st, idx) => ({
      slNo: typeof st.slNo === 'number' ? st.slNo : idx + 1,
      stageKey: String(st.stageKey),
      stageName: String(st.stageName),
      startDate: String(st.startDate || ''),
      completeDate: String(st.completeDate || ''),
      status: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'DELAYED'].includes(st.status) ? st.status : 'PENDING',
      durationWorkingDays: typeof st.durationWorkingDays === 'number' ? st.durationWorkingDays : 1,
      delayReason: ['HOLIDAY', 'TECHNICAL_ISSUE'].includes(st.delayReason) ? st.delayReason : null,
      delayNotes: st.delayNotes ? String(st.delayNotes) : undefined,
      imageUrl: st.imageUrl ? String(st.imageUrl) : undefined,
      images: Array.isArray(st.images) ? st.images.map(String) : undefined,
      approvalStatus: ['NONE', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'].includes(st.approvalStatus)
        ? st.approvalStatus
        : 'NONE',
      submittedBy: st.submittedBy ? String(st.submittedBy) : undefined,
      submittedByRole: st.submittedByRole ? String(st.submittedByRole) : undefined,
      submittedAt: st.submittedAt ? parseExcelDate(st.submittedAt) : undefined,
      approvedBy: st.approvedBy ? String(st.approvedBy) : undefined,
      approvedAt: st.approvedAt ? parseExcelDate(st.approvedAt) : undefined,
      rejectionReason: st.rejectionReason ? String(st.rejectionReason) : undefined,
      whatsappSent: Boolean(st.whatsappSent),
      whatsappSentAt: st.whatsappSentAt ? parseExcelDate(st.whatsappSentAt) : undefined,
      lastUpdatedBy: st.lastUpdatedBy ? String(st.lastUpdatedBy) : undefined,
      lastUpdatedAt: st.lastUpdatedAt ? parseExcelDate(st.lastUpdatedAt) : undefined,
    }));
}

/**
 * Maps arbitrary stage string from Excel to system ProjectStatus
 */
function resolveProjectStage(rawStage: any): ProjectStatus {
  if (!rawStage) return 'PAYMENT_RECEIVED';
  const exact = String(rawStage).trim().toUpperCase() as ProjectStatus;
  if (VALID_PROJECT_STATUSES.has(exact)) {
    return exact;
  }
  const clean = normalizeKey(rawStage);

  if (clean.includes('advance') || clean.includes('paymentrec') || clean.includes('initialpay')) {
    return 'PAYMENT_RECEIVED';
  }
  if (clean.includes('sitevisit') || clean.includes('sitemeas') || clean.includes('measurement')) {
    return 'SITE_MEASUREMENT';
  }
  if (clean.includes('drawingandcabinapproval') || clean.includes('approval') || clean.includes('approved')) {
    return 'CUSTOMER_APPROVAL';
  }
  if (clean.includes('drawing') || clean.includes('cabin') || clean.includes('design')) {
    return 'DESIGN';
  }
  if (clean.includes('productionpay') || clean.includes('engineering')) {
    return 'ENGINEERING';
  }
  if (clean.includes('productioninprog') || clean.includes('manufacturing') || clean.includes('production')) {
    return 'MANUFACTURING';
  }
  if (clean.includes('readiness') || clean.includes('qc') || clean.includes('qualitycheck')) {
    return 'QUALITY_CHECK';
  }
  if (clean.includes('materialready') || clean.includes('readytodispatch') || clean.includes('dispatchready') || clean.includes('dispatched') || clean.includes('dispatch')) {
    return 'DISPATCH';
  }
  if (clean.includes('transit') || clean.includes('intransit')) {
    return 'MATERIAL_IN_TRANSIT';
  }
  if (clean.includes('presite') || clean.includes('previsit')) {
    return 'DELIVERY';
  }
  if (clean.includes('materialdeliv') || clean.includes('delivered')) {
    return 'MATERIAL_DELIVERY';
  }
  if (clean.includes('installationdone') || clean.includes('installdone') || (clean.includes('installation') && clean.includes('payment'))) {
    return 'INSTALLATION_DONE_PAYMENT_PENDING';
  }
  if (clean.includes('installation') || clean.includes('install')) {
    return 'INSTALLATION';
  }
  if (clean.includes('testing') || clean.includes('handover') || clean.includes('commission')) {
    return 'TESTING';
  }
  if (clean.includes('complet') || clean.includes('finished') || clean.includes('closed')) {
    return 'COMPLETED';
  }
  if (clean.includes('hold')) {
    return 'ON_HOLD';
  }
  if (clean.includes('cancel')) {
    return 'CANCELLED';
  }

  return 'PAYMENT_RECEIVED';
}

/**
 * Parses boolean representation from Excel
 */
function parseExcelBoolean(val: any, defaultVal = true): boolean {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (typeof val === 'boolean') return val;
  const str = String(val).trim().toLowerCase();
  if (['yes', 'true', '1', 'y', 'enabled'].includes(str)) return true;
  if (['no', 'false', '0', 'n', 'disabled'].includes(str)) return false;
  return defaultVal;
}

/**
 * Parses numeric currency / percentage value safely from Excel
 */
function parseExcelNumber(val: any, defaultVal = 0): number {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (typeof val === 'number') return isNaN(val) ? defaultVal : val;
  const clean = String(val).replace(/[^0-9.-]/g, '');
  const num = parseFloat(clean);
  return isNaN(num) ? defaultVal : num;
}

/**
 * Resolves PaymentStatus from raw string or calculated financial figures
 */
function resolvePaymentStatus(
  rawStatus: any,
  totalPaid: number,
  advanceAmount: number,
  orderValue: number
): 'PENDING' | 'ADVANCE_PAID' | 'PARTIAL_PAID' | 'FULLY_PAID' {
  if (rawStatus) {
    const clean = normalizeKey(rawStatus);
    if (clean.includes('fully') || clean.includes('full') || clean.includes('complete')) return 'FULLY_PAID';
    if (clean.includes('advance')) return 'ADVANCE_PAID';
    if (clean.includes('partial') || clean.includes('part')) return 'PARTIAL_PAID';
    if (clean.includes('pending') || clean.includes('due') || clean.includes('unpaid')) return 'PENDING';
  }
  if (totalPaid >= orderValue && orderValue > 0) return 'FULLY_PAID';
  if (totalPaid >= advanceAmount && advanceAmount > 0) return 'ADVANCE_PAID';
  if (totalPaid > 0) return 'PARTIAL_PAID';
  return 'PENDING';
}

/**
 * Normalizes shaft model name with civil shaft support
 */
function resolveShaftModel(rawModel: any): string {
  if (!rawModel) return 'Civil Shaft';
  const clean = normalizeKey(rawModel);
  if (clean.includes('noshaft') || clean.includes('civil')) return 'Civil Shaft';
  if (clean.includes('acp')) return 'ACP Shaft';
  if (clean.includes('glass')) return 'Glass Shaft';
  if (clean.includes('ms') || clean.includes('structure') || clean.includes('steel')) return 'MS Structure';
  return String(rawModel).trim();
}

/**
 * Normalizes lift model name (preserves exact descriptive model strings like EV / Circle Lift on backup restore)
 */
function resolveLiftModel(rawModel: any): string {
  if (!rawModel) return 'AE 01 - Hydralic Home Series';
  const trimmed = String(rawModel).trim();
  if (!trimmed) return 'AE 01 - Hydralic Home Series';
  const clean = normalizeKey(trimmed);

  // Only expand short shorthand codes; preserve full model names (e.g. "AE 03 Gearless Belt Home series EV", "Alpha Circle Lift") verbatim
  if (clean === 'ae01' || clean === 'ae1' || clean === 'hydraulic' || clean === 'hydralic') {
    return 'AE 01 - Hydralic Home Series';
  }
  if (clean === 'ae02' || clean === 'ae2' || clean === 'rope') {
    return 'AE 02 Gearless Rope Home Series';
  }
  if (clean === 'ae03' || clean === 'ae3' || clean === 'belt') {
    return 'AE 03 Gearless Belt Home series';
  }
  if (clean === 'alphaev' || clean === 'ev') return 'Alpha EV';
  if (clean === 'alphapremier' || clean === 'premier') return 'Alpha Premier';
  if (clean === 'alphaluxe' || clean === 'luxe') return 'Alpha Luxe';
  return trimmed;
}

/**
 * Normalizes number of floors / stops string (e.g. "G+1", "2 Stops", "3", "Ground + 2")
 */
function resolveFloors(rawFloors: any): string {
  if (!rawFloors) return 'G+1';
  const str = String(rawFloors).trim();
  if (!str) return 'G+1';

  // Matches "G+1", "G+2", "G + 2", "g+3"
  const gMatch = str.match(/^g\s*\+\s*(\d+)$/i);
  if (gMatch) return `G+${gMatch[1]}`;

  // Matches "Ground + 1", "Ground+2"
  const groundMatch = str.match(/^ground\s*\+\s*(\d+)$/i);
  if (groundMatch) return `G+${groundMatch[1]}`;

  // Matches "2 Stops", "3 Stops", "4 Stops", "2 Floors", "3 Floors", or just "2", "3"
  const numMatch = str.match(/^(\d+)\s*(stops?|floors?|levels?|stations?)?$/i);
  if (numMatch) {
    const stops = parseInt(numMatch[1], 10);
    if (stops <= 1) return 'G+0';
    return `G+${stops - 1}`;
  }

  return str;
}

/**
 * Main importer function: parses Excel buffer, creates/updates Customers and Projects
 */
export async function parseAndImportExcel(
  buffer: Buffer,
  currentUser?: { _id?: any; name?: string; role?: string }
): Promise<ImportResult> {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('The uploaded Excel file does not contain any sheets');
  }

  // Use the first sheet or the sheet named "Alpha CRM" / "Customers & Projects"
  const targetSheetName =
    workbook.SheetNames.find((s) => {
      const n = s.toLowerCase();
      return n.includes('customer') || n.includes('project') || n.includes('data') || n.includes('alpha');
    }) || workbook.SheetNames[0];

  const sheet = workbook.Sheets[targetSheetName];
  if (!sheet) {
    throw new Error(`Sheet "${targetSheetName}" could not be read`);
  }

  const rawRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!rawRows || rawRows.length === 0) {
    return {
      success: false,
      message: 'The uploaded Excel sheet contains no data rows',
      summary: {
        totalRows: 0,
        customersCreated: 0,
        customersUpdated: 0,
        projectsCreated: 0,
        projectsUpdated: 0,
        errorsCount: 0,
      },
      items: [],
      errors: [],
    };
  }

  // Pre-load all users (BDMs, Sales, TLs, Managers) for exact BDM & TL matching
  const allUsers = await User.find({}).select('_id name phone email role isActive').lean();

  const findMatchingUser = (emailVal?: any, nameVal?: any, preferRole?: string) => {
    const emailClean = emailVal ? String(emailVal).trim().toLowerCase() : '';
    if (emailClean) {
      const byEmail = allUsers.find((u) => (u.email || '').toLowerCase() === emailClean);
      if (byEmail) return byEmail;
    }
    const nameClean = normalizeKey(nameVal);
    if (!nameClean) return null;

    if (preferRole) {
      const exactRole = allUsers.find((u) => u.role === preferRole && normalizeKey(u.name) === nameClean);
      if (exactRole) return exactRole;
      const fuzzyRole = allUsers.find((u) => {
        if (u.role !== preferRole) return false;
        const uClean = normalizeKey(u.name);
        return uClean.includes(nameClean) || nameClean.includes(uClean);
      });
      if (fuzzyRole) return fuzzyRole;
    }

    const exact = allUsers.find((u) => normalizeKey(u.name) === nameClean);
    if (exact) return exact;
    return (
      allUsers.find((u) => {
        const uClean = normalizeKey(u.name);
        return uClean.includes(nameClean) || nameClean.includes(uClean);
      }) || null
    );
  };

  const summary: ImportSummary = {
    totalRows: rawRows.length,
    customersCreated: 0,
    customersUpdated: 0,
    projectsCreated: 0,
    projectsUpdated: 0,
    paymentsRestored: 0,
    quotationsRestored: 0,
    siteProblemsRestored: 0,
    qcReportsRestored: 0,
    errorsCount: 0,
  };

  const items: ImportedItem[] = [];
  const errors: ImportError[] = [];
  const usedProjectIds = new Set<string>();

  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex++) {
    const raw = rawRows[rowIndex];
    const rowNum = rowIndex + 2; // 1-based index + header row

    try {
      // Map row fields dynamically using normalized keys
      const rowMap: Record<string, any> = {};
      for (const key of Object.keys(raw)) {
        rowMap[normalizeKey(key)] = raw[key];
      }

      const getVal = (...aliases: string[]) => {
        for (const alias of aliases) {
          const norm = normalizeKey(alias);
          if (rowMap[norm] !== undefined && rowMap[norm] !== null && String(rowMap[norm]).trim() !== '') {
            return rowMap[norm];
          }
        }
        return '';
      };

      // Extract Customer Fields
      const rawCustomerCode = getVal('customercode', 'customerid', 'custid', 'custcode');
      const rawCustomerName = getVal(
        'customername',
        'clientname',
        'fullname',
        'customer',
        'client',
        'name'
      );
      const rawPhone = getVal(
        'phonenumber',
        'phone',
        'mobilenumber',
        'mobile',
        'contactnumber',
        'contact',
        'tel'
      );
      const rawWhatsapp = getVal(
        'whatsappnumber',
        'whatsapp',
        'wanumber',
        'whatsappno',
        'wano'
      );
      const rawEmail = getVal('email', 'emailaddress', 'mail', 'e-mail');
      const rawDoorNo = getVal('doorno', 'door', 'flatno', 'houseno');
      const rawStreetName = getVal('streetname', 'street', 'road');
      const rawLandmark = getVal('landmark', 'near');
      const rawCustomerAddress = getVal('customeraddress', 'custaddress', 'clientaddress');
      const rawSiteAddress = getVal(
        'siteaddress',
        'address',
        'deliveryaddress',
        'installationaddress',
        'location',
        'street'
      );
      const rawCustomerMapsLink = getVal('customergooglemapslink', 'customergooglemaps', 'customermapslink', 'customermaps');
      const rawSiteMapsLink = getVal('sitegooglemapslink', 'sitegooglemaps', 'googlemapslink', 'googlemaps', 'mapslink', 'maps');
      const rawCity = getVal('city', 'town', 'district');
      const rawState = getVal('state', 'province');
      const rawPincode = getVal('pincode', 'pin', 'postalcode', 'zip', 'zipcode');
      const rawCustomerType = getVal('customertype', 'clienttype', 'type');
      const rawLeadSource = getVal('leadsource', 'source', 'reference');
      const rawWhatsappOptIn = getVal('whatsappoptin', 'optin', 'waoptin');
      const rawOptInDate = getVal('whatsappoptindate', 'optindate');
      const rawOptInSource = getVal('whatsappoptinsource', 'optinsource');
      const rawIsOldCustomer = getVal('oldcustomer', 'isoldcustomer', 'existingcustomer');
      const rawCustomerNotes = getVal('customernotes', 'customernote', 'clientnotes');
      const rawCustomerAssignedEmp = getVal('customerassignedemployee', 'customerassigned');
      const rawBdmName = getVal('bdmname', 'bdmsalesstaff', 'salesbdm');
      const rawBdmEmail = getVal('bdmemail');
      const rawBdmPhone = getVal('bdmphone', 'bdmcontact', 'bdmmobile');

      // Extract Project Fields
      const rawProjectName = getVal('projectname', 'project', 'sitename', 'title');
      const rawProjectCode = getVal('projectcode', 'projectid', 'alpid', 'alpcode');
      const rawBillingAddress = getVal('billingaddress');
      const rawShippingAddress = getVal('shippingaddress');
      const rawLiftModel = getVal('liftmodel', 'elevatormodel', 'model');
      const rawLiftType = getVal('lifttype', 'elevatortype');
      const rawFloors = getVal('numberoffloors', 'floors', 'stops', 'levels', 'noofstops');
      const rawShaftModel = getVal('shaftmodel', 'shafttype', 'shaft');
      const rawDrawingUrl = getVal('drawingurl', 'drawinglink', 'drawing');
      const rawDrawingOriginalName = getVal('drawingoriginalname');
      const rawCabinDesignUrl = getVal('cabindesignurl');
      const rawCabinDesignOriginalName = getVal('cabindesignoriginalname');
      const rawOrderValue = getVal('ordervalue', 'ordervalueinr', 'totalamount', 'totalvalue', 'amount', 'price', 'totalprice');
      const rawLiftAmount = getVal('liftamount', 'liftamountinr', 'liftprice');
      const rawLiftBaseAmount = getVal('liftbaseamount', 'liftbaseamountinr', 'liftbase');
      const rawLiftDiscountAmount = getVal('liftdiscountamount', 'liftdiscountamountinr', 'liftdiscount');
      const rawShaftAmount = getVal('shaftamount', 'shaftamountinr', 'shaftprice');
      const rawShaftBaseAmount = getVal('shaftbaseamount', 'shaftbaseamountinr', 'shaftbase');
      const rawShaftDiscountAmount = getVal('shaftdiscountamount', 'shaftdiscountamountinr', 'shaftdiscount');
      const rawGstRate = getVal('gstrate', 'gstpercent', 'gst');
      const rawAdvanceAmount = getVal('advanceamount', 'advanceamountinr', 'advancepaid', 'paidamount', 'advance', 'initialpayment');
      const rawAdvancePct = getVal('advancepercentage', 'advancepercent', 'advancepct', 'adv%');
      const rawTotalPaid = getVal('totalpaid', 'totalpaidinr', 'paidtotal');
      const rawBalanceAmount = getVal('balanceamount', 'balanceamountinr', 'balance', 'dueamount');
      const rawPaymentStatus = getVal('paymentstatus', 'paystatus');
      const rawProductionPercent = getVal('productionpaymentpercent', 'productionpayment', 'productionpercent', 'production%');
      const rawReadinessPercent = getVal('readinessnotificationpercent', 'readinesspaymentpercent', 'readinessnotification', 'readiness%');
      const rawDispatchPercent = getVal('dispatchmaterialspercent', 'dispatchmaterials', 'dispatchpercent', 'dispatch%');
      const rawAfterInstallPercent = getVal('afterinstallationpercent', 'afterinstallation', 'afterinstallpercent', 'afterinstall%');
      const rawCurrentStage = getVal('currentstage', 'stage', 'status', 'projectstatus', 'milestone');
      const rawOrderDate = getVal('orderdate', 'bookingdate', 'contractdate', 'date');
      const rawDeliveryDate = getVal('expecteddeliverydate', 'deliverydate', 'targetdate', 'estdelivery');
      const rawActualDeliveryDate = getVal('actualdeliverydate', 'delivereddate');
      const rawInstallationDate = getVal('installationdate', 'installdate');
      const rawMaterialDeliveryTime = getVal('materialdeliverytime', 'timeofmaterialdelivery');
      const rawExecutive = getVal(
        'assignedexecutive',
        'assignedemployee',
        'salesexecutive',
        'projectexecutive',
        'bdm',
        'executive',
        'employee'
      );
      const rawProjectManager = getVal('projectmanager', 'pm');
      const rawProjectExecutive = getVal('projectexecutive', 'pe');
      const rawAssignedTl = getVal('assignedtl', 'tl', 'teamlead', 'assignedteamlead');
      const rawTransportMode = getVal('transportmode');
      const rawTracking = getVal('trackingnumber', 'lrnumber', 'vrllrnumber', 'vrllrtrackingnumber', 'tracking', 'lrno', 'vrlno');
      const rawVehicleNumber = getVal('vehiclenumber');
      const rawTransporterName = getVal('transportername');
      const rawTransporterGst = getVal('transportergst', 'transportergstnumber');
      const rawTransporterPan = getVal('transporterpan', 'transporterpannumber');
      // AMC / Warranty
      const rawAmcWarranty = getVal('amcwarranty', 'amc');
      const rawMotorWarranty = getVal('motorwarranty');
      const rawManufacturingWarranty = getVal('manufacturingwarranty');
      const rawFreeMaintenance = getVal('freemaintenance');
      const rawAmcStartDate = getVal('amcstartdate', 'amcstartdateddmmyyyy');
      const rawAmcCompleteDate = getVal('amccompletedate', 'amccompletedateddmmyyyy');
      const rawAmcSource = getVal('amcsource');
      const rawQuotationOfferNo = getVal('quotationofferno', 'offerno');
      // WhatsApp & Automation
      const rawWhatsappGroup = getVal('whatsappgroupid', 'groupid', 'wagroup', 'group');
      const rawWhatsappGroupName = getVal('whatsappgroupname', 'groupname', 'wagroupname');
      const rawWhatsappInviteLink = getVal('whatsappinvitelink', 'invitelink', 'groupinvitelink');
      const rawWhatsappGroupStatus = getVal('whatsappgroupstatus');
      const rawWhatsappInvitationStatus = getVal('whatsappinvitationstatus');
      const rawAutomationEnabled = getVal('whatsappautomationenabled', 'automationenabled', 'automation');
      const rawWhatsappPaused = getVal('whatsapppaused');
      const rawPauseReason = getVal('pausereason');
      const rawPostponedUntil = getVal('postponeduntil');
      const rawWelcomeMessageSent = getVal('welcomemessagesent');
      const rawUpdateFreq = getVal('updatefrequencydays', 'updatefrequency', 'frequencydays', 'frequency');
      const rawLastUpdateDate = getVal('lastupdatedate', 'lastupdateat');
      const rawNextUpdateDate = getVal('nextupdatedate', 'nextupdateat');
      const rawProductionStage = getVal('productionstage');
      const rawProductionTimelineDays = getVal('productiontimelinedays', 'productiontimeline');
      const rawEscalationMatrixSent = getVal('escalationmatrixsent');
      const rawEscalationMatrixScheduledAt = getVal('escalationmatrixscheduledat');
      const rawDrawingRemCount = getVal('drawingapprovalremindercount');
      const rawDrawingRemNextDue = getVal('drawingapprovalnextdue', 'drawingapprovalremindernextdueat');
      const rawDrawingRemStopped = getVal('drawingapprovalstopped', 'drawingapprovalreminderstopped');
      const rawProdPayRemCount = getVal('productionpaymentremindercount');
      const rawProdPayRemNextDue = getVal('productionpaymentnextdue', 'productionpaymentremindernextdueat');
      const rawProdPayRemStopped = getVal('productionpaymentstopped', 'productionpaymentreminderstopped');
      const rawReadinessRemCount = getVal('readinesspaymentremindercount');
      const rawReadinessRemNextDue = getVal('readinesspaymentnextdue', 'readinesspaymentremindernextdueat');
      const rawReadinessRemStopped = getVal('readinesspaymentstopped', 'readinesspaymentreminderstopped');
      const rawStageDatesJson = getVal('stagedatesjson');
      const rawInstallationStagesJson = getVal('installationstagesjson');
      const rawPaymentRequestJson = getVal('paymentrequestjson');
      const rawWhatsappParticipantsJson = getVal('whatsappparticipantsjson');
      const rawProjectNotes = getVal('projectnotes', 'projectnote');
      const rawNotes = getVal('notes', 'remarks', 'comments', 'description');

      // Check if row has meaningful data
      const hasCustomerData = Boolean(rawCustomerName || rawPhone || rawEmail || rawCustomerCode);
      const hasProjectData = Boolean(rawProjectName || rawLiftModel || rawOrderValue !== '' || rawProjectCode);

      if (!hasCustomerData && !hasProjectData) {
        // Empty row, silently skip
        continue;
      }

      // Format customer name & project name
      const customerName = String(rawCustomerName || rawProjectName || 'Valued Customer').trim();
      const phone = normalizePhone(rawPhone);
      const whatsapp = normalizePhone(rawWhatsapp) || phone;
      const email = String(rawEmail || '').trim().toLowerCase();
      const city = String(rawCity || 'Chennai').trim();
      const state = String(rawState || 'Tamil Nadu').trim();
      const pincode = String(rawPincode || '').trim();
      const doorNo = String(rawDoorNo || '').trim();
      const streetName = String(rawStreetName || '').trim();
      const landmark = String(rawLandmark || '').trim();

      const addressFallback = [doorNo, streetName, landmark].filter(Boolean).join(', ') || `${city}, ${state}`;
      const customerAddress = String(rawCustomerAddress || rawSiteAddress || addressFallback).trim();
      const siteAddress = String(rawSiteAddress || rawCustomerAddress || addressFallback).trim();

      const customerMapsLink = String(
        rawCustomerMapsLink ||
        (customerAddress.startsWith('http') || customerAddress.includes('maps') ? customerAddress : '')
      ).trim();

      const siteMapsLink = String(
        rawSiteMapsLink ||
        rawCustomerMapsLink ||
        (siteAddress.startsWith('http') || siteAddress.includes('maps') ? siteAddress : '')
      ).trim();

      // Find matching user for BDM / Assigned Employee (explicit BDM columns take priority)
      let matchedUser: any = null;
      if (rawBdmEmail || rawBdmName) {
        matchedUser = findMatchingUser(rawBdmEmail, rawBdmName, 'BDM');
      }
      if (!matchedUser) {
        const execToMatch = rawExecutive || rawCustomerAssignedEmp || rawProjectExecutive;
        if (execToMatch) {
          matchedUser = findMatchingUser('', execToMatch);
        }
      }

      // Resolve Assigned TL (Srinivasan, Sundaram, Bala)
      let resolvedAssignedTl: string | undefined = undefined;
      let resolvedAssignedTlId: any = undefined;
      if (rawAssignedTl) {
        const tlStr = String(rawAssignedTl).trim();
        if (/srinivasan/i.test(tlStr)) {
          resolvedAssignedTl = 'Srinivasan (TL)';
        } else if (/sundaram/i.test(tlStr)) {
          resolvedAssignedTl = 'Sundaram';
        } else if (/bala/i.test(tlStr)) {
          resolvedAssignedTl = 'Bala';
        } else {
          resolvedAssignedTl = tlStr;
        }

        const tlUser = allUsers.find((u) => {
          if (resolvedAssignedTl && (u.role === 'LOGISTICS_TL' || u.role === 'TECHNICAL_LEAD')) {
            const uClean = normalizeKey(u.name);
            const tlClean = normalizeKey(resolvedAssignedTl);
            return uClean.includes(tlClean) || tlClean.includes(uClean);
          }
          return false;
        });
        if (tlUser) {
          resolvedAssignedTlId = tlUser._id;
          resolvedAssignedTl = tlUser.name;
        }
      }

      // 1. Resolve or Create Customer
      let customer: any = null;
      let isNewCustomer = false;

      // When an explicit Customer Code (e.g. CUST-132) is present (such as full backups),
      // match strictly by customerId so distinct customers sharing placeholder phones (e.g. 0000000000) never collide!
      const isPlaceholderPhone = !phone || /^0+$|^9+$|^1234567890$/.test(phone);
      if (rawCustomerCode) {
        customer = await Customer.findOne({ customerId: String(rawCustomerCode).trim().toUpperCase() });
      } else {
        // Match by Phone (only for non-placeholder numbers)
        if (!customer && !isPlaceholderPhone && phone.length >= 8) {
          customer = await Customer.findOne({
            $or: [
              { phoneNumber: new RegExp(phone.slice(-10) + '$') },
              { whatsappNumber: new RegExp(phone.slice(-10) + '$') },
            ],
          });
        }

        // Match by Email
        if (!customer && email) {
          customer = await Customer.findOne({ email });
        }

        // Match by Full Name
        if (!customer && customerName && customerName !== 'Valued Customer') {
          customer = await Customer.findOne({
            fullName: new RegExp(`^${customerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          });
        }
      }

      const parsedOptIn = rawWhatsappOptIn !== '' ? parseExcelBoolean(rawWhatsappOptIn, true) : true;
      const parsedIsOld = rawIsOldCustomer !== '' ? parseExcelBoolean(rawIsOldCustomer, false) : false;
      const parsedOptInDate = parseExcelDate(rawOptInDate) || new Date();
      const customerNotes = rawCustomerNotes || (rawNotes ? `Imported from Excel: ${rawNotes}` : 'Imported from Excel spreadsheet');

      if (customer) {
        // Existing customer: update missing or modified details
        let changed = false;
        if (!customer.phoneNumber && phone) { customer.phoneNumber = phone; changed = true; }
        if (!customer.whatsappNumber && whatsapp) { customer.whatsappNumber = whatsapp; changed = true; }
        if (!customer.email && email) { customer.email = email; changed = true; }
        if (doorNo && !customer.doorNo) { customer.doorNo = doorNo; changed = true; }
        if (streetName && !customer.streetName) { customer.streetName = streetName; changed = true; }
        if (landmark && !customer.landmark) { customer.landmark = landmark; changed = true; }
        if (customerAddress && (!customer.address || customer.address === 'Bengaluru, Karnataka' || customer.address === 'Chennai, Tamil Nadu' || customer.address === 'Site Address')) {
          customer.address = customerAddress;
          changed = true;
        }
        if (customerMapsLink && !customer.googleMapsLink) { customer.googleMapsLink = customerMapsLink; changed = true; }
        if (city && (!customer.city || customer.city === 'Bengaluru' || customer.city === 'Mumbai')) { customer.city = city; changed = true; }
        if (state && (!customer.state || customer.state === 'Karnataka' || customer.state === 'Maharashtra')) { customer.state = state; changed = true; }
        if (pincode && !customer.pincode) { customer.pincode = pincode; changed = true; }
        if (rawCustomerType && customer.customerType !== rawCustomerType) { customer.customerType = rawCustomerType; changed = true; }
        if (rawLeadSource && (!customer.leadSource || customer.leadSource === 'Referral')) { customer.leadSource = rawLeadSource; changed = true; }
        if (rawIsOldCustomer !== '') {
          if (customer.isOldCustomer !== parsedIsOld) { customer.isOldCustomer = parsedIsOld; changed = true; }
        }
        if (rawWhatsappOptIn !== '') {
          if (customer.whatsappOptIn !== parsedOptIn) { customer.whatsappOptIn = parsedOptIn; changed = true; }
        }
        if (matchedUser && !customer.bdmId) {
          customer.bdmId = matchedUser._id;
          customer.bdmPhone = matchedUser.phone;
          customer.assignedEmployee = matchedUser.name;
          changed = true;
        } else if (rawCustomerAssignedEmp && !customer.assignedEmployee) {
          customer.assignedEmployee = rawCustomerAssignedEmp;
          changed = true;
        }
        if (rawBdmPhone && !customer.bdmPhone) { customer.bdmPhone = rawBdmPhone; changed = true; }
        if (resolvedAssignedTl && !customer.assignedTl) {
          customer.assignedTl = resolvedAssignedTl;
          customer.assignedTlId = resolvedAssignedTlId;
          changed = true;
        }
        if (rawCustomerNotes && (!customer.notes || customer.notes === 'Imported from Excel spreadsheet')) {
          customer.notes = rawCustomerNotes;
          changed = true;
        }
        if (changed) {
          await customer.save();
          summary.customersUpdated++;
        }
      } else {
        // Create new Customer
        const newCustomerId = rawCustomerCode ? String(rawCustomerCode).trim().toUpperCase() : await getNextCustomerId();
        customer = await Customer.create({
          customerId: newCustomerId,
          fullName: customerName,
          phoneNumber: phone || '9999999999',
          whatsappNumber: whatsapp || phone || '9999999999',
          email: email || undefined,
          doorNo: doorNo || undefined,
          streetName: streetName || undefined,
          landmark: landmark || undefined,
          address: customerAddress || siteAddress || 'Site Address',
          googleMapsLink: customerMapsLink || undefined,
          city: city || 'Chennai',
          state: state || 'Tamil Nadu',
          pincode: pincode || '',
          customerType: rawCustomerType || 'Residential',
          leadSource: rawLeadSource || 'Excel Import',
          assignedEmployee: rawCustomerAssignedEmp || matchedUser?.name || rawExecutive || currentUser?.name || 'CRM Team',
          bdmId: matchedUser?._id,
          bdmPhone: rawBdmPhone || matchedUser?.phone,
          whatsappOptIn: parsedOptIn,
          optInDate: parsedOptInDate,
          optInSource: rawOptInSource || 'EXCEL_IMPORT',
          notes: customerNotes,
          isOldCustomer: parsedIsOld,
          assignedTl: resolvedAssignedTl || undefined,
          assignedTlId: resolvedAssignedTlId || undefined,
        });
        isNewCustomer = true;
        summary.customersCreated++;
      }

      // If this is a customer-only backup row (customer has 0 projects), stop here cleanly
      if (!hasProjectData) {
        items.push({
          rowNumber: rowNum,
          customerCode: customer.customerId,
          customerName: customer.fullName,
          phone: customer.phoneNumber,
          isNewCustomer,
          isNewProject: false,
        });
        continue;
      }

      // 2. Resolve or Create Project
      let project: any = null;
      let isNewProject = false;
      const projectName = String(rawProjectName || `${customer.fullName} Residence`).trim();
      const liftModel = resolveLiftModel(rawLiftModel);
      const liftType = String(rawLiftType || 'Home Lift').trim();
      const numberOfFloors = resolveFloors(rawFloors);
      const shaftModel = resolveShaftModel(rawShaftModel);

      // Financial figures safely clamped
      const hasExplicitFinancials = rawOrderValue !== '' || rawLiftAmount !== '' || rawShaftAmount !== '';
      const parsedLiftAmount = rawLiftAmount !== '' ? Math.max(0, parseExcelNumber(rawLiftAmount, 0)) : 0;
      const parsedShaftAmount = rawShaftAmount !== '' ? Math.max(0, parseExcelNumber(rawShaftAmount, 0)) : 0;
      const parsedLiftBaseAmount = rawLiftBaseAmount !== '' ? Math.max(0, parseExcelNumber(rawLiftBaseAmount, 0)) : undefined;
      const parsedLiftDiscountAmount = rawLiftDiscountAmount !== '' ? Math.max(0, parseExcelNumber(rawLiftDiscountAmount, 0)) : undefined;
      const parsedShaftBaseAmount = rawShaftBaseAmount !== '' ? Math.max(0, parseExcelNumber(rawShaftBaseAmount, 0)) : undefined;
      const parsedShaftDiscountAmount = rawShaftDiscountAmount !== '' ? Math.max(0, parseExcelNumber(rawShaftDiscountAmount, 0)) : undefined;
      const parsedGstRate = rawGstRate !== '' ? Math.max(0, parseExcelNumber(rawGstRate, 18)) : undefined;

      let orderValue = rawOrderValue !== '' ? Math.max(0, parseExcelNumber(rawOrderValue, 0)) : 0;
      if (orderValue <= 0 && (parsedLiftAmount > 0 || parsedShaftAmount > 0)) {
        orderValue = parsedLiftAmount + (shaftModel === 'Customer Scope' ? 0 : parsedShaftAmount);
      }
      if (!hasExplicitFinancials && orderValue <= 0) {
        orderValue = 1000000;
      }

      const liftAmount =
        rawLiftAmount !== ''
          ? parsedLiftAmount
          : parsedShaftAmount > 0
          ? Math.max(0, orderValue - parsedShaftAmount)
          : orderValue;
      const shaftAmount =
        shaftModel === 'Customer Scope'
          ? 0
          : rawShaftAmount !== ''
          ? parsedShaftAmount
          : Math.max(0, orderValue - liftAmount);

      let advanceAmount = 0;
      let advancePercentage = 30;

      if (rawAdvanceAmount !== '') {
        advanceAmount = Math.max(0, parseExcelNumber(rawAdvanceAmount, 0));
        advancePercentage =
          rawAdvancePct !== ''
            ? Math.min(100, Math.max(0, parseExcelNumber(rawAdvancePct, 30)))
            : orderValue > 0
            ? Math.min(100, Math.max(0, Math.round((advanceAmount / orderValue) * 100)))
            : 30;
      } else if (rawAdvancePct !== '') {
        advancePercentage = Math.min(100, Math.max(0, parseExcelNumber(rawAdvancePct, 30)));
        advanceAmount = Math.round((orderValue * advancePercentage) / 100);
      } else {
        advancePercentage = 30;
        advanceAmount = Math.round((orderValue * 30) / 100);
      }

      const totalPaid = rawTotalPaid !== '' ? Math.max(0, parseExcelNumber(rawTotalPaid, advanceAmount)) : advanceAmount;
      const balanceAmount = rawBalanceAmount !== '' ? Math.max(0, parseExcelNumber(rawBalanceAmount, Math.max(0, orderValue - totalPaid))) : Math.max(0, orderValue - totalPaid);
      const paymentStatus = resolvePaymentStatus(rawPaymentStatus, totalPaid, advanceAmount, orderValue);

      const productionPaymentPercent = Math.min(100, Math.max(0, rawProductionPercent !== '' ? parseExcelNumber(rawProductionPercent, 40) : 40));
      const readinessNotificationPercent = Math.min(100, Math.max(0, rawReadinessPercent !== '' ? parseExcelNumber(rawReadinessPercent, 30) : 30));
      const dispatchMaterialsPercent = Math.min(100, Math.max(0, rawDispatchPercent !== '' ? parseExcelNumber(rawDispatchPercent, 0) : 0));
      const afterInstallationPercent = Math.min(100, Math.max(0, rawAfterInstallPercent !== '' ? parseExcelNumber(rawAfterInstallPercent, 0) : 0));

      const projectStatus = resolveProjectStage(rawCurrentStage);
      const parsedOrderDate = parseExcelDate(rawOrderDate) || new Date();
      const parsedDeliveryDate = parseExcelDate(rawDeliveryDate);
      const parsedActualDeliveryDate = parseExcelDate(rawActualDeliveryDate);
      const parsedInstallationDate = parseExcelDate(rawInstallationDate);
      const parsedAmcStartDate = parseExcelDate(rawAmcStartDate);
      const parsedAmcCompleteDate = parseExcelDate(rawAmcCompleteDate);
      const parsedPostponedUntil = parseExcelDate(rawPostponedUntil);
      const parsedLastUpdateDate = parseExcelDate(rawLastUpdateDate);
      const parsedNextUpdateDate = parseExcelDate(rawNextUpdateDate);
      const parsedEscalationScheduledAt = parseExcelDate(rawEscalationMatrixScheduledAt);
      const parsedDrawingRemNextDue = parseExcelDate(rawDrawingRemNextDue);
      const parsedProdPayRemNextDue = parseExcelDate(rawProdPayRemNextDue);
      const parsedReadinessRemNextDue = parseExcelDate(rawReadinessRemNextDue);
      const parsedStageDates = parseStageDatesJson(rawStageDatesJson);
      const parsedInstallationStages = parseInstallationStagesJson(rawInstallationStagesJson);
      const parsedPaymentRequest = safeParseJson<any>(rawPaymentRequestJson);
      const parsedWaParticipants = safeParseJson<any[]>(rawWhatsappParticipantsJson);
      const projectNotes = rawProjectNotes || (rawNotes ? `Excel Import: ${rawNotes}` : 'Imported from Excel spreadsheet');

      const parsedAutomationEnabled = parseExcelBoolean(rawAutomationEnabled, true);
      const parsedWhatsappPaused = rawWhatsappPaused !== '' ? parseExcelBoolean(rawWhatsappPaused, false) : !parsedAutomationEnabled;
      const parsedUpdateFreq = rawUpdateFreq !== '' ? parseExcelNumber(rawUpdateFreq, 20) : 20;
      const hasWhatsappBackupFields = Boolean(
        rawWhatsappGroup || rawWhatsappInviteLink || rawWhatsappGroupName || rawWhatsappGroupStatus
      );
      const resolvedTransportMode =
        rawTransportMode && String(rawTransportMode).trim().toUpperCase() === 'INDIVIDUAL_VEHICLE'
          ? ('INDIVIDUAL_VEHICLE' as const)
          : rawTransportMode
          ? ('VRL' as const)
          : undefined;
      const resolvedAmcSource =
        rawAmcSource && ['QUOTATION', 'MANUAL'].includes(String(rawAmcSource).trim().toUpperCase())
          ? (String(rawAmcSource).trim().toUpperCase() as 'QUOTATION' | 'MANUAL')
          : undefined;

      // Check if project exists by exact Project Code first, then by Customer + Project Name
      if (rawProjectCode) {
        const targetCode = String(rawProjectCode).trim().toUpperCase();
        project = await Project.findOne({ projectId: targetCode });
      }

      if (!project && customer && rawProjectName) {
        project = await Project.findOne({
          customerId: customer._id,
          projectName: new RegExp(`^${String(rawProjectName).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      }

      // If customer is an existing customer and only has 1 project with default name
      if (!project && customer && !isNewCustomer) {
        project = await Project.findOne({
          customerId: customer._id,
          projectName: new RegExp(`^${projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      }

      const buildWhatsappSubdoc = (existingWa: any, fallbackNextUpdate?: Date) => {
        const groupIdVal = rawWhatsappGroup ? String(rawWhatsappGroup).trim() : existingWa?.groupId;
        const groupNameVal = rawWhatsappGroupName
          ? String(rawWhatsappGroupName).trim()
          : existingWa?.groupName || (groupIdVal ? `${projectName} — Alpha Updates` : undefined);
        const inviteLinkVal = rawWhatsappInviteLink ? String(rawWhatsappInviteLink).trim() : existingWa?.inviteLink;
        const validGroupStatuses = ['NOT_LINKED', 'ACTIVE', 'PAUSED', 'FAILED', 'DISCONNECTED', 'AWAITING_OBA_APPROVAL'];
        const rawGStatus = String(rawWhatsappGroupStatus || '').trim().toUpperCase();
        const groupStatusVal = validGroupStatuses.includes(rawGStatus)
          ? rawGStatus
          : groupIdVal || inviteLinkVal
          ? parsedWhatsappPaused
            ? 'PAUSED'
            : 'ACTIVE'
          : existingWa?.groupStatus || 'NOT_LINKED';
        const validInviteStatuses = ['NOT_INVITED', 'PENDING', 'SENT', 'ACCEPTED', 'FAILED'];
        const rawIStatus = String(rawWhatsappInvitationStatus || '').trim().toUpperCase();
        const inviteStatusVal = validInviteStatuses.includes(rawIStatus)
          ? rawIStatus
          : groupIdVal || inviteLinkVal
          ? 'ACCEPTED'
          : existingWa?.invitationStatus || 'NOT_INVITED';

        return {
          provider: existingWa?.provider || 'WATI',
          groupId: groupIdVal,
          groupName: groupNameVal,
          inviteLink: inviteLinkVal,
          botPhoneNumber: existingWa?.botPhoneNumber || '+91 93848 20316',
          participants: Array.isArray(parsedWaParticipants) ? parsedWaParticipants : existingWa?.participants || [],
          invitationStatus: inviteStatusVal,
          groupStatus: groupStatusVal,
          updatesEnabled: parsedAutomationEnabled,
          autoWelcomeEnabled: existingWa?.autoWelcomeEnabled ?? true,
          welcomeMessageSent:
            rawWelcomeMessageSent !== ''
              ? parseExcelBoolean(rawWelcomeMessageSent, false)
              : existingWa?.welcomeMessageSent ?? false,
          paused: parsedWhatsappPaused,
          intervalDays: parsedUpdateFreq,
          nextUpdateAt: parsedNextUpdateDate || existingWa?.nextUpdateAt || fallbackNextUpdate,
          lastUpdateAt: parsedLastUpdateDate || existingWa?.lastUpdateAt,
          createdAt: existingWa?.createdAt || new Date(),
          updatedAt: new Date(),
        };
      };

      if (project) {
        // Update existing project
        if (hasExplicitFinancials) project.orderValue = orderValue;
        if (rawLiftAmount !== '' || liftAmount > 0) project.liftAmount = liftAmount;
        if (parsedLiftBaseAmount !== undefined) project.liftBaseAmount = parsedLiftBaseAmount;
        if (parsedLiftDiscountAmount !== undefined) project.liftDiscountAmount = parsedLiftDiscountAmount;
        if (shaftAmount >= 0 && rawShaftAmount !== '') project.shaftAmount = shaftAmount;
        if (parsedShaftBaseAmount !== undefined) project.shaftBaseAmount = parsedShaftBaseAmount;
        if (parsedShaftDiscountAmount !== undefined) project.shaftDiscountAmount = parsedShaftDiscountAmount;
        if (parsedGstRate !== undefined) project.gstRate = parsedGstRate;
        if (rawAdvanceAmount !== '') project.advanceAmount = advanceAmount;
        if (rawAdvancePct !== '') project.advancePercentage = advancePercentage;
        if (rawProductionPercent !== '') project.productionPaymentPercent = productionPaymentPercent;
        if (rawReadinessPercent !== '') project.readinessNotificationPercent = readinessNotificationPercent;
        if (rawDispatchPercent !== '') project.dispatchMaterialsPercent = dispatchMaterialsPercent;
        if (rawAfterInstallPercent !== '') project.afterInstallationPercent = afterInstallationPercent;
        if (rawTotalPaid !== '') project.totalPaid = totalPaid;
        if (rawBalanceAmount !== '') project.balanceAmount = balanceAmount;
        if (rawPaymentStatus !== '') project.paymentStatus = paymentStatus;
        if (rawLiftModel) project.liftModel = liftModel;
        if (rawLiftType) project.liftType = liftType;
        if (rawShaftModel) project.shaftModel = shaftModel;
        if (rawFloors) project.numberOfFloors = numberOfFloors;
        if (rawCurrentStage) project.projectStatus = projectStatus;
        if (siteAddress && (!project.siteAddress || project.siteAddress === 'Bengaluru, Karnataka' || project.siteAddress === 'Chennai, Tamil Nadu' || project.siteAddress === 'Site Address')) {
          project.siteAddress = siteAddress;
        }
        if (rawBillingAddress) project.billingAddress = String(rawBillingAddress).trim();
        if (rawShippingAddress) project.shippingAddress = String(rawShippingAddress).trim();
        if (siteMapsLink && !project.googleMapsLink) project.googleMapsLink = siteMapsLink;
        if (rawDrawingUrl) project.drawingUrl = rawDrawingUrl;
        if (rawDrawingOriginalName) project.drawingOriginalName = String(rawDrawingOriginalName).trim();
        if (rawCabinDesignUrl) project.cabinDesignUrl = String(rawCabinDesignUrl).trim();
        if (rawCabinDesignOriginalName) project.cabinDesignOriginalName = String(rawCabinDesignOriginalName).trim();
        if (rawOrderDate && parsedOrderDate) project.orderDate = parsedOrderDate;
        if (parsedDeliveryDate) project.expectedDeliveryDate = parsedDeliveryDate;
        if (parsedActualDeliveryDate) project.actualDeliveryDate = parsedActualDeliveryDate;
        if (parsedInstallationDate) project.installationDate = parsedInstallationDate;
        if (rawMaterialDeliveryTime) project.materialDeliveryTime = String(rawMaterialDeliveryTime).trim();
        if (rawExecutive) project.assignedEmployee = rawExecutive;
        if (rawProjectManager) project.projectManager = rawProjectManager;
        if (rawProjectExecutive) project.projectExecutive = rawProjectExecutive;
        if (matchedUser) {
          project.bdmId = matchedUser._id;
          if (!project.bdmPhone && (rawBdmPhone || matchedUser.phone)) {
            project.bdmPhone = rawBdmPhone || matchedUser.phone;
          }
        }
        if (rawBdmPhone) project.bdmPhone = String(rawBdmPhone).trim();
        if (resolvedAssignedTl) {
          project.assignedTl = resolvedAssignedTl;
          project.assignedTlId = resolvedAssignedTlId;
        } else if (customer.assignedTl && !project.assignedTl) {
          project.assignedTl = customer.assignedTl;
          project.assignedTlId = customer.assignedTlId;
        }
        if (resolvedTransportMode) project.transportMode = resolvedTransportMode;
        if (rawTracking) {
          project.vrlLrNumber = rawTracking;
          project.trackingNumber = rawTracking;
        }
        if (rawVehicleNumber) project.vehicleNumber = String(rawVehicleNumber).trim();
        if (rawTransporterName) project.transporterName = String(rawTransporterName).trim();
        if (rawTransporterGst) project.transporterGstNumber = String(rawTransporterGst).trim();
        if (rawTransporterPan) project.transporterPanNumber = String(rawTransporterPan).trim();
        // AMC / Warranty
        if (rawAmcWarranty) project.amcWarranty = String(rawAmcWarranty).trim();
        if (rawMotorWarranty) project.motorWarranty = String(rawMotorWarranty).trim();
        if (rawManufacturingWarranty) project.manufacturingWarranty = String(rawManufacturingWarranty).trim();
        if (rawFreeMaintenance) project.freeMaintenance = String(rawFreeMaintenance).trim();
        if (parsedAmcStartDate) project.amcStartDate = parsedAmcStartDate;
        if (parsedAmcCompleteDate) project.amcCompleteDate = parsedAmcCompleteDate;
        if (resolvedAmcSource) project.amcSource = resolvedAmcSource;
        if (rawQuotationOfferNo) project.quotationOfferNo = String(rawQuotationOfferNo).trim();
        // WhatsApp & Automation
        if (rawWhatsappGroup) project.whatsappGroupId = String(rawWhatsappGroup).trim();
        if (rawWhatsappGroupName) project.whatsappGroupName = rawWhatsappGroupName;
        if (rawAutomationEnabled !== '') project.automationEnabled = parsedAutomationEnabled;
        if (rawUpdateFreq !== '') project.updateFrequencyDays = parsedUpdateFreq;
        if (parsedLastUpdateDate) project.lastUpdateAt = parsedLastUpdateDate;
        if (parsedNextUpdateDate) project.nextUpdateAt = parsedNextUpdateDate;
        if (parsedPostponedUntil) project.postponedUntil = parsedPostponedUntil;
        if (rawPauseReason) project.pauseReason = String(rawPauseReason).trim();
        if (rawProductionStage !== '') project.productionStage = parseExcelNumber(rawProductionStage, 1);
        if (rawProductionTimelineDays !== '') project.productionTimelineDays = parseExcelNumber(rawProductionTimelineDays, 60);
        if (rawEscalationMatrixSent !== '') project.escalationMatrixSent = parseExcelBoolean(rawEscalationMatrixSent, false);
        if (parsedEscalationScheduledAt) project.escalationMatrixScheduledAt = parsedEscalationScheduledAt;
        if (rawDrawingRemCount !== '') project.drawingApprovalReminderCount = parseExcelNumber(rawDrawingRemCount, 0);
        if (parsedDrawingRemNextDue) project.drawingApprovalReminderNextDueAt = parsedDrawingRemNextDue;
        if (rawDrawingRemStopped !== '') project.drawingApprovalReminderStopped = parseExcelBoolean(rawDrawingRemStopped, false);
        if (rawProdPayRemCount !== '') project.productionPaymentReminderCount = parseExcelNumber(rawProdPayRemCount, 0);
        if (parsedProdPayRemNextDue) project.productionPaymentReminderNextDueAt = parsedProdPayRemNextDue;
        if (rawProdPayRemStopped !== '') project.productionPaymentReminderStopped = parseExcelBoolean(rawProdPayRemStopped, false);
        if (rawReadinessRemCount !== '') project.readinessPaymentReminderCount = parseExcelNumber(rawReadinessRemCount, 0);
        if (parsedReadinessRemNextDue) project.readinessPaymentReminderNextDueAt = parsedReadinessRemNextDue;
        if (rawReadinessRemStopped !== '') project.readinessPaymentReminderStopped = parseExcelBoolean(rawReadinessRemStopped, false);
        if (hasWhatsappBackupFields) {
          project.whatsapp = buildWhatsappSubdoc(project.whatsapp);
        }
        if (parsedStageDates) {
          project.stageDates = new Map(Object.entries(parsedStageDates));
        }
        if (parsedInstallationStages) {
          project.installationStages = parsedInstallationStages;
        }
        if (parsedPaymentRequest && parsedPaymentRequest.status) {
          if (parsedPaymentRequest.requestedAt) {
            parsedPaymentRequest.requestedAt = parseExcelDate(parsedPaymentRequest.requestedAt);
          }
          project.paymentRequest = parsedPaymentRequest;
        }
        if (projectNotes) project.notes = projectNotes;
        await project.save();
        summary.projectsUpdated++;

        if (rawWhatsappGroup) {
          try {
            await WhatsAppChannel.findOneAndUpdate(
              { projectId: project._id },
              {
                $set: {
                  whatsappGroupId: String(rawWhatsappGroup).trim(),
                  groupName: rawWhatsappGroupName || `${project.projectName} — Alpha Updates`,
                  projectId: project._id,
                  projectCode: project.projectId,
                  customerId: customer._id,
                  customerName: customer.fullName,
                  groupStatus: parsedWhatsappPaused ? 'PAUSED' : 'ACTIVE',
                  automationEnabled: parsedAutomationEnabled,
                  updateFrequencyDays: parsedUpdateFreq,
                  nextUpdateDate: parsedNextUpdateDate || project.nextUpdateAt,
                  groupInviteLink: rawWhatsappInviteLink ? String(rawWhatsappInviteLink).trim() : undefined,
                },
              },
              { upsert: true, new: true }
            );
          } catch (waErr) {
            console.warn('[ExcelImport] WhatsApp channel sync warning:', waErr);
          }
        }
      } else {
        // Create new Project for this customer
        let newProjectId = '';
        if (rawProjectCode) {
          const candidate = String(rawProjectCode).trim().toUpperCase();
          const inUse = usedProjectIds.has(candidate) || (await Project.exists({ projectId: candidate }));
          if (!inUse) {
            newProjectId = candidate;
          }
        }

        while (!newProjectId || usedProjectIds.has(newProjectId) || (await Project.exists({ projectId: newProjectId }))) {
          newProjectId = await getNextProjectId();
          if (usedProjectIds.has(newProjectId)) {
            const num = parseInt(newProjectId.replace(/\D/g, ''), 10) || 1;
            newProjectId = `ALP-${String(num + 1).padStart(3, '0')}`;
          }
        }
        usedProjectIds.add(newProjectId);

        const nextUpdate = parsedNextUpdateDate || calculateNextUpdateDate(parsedUpdateFreq, new Date());
        const effectiveSiteAddress = (
          siteAddress ||
          customer.address ||
          customerAddress ||
          'Installation Site Address'
        ).trim();

        const createPayload: any = {
          projectId: newProjectId,
          customerId: customer._id,
          customerCode: customer.customerId,
          projectName: projectName || `${customer.fullName} Residence`,
          siteAddress: effectiveSiteAddress,
          billingAddress: rawBillingAddress ? String(rawBillingAddress).trim() : undefined,
          shippingAddress: rawShippingAddress ? String(rawShippingAddress).trim() : undefined,
          googleMapsLink: siteMapsLink || customer.googleMapsLink || customerMapsLink || undefined,
          liftModel,
          liftType,
          numberOfFloors,
          shaftModel,
          liftAmount,
          liftBaseAmount: parsedLiftBaseAmount,
          liftDiscountAmount: parsedLiftDiscountAmount,
          shaftAmount,
          shaftBaseAmount: parsedShaftBaseAmount,
          shaftDiscountAmount: parsedShaftDiscountAmount,
          gstRate: parsedGstRate ?? 18,
          orderValue,
          advancePercentage,
          advanceAmount,
          productionPaymentPercent,
          readinessNotificationPercent,
          dispatchMaterialsPercent,
          afterInstallationPercent,
          totalPaid,
          balanceAmount,
          paymentStatus,
          orderDate: parsedOrderDate,
          expectedDeliveryDate:
            parsedDeliveryDate ||
            (() => {
              const d = new Date(parsedOrderDate);
              d.setDate(d.getDate() + 120);
              return d;
            })(),
          actualDeliveryDate: parsedActualDeliveryDate,
          installationDate: parsedInstallationDate,
          materialDeliveryTime: rawMaterialDeliveryTime ? String(rawMaterialDeliveryTime).trim() : undefined,
          projectStatus,
          assignedEmployee: rawExecutive || customer.assignedEmployee || matchedUser?.name || currentUser?.name || 'CRM Team',
          projectManager: rawProjectManager || undefined,
          projectExecutive: rawProjectExecutive || rawExecutive || undefined,
          bdmId: matchedUser?._id || customer.bdmId,
          bdmPhone: rawBdmPhone || matchedUser?.phone || customer.bdmPhone,
          assignedTl: resolvedAssignedTl || customer.assignedTl || undefined,
          assignedTlId: resolvedAssignedTlId || customer.assignedTlId || undefined,
          transportMode: resolvedTransportMode || 'VRL',
          vrlLrNumber: rawTracking || undefined,
          trackingNumber: rawTracking || undefined,
          vehicleNumber: rawVehicleNumber ? String(rawVehicleNumber).trim() : undefined,
          transporterName: rawTransporterName ? String(rawTransporterName).trim() : undefined,
          transporterGstNumber: rawTransporterGst ? String(rawTransporterGst).trim() : undefined,
          transporterPanNumber: rawTransporterPan ? String(rawTransporterPan).trim() : undefined,
          drawingUrl: rawDrawingUrl || undefined,
          drawingOriginalName: rawDrawingOriginalName ? String(rawDrawingOriginalName).trim() : undefined,
          cabinDesignUrl: rawCabinDesignUrl ? String(rawCabinDesignUrl).trim() : undefined,
          cabinDesignOriginalName: rawCabinDesignOriginalName ? String(rawCabinDesignOriginalName).trim() : undefined,
          amcWarranty: rawAmcWarranty ? String(rawAmcWarranty).trim() : undefined,
          motorWarranty: rawMotorWarranty ? String(rawMotorWarranty).trim() : undefined,
          manufacturingWarranty: rawManufacturingWarranty ? String(rawManufacturingWarranty).trim() : undefined,
          freeMaintenance: rawFreeMaintenance ? String(rawFreeMaintenance).trim() : undefined,
          amcStartDate: parsedAmcStartDate,
          amcCompleteDate: parsedAmcCompleteDate,
          amcSource: resolvedAmcSource,
          quotationOfferNo: rawQuotationOfferNo ? String(rawQuotationOfferNo).trim() : undefined,
          whatsappGroupId: rawWhatsappGroup ? String(rawWhatsappGroup).trim() : undefined,
          whatsappGroupName: rawWhatsappGroupName || (rawWhatsappGroup ? `${projectName} — Alpha Updates` : undefined),
          automationEnabled: parsedAutomationEnabled,
          updateFrequencyDays: parsedUpdateFreq,
          lastUpdateAt: parsedLastUpdateDate,
          nextUpdateAt: nextUpdate,
          postponedUntil: parsedPostponedUntil,
          pauseReason: rawPauseReason ? String(rawPauseReason).trim() : undefined,
          productionStage: rawProductionStage !== '' ? parseExcelNumber(rawProductionStage, 1) : 1,
          productionTimelineDays: rawProductionTimelineDays !== '' ? parseExcelNumber(rawProductionTimelineDays, 60) : 60,
          escalationMatrixSent: rawEscalationMatrixSent !== '' ? parseExcelBoolean(rawEscalationMatrixSent, false) : false,
          escalationMatrixScheduledAt: parsedEscalationScheduledAt,
          drawingApprovalReminderCount: rawDrawingRemCount !== '' ? parseExcelNumber(rawDrawingRemCount, 0) : 0,
          drawingApprovalReminderNextDueAt: parsedDrawingRemNextDue,
          drawingApprovalReminderStopped: rawDrawingRemStopped !== '' ? parseExcelBoolean(rawDrawingRemStopped, false) : false,
          productionPaymentReminderCount: rawProdPayRemCount !== '' ? parseExcelNumber(rawProdPayRemCount, 0) : 0,
          productionPaymentReminderNextDueAt: parsedProdPayRemNextDue,
          productionPaymentReminderStopped: rawProdPayRemStopped !== '' ? parseExcelBoolean(rawProdPayRemStopped, false) : false,
          readinessPaymentReminderCount: rawReadinessRemCount !== '' ? parseExcelNumber(rawReadinessRemCount, 0) : 0,
          readinessPaymentReminderNextDueAt: parsedReadinessRemNextDue,
          readinessPaymentReminderStopped: rawReadinessRemStopped !== '' ? parseExcelBoolean(rawReadinessRemStopped, false) : false,
          notes: projectNotes,
        };

        if (hasWhatsappBackupFields) {
          createPayload.whatsapp = buildWhatsappSubdoc(null, nextUpdate);
        }
        if (parsedStageDates) {
          createPayload.stageDates = parsedStageDates;
        }
        if (parsedInstallationStages) {
          createPayload.installationStages = parsedInstallationStages;
        }
        if (parsedPaymentRequest && parsedPaymentRequest.status) {
          if (parsedPaymentRequest.requestedAt) {
            parsedPaymentRequest.requestedAt = parseExcelDate(parsedPaymentRequest.requestedAt);
          }
          createPayload.paymentRequest = parsedPaymentRequest;
        }

        project = await Project.create(createPayload);

        isNewProject = true;
        summary.projectsCreated++;

        // Activity log
        await logProjectActivity({
          projectId: project._id,
          projectCode: newProjectId,
          type: 'STATUS_CHANGE',
          description: `Project created via Excel bulk import. Initial status: ${projectStatus}, Order Value: ₹${orderValue.toLocaleString('en-IN')}`,
          userId: currentUser?._id,
          userName: currentUser?.name || 'Excel Importer',
        });

        if (rawWhatsappGroup) {
          try {
            await WhatsAppChannel.findOneAndUpdate(
              { projectId: project._id },
              {
                $set: {
                  whatsappGroupId: String(rawWhatsappGroup).trim(),
                  groupName: rawWhatsappGroupName || `${projectName} — Alpha Updates`,
                  projectId: project._id,
                  projectCode: project.projectId,
                  customerId: customer._id,
                  customerName: customer.fullName,
                  groupStatus: parsedWhatsappPaused ? 'PAUSED' : 'ACTIVE',
                  automationEnabled: parsedAutomationEnabled,
                  updateFrequencyDays: parsedUpdateFreq,
                  nextUpdateDate: nextUpdate,
                  groupInviteLink: rawWhatsappInviteLink ? String(rawWhatsappInviteLink).trim() : undefined,
                  participants:
                    Array.isArray(parsedWaParticipants) && parsedWaParticipants.length > 0
                      ? parsedWaParticipants
                      : [{ phoneNumber: customer.phoneNumber, name: customer.fullName, role: 'MEMBER' }],
                },
              },
              { upsert: true, new: true }
            );
          } catch (waErr) {
            console.warn('[ExcelImport] WhatsApp channel link warning:', waErr);
          }
        }
      }

      items.push({
        rowNumber: rowNum,
        customerCode: customer.customerId,
        customerName: customer.fullName,
        phone: customer.phoneNumber,
        projectCode: project?.projectId,
        projectName: project?.projectName,
        stage: project?.projectStatus,
        orderValue: project?.orderValue,
        isNewCustomer,
        isNewProject,
      });
    } catch (rowErr: any) {
      console.error(`[ExcelImport] Error processing row ${rowNum}:`, rowErr);
      summary.errorsCount++;
      errors.push({
        rowNumber: rowNum,
        customerName: raw['Customer Name'] || raw['Customer'] || raw['Name'] || 'Unknown',
        projectName: raw['Project Name'] || raw['Project'] || 'Unknown',
        reason: rowErr.message || 'Row processing failure',
      });
    }
  }

  // =========================================================================
  // Companion Backup Sheets Auto-Restore (Payments, Quotations, Site Problems, QC Reports)
  // Triggered seamlessly when uploading a full CRM backup workbook (.xlsx)
  // =========================================================================
  const hasCompanionSheets = ['Payments', 'Quotations', 'Site Problems', 'QC Reports'].some((name) =>
    workbook.SheetNames.includes(name)
  );

  if (hasCompanionSheets) {
    const [allCustomersNow, allProjectsNow] = await Promise.all([
      Customer.find({}).select('_id customerId fullName').lean(),
      Project.find({}).select('_id projectId customerId projectName').lean(),
    ]);
    const custMap = new Map<string, any>();
    for (const c of allCustomersNow) custMap.set(String(c.customerId).toUpperCase(), c);
    const projMap = new Map<string, any>();
    for (const p of allProjectsNow) projMap.set(String(p.projectId).toUpperCase(), p);

    // 1. Restore Payments sheet (idempotent deduplication)
    if (workbook.SheetNames.includes('Payments')) {
      const payRows: any[] = XLSX.utils.sheet_to_json(workbook.Sheets['Payments'], { defval: '' });
      for (const r of payRows) {
        try {
          const projectCode = String(r['Project Code'] || '').trim().toUpperCase();
          const customerCode = String(r['Customer Code'] || '').trim().toUpperCase();
          const amountPaid = parseExcelNumber(r['Amount Paid'], 0);
          if (!projectCode || amountPaid <= 0) continue;

          const proj = projMap.get(projectCode);
          if (!proj) continue;
          const cust = custMap.get(customerCode);
          const customerId = cust?._id || proj.customerId;
          const receiptNumber = String(r['Receipt Number'] || '').trim() || undefined;
          const txRef = String(r['Transaction Reference'] || `RESTORE-${projectCode}-${amountPaid}`).trim();
          const payDate = parseExcelDate(r['Payment Date']) || new Date();

          const existing = receiptNumber
            ? await Payment.exists({ receiptNumber })
            : await Payment.exists({ projectId: proj._id, amountPaid, transactionReference: txRef });
          if (existing) continue;

          const methodRaw = String(r['Payment Method'] || 'BANK_TRANSFER').trim().toUpperCase();
          const validMethods = ['BANK_TRANSFER', 'RTGS_NEFT', 'UPI', 'CHEQUE', 'CASH'];
          const statusRaw = String(r['Payment Status'] || 'SUCCESS').trim().toUpperCase();
          const validStatuses = ['SUCCESS', 'PENDING', 'FAILED'];

          await Payment.create({
            projectId: proj._id,
            projectCode,
            customerId,
            customerName: String(r['Customer Name'] || cust?.fullName || 'Customer').trim(),
            totalOrderValue: parseExcelNumber(r['Total Order Value'], 0),
            advanceRequired: parseExcelNumber(r['Advance Required'], 0),
            amountPaid,
            balanceAmount: parseExcelNumber(r['Balance Amount'], 0),
            paymentType: String(r['Payment Type'] || 'Payment 1').trim(),
            paymentDate: payDate,
            paymentMethod: (validMethods.includes(methodRaw) ? methodRaw : 'BANK_TRANSFER') as any,
            transactionReference: txRef,
            paymentStatus: (validStatuses.includes(statusRaw) ? statusRaw : 'SUCCESS') as any,
            receiptNumber,
            receiptUrl: String(r['Receipt URL'] || '').trim() || undefined,
            notes: String(r['Notes'] || '').trim() || undefined,
          });
          summary.paymentsRestored = (summary.paymentsRestored || 0) + 1;
        } catch (payErr: any) {
          console.warn('[ExcelImport] Payments restore row warning:', payErr?.message);
        }
      }
    }

    // 2. Restore Quotations sheet (idempotent by unique Offer No)
    if (workbook.SheetNames.includes('Quotations')) {
      const qRows: any[] = XLSX.utils.sheet_to_json(workbook.Sheets['Quotations'], { defval: '' });
      for (const r of qRows) {
        try {
          const offerNo = String(r['Offer No'] || '').trim();
          const baseOfferNo = String(r['Base Offer No'] || '').trim();
          if (!offerNo || !baseOfferNo) continue;

          const exists = await Quotation.exists({ offerNo });
          if (exists) continue;

          const qData = safeParseJson<Record<string, any>>(r['Quotation Data JSON']) || {};
          const bdmUser = findMatchingUser(r['BDM Email'], r['BDM Name'], 'BDM');
          const createdCustCode = String(r['Created Customer Code'] || '').trim().toUpperCase();
          const createdProjCode = String(r['Created Project Code'] || '').trim().toUpperCase();
          const createdCust = createdCustCode ? custMap.get(createdCustCode) : null;
          const createdProj = createdProjCode ? projMap.get(createdProjCode) : null;
          const stageNum = Math.min(4, Math.max(1, parseExcelNumber(r['Stage'], 1))) as 1 | 2 | 3 | 4;
          const rawStatus = String(r['Status'] || 'DRAFT').trim().toUpperCase();
          const validQStatuses = ['DRAFT', 'SENT_TO_CUSTOMER', 'FINALIZED', 'APPROVAL_REQUESTED', 'CRM_APPROVED', 'REJECTED'];

          await Quotation.create({
            offerNo,
            baseOfferNo,
            stage: stageNum,
            status: (validQStatuses.includes(rawStatus) ? rawStatus : 'DRAFT') as any,
            customerName: String(r['Customer Name'] || 'Customer').trim(),
            customerPhone: String(r['Customer Phone'] || '').trim() || undefined,
            customerCity: String(r['Customer City'] || '').trim() || undefined,
            customerGoogleMapsLink: String(r['Customer Google Maps Link'] || '').trim() || undefined,
            data: qData,
            bdmId: bdmUser?._id,
            bdmName: String(r['BDM Name'] || bdmUser?.name || '').trim() || undefined,
            bdmEmail: String(r['BDM Email'] || bdmUser?.email || '').trim().toLowerCase() || undefined,
            bdmPhone: String(r['BDM Phone'] || bdmUser?.phone || '').trim() || undefined,
            createdByRole: String(r['Created By Role'] || 'BDM').trim(),
            createdByName: String(r['Created By Name'] || '').trim() || undefined,
            createdCustomerId: createdCust?._id,
            createdCustomerCode: createdCustCode || undefined,
            createdProjectId: createdProj?._id,
            createdProjectCode: createdProjCode || undefined,
            stageNotes: String(r['Stage Notes'] || '').trim() || undefined,
            sentToWhatsAppAt: parseExcelDate(r['Sent To WhatsApp At']),
            finalizedAt: parseExcelDate(r['Finalized At']),
            approvalRequestedAt: parseExcelDate(r['Approval Requested At']),
            approvalRequestedByName: String(r['Approval Requested By Name'] || '').trim() || undefined,
            approvalRequestedByRole: String(r['Approval Requested By Role'] || '').trim() || undefined,
            crmApprovedAt: parseExcelDate(r['CRM Approved At']),
          });
          summary.quotationsRestored = (summary.quotationsRestored || 0) + 1;
        } catch (qErr: any) {
          console.warn('[ExcelImport] Quotations restore row warning:', qErr?.message);
        }
      }
    }

    // 3. Restore Site Problems sheet (idempotent by unique Problem ID)
    if (workbook.SheetNames.includes('Site Problems')) {
      const spRows: any[] = XLSX.utils.sheet_to_json(workbook.Sheets['Site Problems'], { defval: '' });
      for (const r of spRows) {
        try {
          const problemId = String(r['Problem ID'] || '').trim();
          const problemDescription = String(r['Problem Description'] || '').trim();
          if (!problemId || !problemDescription) continue;

          const exists = await SiteProblem.exists({ problemId });
          if (exists) continue;

          const custCode = String(r['Customer Code'] || '').trim().toUpperCase();
          const projCode = String(r['Project Code'] || '').trim().toUpperCase();
          const cust = custCode ? custMap.get(custCode) : null;
          const proj = projCode ? projMap.get(projCode) : null;
          const rawType = String(r['Problem Type'] || 'POST_HANDOVER_CALLBACK').trim().toUpperCase();
          const rawStatus = String(r['Status'] || 'ASSIGNED').trim().toUpperCase();
          const parsedImages = safeParseJson<string[]>(r['Images JSON']) || [];

          await SiteProblem.create({
            problemId,
            problemType: rawType === 'SITE_INSPECTION' ? 'SITE_INSPECTION' : 'POST_HANDOVER_CALLBACK',
            customerId: cust?._id,
            customerCode: custCode || undefined,
            customerName: String(r['Customer Name'] || cust?.fullName || 'Customer').trim(),
            customerPhone: String(r['Customer Phone'] || '').trim() || undefined,
            projectId: proj?._id,
            projectCode: projCode || undefined,
            projectName: String(r['Project Name'] || proj?.projectName || '').trim() || undefined,
            siteAddress: String(r['Site Address'] || '').trim() || undefined,
            problemDescription,
            images: Array.isArray(parsedImages) ? parsedImages : [],
            status: rawStatus === 'FINISHED' ? 'FINISHED' : 'ASSIGNED',
            assignedTo: String(r['Assigned To'] || 'Sundaram').trim(),
            reportedByName: String(r['Reported By Name'] || '').trim() || undefined,
            reportedByRole: String(r['Reported By Role'] || '').trim() || undefined,
            finishedAt: parseExcelDate(r['Finished At']),
            finishedByName: String(r['Finished By Name'] || '').trim() || undefined,
            resolutionNotes: String(r['Resolution Notes'] || '').trim() || undefined,
          });
          summary.siteProblemsRestored = (summary.siteProblemsRestored || 0) + 1;
        } catch (spErr: any) {
          console.warn('[ExcelImport] Site Problems restore row warning:', spErr?.message);
        }
      }
    }

    // 4. Restore QC Reports sheet (idempotent by unique Report ID)
    if (workbook.SheetNames.includes('QC Reports')) {
      const qcRows: any[] = XLSX.utils.sheet_to_json(workbook.Sheets['QC Reports'], { defval: '' });
      for (const r of qcRows) {
        try {
          const reportId = String(r['Report ID'] || '').trim().toUpperCase();
          if (!reportId) continue;

          const exists = await QCReport.exists({ reportId });
          if (exists) continue;

          const meta = safeParseJson<Record<string, any>>(r['QC Report JSON']) || {};
          const custCode = String(r['Customer Code'] || '').trim().toUpperCase();
          const projCode = String(r['Project Code'] || '').trim().toUpperCase();
          const cust = custCode ? custMap.get(custCode) : null;
          const proj = projCode ? projMap.get(projCode) : null;

          await QCReport.create({
            ...meta,
            reportId,
            reportDate: String(r['Report Date'] || meta.reportDate || '').trim() || new Date().toISOString().slice(0, 10),
            region: String(r['Region'] || meta.region || 'Chennai').trim(),
            jobNo: String(r['Job No'] || meta.jobNo || reportId).trim(),
            clientName: String(r['Client Name'] || meta.clientName || 'Client').trim(),
            clientPhone: String(r['Client Phone'] || meta.clientPhone || '0000000000').trim(),
            propertyStage: meta.propertyStage || 'Under Construction',
            installationArea: meta.installationArea || 'Indoor',
            product: meta.product || 'Home Lift',
            floorConfig: typeof meta.floorConfig === 'number' ? meta.floorConfig : 2,
            customerId: cust?._id,
            projectId: proj?._id,
            status: String(r['Status'] || meta.status || 'SUBMITTED').toUpperCase() === 'DRAFT' ? 'DRAFT' : 'SUBMITTED',
            approvalStatus: ['PENDING', 'APPROVED', 'REJECTED'].includes(String(r['Approval Status'] || meta.approvalStatus || 'PENDING').toUpperCase())
              ? String(r['Approval Status'] || meta.approvalStatus || 'PENDING').toUpperCase()
              : 'PENDING',
          });
          summary.qcReportsRestored = (summary.qcReportsRestored || 0) + 1;
        } catch (qcErr: any) {
          console.warn('[ExcelImport] QC Reports restore row warning:', qcErr?.message);
        }
      }
    }
  }

  const extraParts: string[] = [];
  if (summary.paymentsRestored) extraParts.push(`Payments: +${summary.paymentsRestored}`);
  if (summary.quotationsRestored) extraParts.push(`Quotations: +${summary.quotationsRestored}`);
  if (summary.siteProblemsRestored) extraParts.push(`Site Problems: +${summary.siteProblemsRestored}`);
  if (summary.qcReportsRestored) extraParts.push(`QC Reports: +${summary.qcReportsRestored}`);

  return {
    success: true,
    message: `Excel import processed ${summary.totalRows} row(s). Customers: +${summary.customersCreated} new, ~${summary.customersUpdated} updated. Projects: +${summary.projectsCreated} new, ~${summary.projectsUpdated} updated.${
      extraParts.length > 0 ? ' Restored: ' + extraParts.join(', ') + '.' : ''
    }`,
    summary,
    items,
    errors,
  };
}

/**
 * Generates an Excel Template workbook buffer with sample rows and guidance
 */
export function generateImportTemplateBuffer(): Buffer {
  const wb = XLSX.utils.book_new();

  // Sheet 1: Data Import
  const templateHeaders = [
    // Customer Details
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
    'Old Customer',
    'Customer Notes',
    // Project Details
    'Project Code',
    'Project Name *',
    'Site Address *',
    'Site Google Maps Link',
    'Lift Model',
    'Lift Type',
    'Number of Floors',
    'Shaft Model',
    'Drawing URL',
    'Order Value (INR) *',
    'Lift Amount (INR)',
    'Lift Base Amount (INR)',
    'Lift Discount Amount (INR)',
    'Shaft Amount (INR)',
    'Shaft Base Amount (INR)',
    'Shaft Discount Amount (INR)',
    'Advance Percentage (%)',
    'Advance Amount (INR)',
    'Total Paid (INR)',
    'Balance Amount (INR)',
    'Payment Status',
    'Production Payment (%)',
    'Readiness Notification (%)',
    'Dispatch Materials (%)',
    'After Installation (%)',
    'Current Stage',
    'Order Date (DD/MM/YYYY)',
    'Expected Delivery Date (DD/MM/YYYY)',
    'Actual Delivery Date (DD/MM/YYYY)',
    'Installation Date (DD/MM/YYYY)',
    'Assigned Executive',
    'Project Manager',
    'Project Executive',
    'Assigned TL',
    'BDM Phone',
    'VRL LR Tracking Number',
    'WhatsApp Group ID',
    'WhatsApp Group Name',
    'WhatsApp Automation Enabled',
    'Update Frequency (Days)',
    'Project Notes',
  ];

  const sampleRows = [
    [
      'CUST-001',
      'Rajesh Kumar',
      '9876543210',
      '9876543210',
      'rajesh.kumar@gmail.com',
      'Flat 402',
      '100 Feet Road',
      'Near Metro Station',
      'Bengaluru',
      'Karnataka',
      '560038',
      '#42, Flat 402, 100 Feet Road, Indiranagar, Bengaluru, Karnataka - 560038',
      'https://maps.google.com/?q=12.9716,77.5946',
      'Residential',
      'Architect Referral',
      'Yes',
      'No',
      'Client prefers weekend phone calls only',
      'ALP-001',
      'Kumar Residence',
      '#42, 100 Feet Road, Indiranagar, Bengaluru',
      'https://maps.google.com/?q=12.9716,77.5946',
      'AE 01 - Hydralic Home Series',
      'Home Lift',
      'G+2',
      'Civil Shaft',
      '',
      1250000,
      1250000,
      1200000,
      0,
      0,
      0,
      0,
      30,
      375000,
      375000,
      875000,
      'ADVANCE_PAID',
      40,
      30,
      0,
      0,
      'Site Visit',
      '10/01/2026',
      '15/04/2026',
      '',
      '',
      'Srinivasan (TL)',
      'Srinivasan (TL)',
      'Srinivasan (TL)',
      'Srinivasan (TL)',
      '9876500001',
      '',
      '120363024888123456@g.us',
      'Kumar Residence — Alpha Updates',
      'Yes',
      20,
      'Hydraulic Home Elevator for private villa, cabin design approved',
    ],
    [
      'CUST-002',
      'Priya Sharma',
      '9845123456',
      '9845123456',
      'priya.sharma@outlook.com',
      'Villa 18',
      'Palm Meadows Avenue',
      'Opposite Clubhouse',
      'Bengaluru',
      'Karnataka',
      '560066',
      'Villa 18, Palm Meadows, Whitefield, Bengaluru, Karnataka - 560066',
      'https://maps.google.com/?q=12.9698,77.7499',
      'Villa',
      'Digital Ad',
      'Yes',
      'No',
      'Requires silent motor specifications',
      'ALP-002',
      'Sharma Villa',
      'Villa 18, Palm Meadows, Whitefield, Bengaluru',
      'https://maps.google.com/?q=12.9698,77.7499',
      'Alpha EV',
      'Villa Elevator',
      'G+1',
      'ACP Shaft',
      '',
      1400000,
      1100000,
      1100000,
      0,
      300000,
      300000,
      0,
      30,
      420000,
      420000,
      980000,
      'ADVANCE_PAID',
      40,
      30,
      0,
      0,
      'Advance Payment Received',
      '15/02/2026',
      '20/05/2026',
      '',
      '',
      'Sundaram',
      'Sundaram',
      'Sundaram',
      'Sundaram',
      '9876500002',
      '',
      '',
      '',
      'Yes',
      20,
      '3 passenger panoramic cabin finish with glass shaft',
    ],
    [
      'CUST-003',
      'Venkat Raman',
      '9900112233',
      '9900112233',
      'venkat@ramangroup.in',
      'No. 88',
      '2nd Main Road',
      'Anna Nagar West Extension',
      'Chennai',
      'Tamil Nadu',
      '600040',
      'No. 88, 2nd Main Road, Anna Nagar West, Chennai, Tamil Nadu - 600040',
      'https://maps.google.com/?q=13.0850,80.2101',
      'Commercial',
      'Direct',
      'Yes',
      'No',
      'Commercial office building with high traffic',
      'ALP-003',
      'Raman Commercial Center',
      'No. 88, Anna Nagar West, Chennai',
      'https://maps.google.com/?q=13.0850,80.2101',
      'AE 02 Gearless Rope Home Series',
      'Commercial',
      'G+4',
      'Glass Shaft',
      '',
      2200000,
      1700000,
      1700000,
      0,
      500000,
      500000,
      0,
      30,
      660000,
      1540000,
      660000,
      'PARTIAL_PAID',
      40,
      20,
      5,
      5,
      'Material in transit',
      '01/12/2025',
      '10/03/2026',
      '',
      '',
      'Bala',
      'Bala',
      'Bala',
      'Bala',
      '9876500003',
      'VRL-BLR-884920',
      '120363024888789012@g.us',
      'Raman Commercial — Alpha Updates',
      'Yes',
      15,
      '6 passenger MRL gearless lift in transit via VRL Logistics',
    ],
  ];

  const wsData = [templateHeaders, ...sampleRows];
  const ws1 = XLSX.utils.aoa_to_sheet(wsData);

  // Set column widths dynamically
  ws1['!cols'] = templateHeaders.map((h) => ({
    wch: Math.min(Math.max(h.length + 4, 14), 50),
  }));

  XLSX.utils.book_append_sheet(wb, ws1, 'Data Import');

  // Sheet 2: Guidelines & Allowed Values
  const guideData = [
    ['Alpha CRM Excel Import Comprehensive Reference Guide', ''],
    ['Field Name', 'Description, Permitted Formats & Default Values'],
    ['--- CUSTOMER FIELDS ---', '---------------------------------------------------------------------------------'],
    ['Customer Code', 'e.g. CUST-001. If provided, updates existing or sets customer code. If left blank, continuous sequential code is generated.'],
    ['Customer Name *', 'Full name of customer or project owner (Mandatory).'],
    ['Phone Number *', '10-digit primary contact mobile number (Mandatory).'],
    ['WhatsApp Number', '10-digit mobile number for milestone group automation (Defaults to Phone Number).'],
    ['Email', 'Customer email address for proposal and invoice dispatches.'],
    ['Door No / Street / Landmark', 'Flat, door, street, and landmark details for precise dispatch address.'],
    ['City / State / Pincode', 'Customer residential or billing location (Defaults to Chennai, Tamil Nadu).'],
    ['Customer Address', 'Full customer mailing address or Google Maps location link.'],
    ['Customer Google Maps Link', 'Direct Google Maps web link (https://maps.google.com/...) for location routing.'],
    ['Customer Type', 'Residential | Villa | Commercial | Builder (Default: Residential)'],
    ['Lead Source', 'Architect Referral | Digital Ad | Website | Walk-in | Direct | Referral (Default: Excel Import)'],
    ['WhatsApp Opt-In', 'Yes | No | true | false (Default: Yes). Enables Meta WhatsApp notifications.'],
    ['Old Customer', 'Yes | No | true | false (Default: No). Designates historical pre-existing accounts.'],
    ['Customer Notes', 'Special customer preferences, gate access rules, or interaction history.'],
    ['--- ELEVATOR PROJECT FIELDS ---', '---------------------------------------------------------------------------------'],
    ['Project Code', 'e.g. ALP-001. If provided, updates existing project; if left blank, next sequential ALP-XXX is created.'],
    ['Project Name *', 'Project identification title (e.g. "Kumar Residence"). Defaults to "<Customer Name> Residence".'],
    ['Site Address *', 'Physical elevator installation site address (Mandatory). Defaults to Customer Address.'],
    ['Site Google Maps Link', 'Direct Google Maps web URL pointing to the exact installation site gate.'],
    ['Lift Model', 'AE 01 - Hydralic Home Series | AE 01 Home Series | AE 02 Gearless Rope Home Series | AE 03 Gearless Belt Home series | Alpha EV | Alpha Premier | Alpha Luxe | Hydraulic Home Series'],
    ['Lift Type', 'Home Lift | Villa Elevator | Glass Panoramic | Commercial | Dumbwaiter (Default: Home Lift)'],
    ['Number of Floors', 'e.g. G+1, G+2, G+3, 2 Stops, 3 Stops, 4 Stops (Default: G+1)'],
    ['Shaft Model', 'Civil Shaft | ACP Shaft | Glass Shaft | MS Structure | Customer Scope (Default: Civil Shaft)'],
    ['Drawing URL', 'URL or path to uploaded technical elevator CAD/PDF drawing.'],
    ['Order Value (INR) *', 'Total contracted elevator project amount in INR (e.g. 1250000).'],
    ['Lift Amount (INR)', 'Portion of order value attributable to the lift machine & cabin.'],
    ['Lift Base Amount / Discount', 'Base catalog price and discount amount for lift component.'],
    ['Shaft Amount (INR)', 'Portion of order value attributable to external elevator shaft.'],
    ['Shaft Base Amount / Discount', 'Base catalog price and discount amount for shaft structure.'],
    ['Advance Percentage (%)', 'Advance booking percentage (Default: 30%).'],
    ['Advance Amount (INR)', 'Initial advance payment amount (calculated from Advance % if left empty).'],
    ['Total Paid (INR)', 'Total cumulative amount received to date (Defaults to Advance Amount).'],
    ['Balance Amount (INR)', 'Remaining unpaid balance (Defaults to Order Value minus Total Paid).'],
    ['Payment Status', 'PENDING | ADVANCE_PAID | PARTIAL_PAID | FULLY_PAID (Auto-calculated if blank).'],
    ['Stage Payment Percentages (%)', 'Production Payment % (default 40), Readiness Notification % (default 30), Dispatch Materials % (default 0), After Installation % (default 0).'],
    ['Current Stage', 'Any milestone stage name:\n• Advance Payment Received\n• Site Visit\n• Drawing and Cabin\n• Drawing and Cabin Design Approval\n• Production Payment\n• Production in progress\n• Readiness Payment\n• Material ready to Dispatch\n• Material in transit\n• Pre Site Visit\n• Material Delivered\n• Installation in Progress\n• Installation Done Payment Pending\n• Handover\n• Project Completed'],
    ['Order Date / Delivery Dates', 'Order Date, Expected Delivery Date, Actual Delivery Date, Installation Date (DD/MM/YYYY).'],
    ['Team Assignments', 'Assigned Executive, Project Manager, Project Executive (e.g. Srinivasan (TL), Sundaram, Bala, etc.).'],
    ['Assigned TL', 'Assigned Team Lead: Srinivasan (TL) | Sundaram | Bala. Restricts visibility so only the assigned TL can access this customer and their projects.'],
    ['BDM Phone', '10-digit WhatsApp number of assigned Business Development Manager.'],
    ['VRL LR Tracking Number', 'VRL Logistics LR tracking number for transit status tracking.'],
    ['WhatsApp Group ID / Name', 'WATI WhatsApp Group ID (e.g. 120363024888123456@g.us) and Group Name.'],
    ['WhatsApp Automation Enabled', 'Yes | No (Default: Yes). Enables automated scheduled updates to client WhatsApp group.'],
    ['Update Frequency (Days)', 'Periodic frequency for automated status dispatch (Default: 20 days; 10, 15, 20).'],
    ['Project Notes', 'Engineering site notes, shaft preparation remarks, or project milestone updates.'],
  ];

  const ws2 = XLSX.utils.aoa_to_sheet(guideData);
  ws2['!cols'] = [{ wch: 32 }, { wch: 85 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'Reference Guide');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
