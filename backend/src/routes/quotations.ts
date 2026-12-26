import { Router, Request, Response, NextFunction } from 'express';
import { Quotation, Customer, Project, User, Reminder } from '../models';
import { whatsAppWebBot, watiService } from '../services/whatsapp';
import { generateOrSaveQuotationPdf } from '../services/quotation/quotationPdfGenerator';
import { getNextProjectId, getNextCustomerId } from '../utils/idGenerators';
import { invalidateApiCache } from '../utils/apiCache';
import * as XLSX from 'xlsx';
import jwt from 'jsonwebtoken';
import { config } from '../config';

export const quotationRouter = Router();

// Optional authentication middleware: if token present, sets req.user
async function optionalAuth(req: any, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    const queryToken = req.query?.token as string | undefined;
    let token: string | undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (queryToken) {
      token = queryToken;
    }

    if (token) {
      const decoded = jwt.verify(token, config.jwtSecret, { ignoreExpiration: true }) as any;
      if (decoded && decoded.id) {
        const user = await User.findById(decoded.id);
        if (user && user.isActive) {
          if (/^balaji@/i.test(user.email || '') && user.role !== 'BDM') {
            user.role = 'BDM';
          }
          req.user = user;
        }
      }
    }
  } catch (err) {
    // Ignore invalid tokens for optional auth
  }
  next();
}

quotationRouter.use(optionalAuth);

function isAshiqurRahmanUser(user?: { email?: string; name?: string } | null): boolean {
  if (!user) return false;
  const email = String(user.email || '').toLowerCase().trim();
  const name = String(user.name || '').toLowerCase().trim();
  return (
    email === 'admin@alphaelevators.com' ||
    email === 'admin@alphaelevators.in' ||
    email === 'ashiqur@alphaelevators.com' ||
    email === 'ashiqur@alphaelevators.in' ||
    name.includes('ashiqur')
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isBdmRoleUser(user?: { role?: string; email?: string } | null): boolean {
  if (!user) return false;
  if (String(user.role || '').toUpperCase() === 'BDM') return true;
  if (/^balaji@/i.test(String(user.email || '').trim())) return true;
  return false;
}

/**
 * Builds a STRICT MongoDB filter so a logged-in BDM user ONLY sees quotations
 * created by / owned by their own BDM account — never any other BDM's quotations.
 */
function buildStrictBdmQuotationFilter(user: any): Record<string, any> {
  const userId = user._id;
  const userIdStr = String(user._id);
  const userEmail = String(user.email || '').trim().toLowerCase();
  const userName = String(user.name || '').trim();

  const ownerOrClauses: any[] = [
    { createdById: userId },
    { createdById: userIdStr },
    { bdmId: userId },
  ];

  // Legacy fallback ONLY for historical documents missing both bdmId and createdById
  const legacyIdentityClauses: any[] = [];
  if (userEmail) {
    legacyIdentityClauses.push({ bdmEmail: userEmail });
  }
  if (userName) {
    const exactNameRegex = new RegExp(`^${escapeRegex(userName)}$`, 'i');
    legacyIdentityClauses.push({ bdmName: exactNameRegex });
    legacyIdentityClauses.push({ createdByName: exactNameRegex });
  }
  if (legacyIdentityClauses.length > 0) {
    ownerOrClauses.push({
      $and: [
        { $or: [{ bdmId: { $exists: false } }, { bdmId: null }] },
        { $or: [{ createdById: { $exists: false } }, { createdById: null }] },
        { $or: legacyIdentityClauses },
      ],
    });
  }

  return {
    $and: [
      { $or: ownerOrClauses },
      // Never match a quotation explicitly created by a different BDM user
      {
        $or: [
          { createdById: { $exists: false } },
          { createdById: null },
          { createdById: userId },
          { createdById: userIdStr },
          { createdByRole: { $ne: 'BDM' } },
        ],
      },
      // Never match a quotation explicitly assigned to a different bdmId
      {
        $or: [
          { bdmId: { $exists: false } },
          { bdmId: null },
          { bdmId: userId },
        ],
      },
    ],
  };
}

/**
 * Strictly checks whether a single Quotation document belongs to the given BDM user.
 */
function isQuotationOwnedByBdm(doc: any, user: any): boolean {
  if (!doc || !user) return false;
  const userIdStr = String(user._id || user.id || '');
  if (!userIdStr) return false;

  const docCreatedById = doc.createdById ? String(doc.createdById) : '';
  const docCreatedByRole = String(doc.createdByRole || '').toUpperCase();
  const docBdmId = doc.bdmId ? String(doc.bdmId) : '';

  // Reject if created by a different BDM or assigned to a different BDM
  if (docCreatedById && docCreatedByRole === 'BDM' && docCreatedById !== userIdStr) {
    return false;
  }
  if (docBdmId && docBdmId !== userIdStr) {
    return false;
  }

  if (docCreatedById === userIdStr || docBdmId === userIdStr) {
    return true;
  }

  // Legacy fallback only when neither createdById nor bdmId is set
  if (!docCreatedById && !docBdmId) {
    const userEmail = String(user.email || '').trim().toLowerCase();
    const docEmail = String(doc.bdmEmail || '').trim().toLowerCase();
    if (userEmail && docEmail && userEmail === docEmail) return true;

    const userName = String(user.name || '').trim().toLowerCase();
    const docBdmName = String(doc.bdmName || '').trim().toLowerCase();
    const docCreatedByName = String(doc.createdByName || '').trim().toLowerCase();
    if (userName && (docBdmName === userName || docCreatedByName === userName)) return true;
  }

  return false;
}

/**
 * Extracts baseOfferNo and stage from any offer number format
 * e.g. "AE/QTN/AE-261026-131-2" -> base: "AE/QTN/AE-261026-131", stage: 2
 */
export function extractBaseOfferNo(rawOfferNo: string): { baseOfferNo: string; stage: 1 | 2 | 3 | 4 } {
  if (!rawOfferNo) return { baseOfferNo: 'AE/QTN/AE-000000-000', stage: 1 };
  const trimmed = rawOfferNo.trim();
  const match = trimmed.match(/^(.*?)(?:-([1234]))?$/);
  if (match) {
    const base = match[1];
    const s = match[2] ? parseInt(match[2], 10) : 1;
    const stage = (s === 2 ? 2 : s === 3 ? 3 : s === 4 ? 4 : 1) as 1 | 2 | 3 | 4;
    return { baseOfferNo: base, stage };
  }
  return { baseOfferNo: trimmed, stage: 1 };
}

export function formatStageOfferNo(baseOfferNo: string, stage: 1 | 2 | 3 | 4): string {
  const cleanBase = baseOfferNo.replace(/-[1234]$/, '').trim();
  return `${cleanBase}-${stage}`;
}

/**
 * Resolves BDM user details from logged in user or quotation representative fields
 */
async function resolveBdmData(
  req: any,
  bodyData: any,
  inputBdmId?: any,
  inputBdmName?: string,
  inputBdmEmail?: string,
  inputBdmPhone?: string,
  inputRole?: string
) {
  let bdmId: any = inputBdmId;
  let bdmName = inputBdmName;
  let bdmEmail = inputBdmEmail;
  let bdmPhone = inputBdmPhone;
  let createdByRole = inputRole || 'BDM';
  let createdById = req.user?._id;
  let createdByName = req.user?.name;

  if (req.user) {
    if (req.user.role === 'BDM') {
      bdmId = req.user._id;
      bdmName = req.user.name;
      bdmEmail = req.user.email;
      bdmPhone = req.user.phone || bdmPhone;
      createdByRole = 'BDM';
    } else {
      createdByRole = req.user.role;
    }
  }

  if (!bdmName && bodyData?.representativeName) {
    bdmName = bodyData.representativeName;
    if (!bdmPhone && bodyData.representativePhone) bdmPhone = bodyData.representativePhone;
    if (!bdmEmail && bodyData.representativeEmail) bdmEmail = bodyData.representativeEmail;
  }

  if (!bdmId && bdmName) {
    const matchedBdm = await User.findOne({
      $or: [
        { name: new RegExp(`^${bdmName.trim()}$`, 'i'), role: 'BDM' },
        ...(bdmEmail ? [{ email: bdmEmail.toLowerCase() }] : []),
      ],
    });
    if (matchedBdm) {
      bdmId = matchedBdm._id;
      if (!bdmEmail) bdmEmail = matchedBdm.email;
      if (!bdmPhone) bdmPhone = matchedBdm.phone;
    }
  }

  return { bdmId, bdmName, bdmEmail, bdmPhone, createdByRole, createdById, createdByName };
}

/**
 * GET /api/quotations/bdm-stage-wise
 * Returns all customer quotations grouped per customer / baseOfferNo with stage-wise breakdown (Stage 1, 2, 3),
 * KPIs, and filters for BDM view.
 */
/**
 * Effective Elevator Price: Discount applies ONLY to Special Price, never to Base Price.
 */
function resolveEffectiveQuotationElevatorPrice(qData: any, applyDiscount = true): number {
  const base = Math.max(0, Number(qData?.elevatorPrice || 0));
  const special = Math.max(0, Number(qData?.specialElevatorPrice || 0));
  const discount = applyDiscount ? Math.max(0, Number(qData?.elevatorDiscountPrice || 0)) : 0;
  if (special > 0) {
    return Math.max(0, special - discount);
  }
  return base;
}

/**
 * Effective Shaft Price: Discount applies ONLY to Special Shaft Price, never to Base Shaft Price.
 */
function resolveEffectiveQuotationShaftPrice(qData: any, applyDiscount = true): number {
  const scope = String(qData?.shaftScope || '').trim();
  const type = String(qData?.shaftType || '').trim();
  if (/^customer\s*scope/i.test(scope) || /^customer\s*scope/i.test(type)) {
    return 0;
  }
  const base = Math.max(0, Number(qData?.shaftPrice || 0));
  const special = Math.max(0, Number(qData?.specialShaftPrice || 0));
  const discount = applyDiscount ? Math.max(0, Number(qData?.shaftDiscountPrice || 0)) : 0;
  if (special > 0) {
    return Math.max(0, special - discount);
  }
  return base;
}

/**
 * Computes full Special Price / Discount Price / Net Total + GST breakdown for Stage 4 & CRM approvals
 */
function buildQuotationPricingBreakdown(qData: any, applyDiscount = true) {
  const gstRate = qData?.gstRate !== undefined && qData?.gstRate !== null ? Number(qData.gstRate) : 18;
  const gstMult = 1 + gstRate / 100;
  const scope = String(qData?.shaftScope || '').trim();
  const type = String(qData?.shaftType || '').trim();
  const isCustomerScope = /^customer\s*scope/i.test(scope) || /^customer\s*scope/i.test(type);

  const elvBase = Math.max(0, Number(qData?.elevatorPrice || 0));
  const elvSpecial = Math.max(0, Number(qData?.specialElevatorPrice || 0));
  const elvDiscount = applyDiscount && elvSpecial > 0 ? Math.max(0, Number(qData?.elevatorDiscountPrice || 0)) : 0;
  const elvNet = elvSpecial > 0 ? Math.max(0, elvSpecial - elvDiscount) : elvBase;
  const elvTotalWithGst = Math.round(elvNet * gstMult);

  const shaftBase = isCustomerScope ? 0 : Math.max(0, Number(qData?.shaftPrice || 0));
  const shaftSpecial = isCustomerScope ? 0 : Math.max(0, Number(qData?.specialShaftPrice || 0));
  const shaftDiscount = applyDiscount && shaftSpecial > 0 ? Math.max(0, Number(qData?.shaftDiscountPrice || 0)) : 0;
  const shaftNet = shaftSpecial > 0 ? Math.max(0, shaftSpecial - shaftDiscount) : shaftBase;
  const shaftTotalWithGst = Math.round(shaftNet * gstMult);

  const totalSpecial =
    (elvSpecial > 0 ? elvSpecial : elvBase) + (shaftSpecial > 0 ? shaftSpecial : shaftBase);
  const totalDiscount = elvDiscount + shaftDiscount;
  const subtotal = elvNet + shaftNet;
  const gstAmount = Math.round((subtotal * gstRate) / 100);
  const orderValue = subtotal + gstAmount;
  const hasDiscount = totalDiscount > 0;

  const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');
  const breakdownText = hasDiscount
    ? `Special Price: Rs. ${fmt(totalSpecial)}\nDiscount Price: - Rs. ${fmt(totalDiscount)}\nTotal: Rs. ${fmt(subtotal)} + ${gstRate}% GST (Rs. ${fmt(orderValue)})`
    : `Total: Rs. ${fmt(subtotal)} + ${gstRate}% GST (Rs. ${fmt(orderValue)})`;

  return {
    gstRate,
    elvBase,
    elvSpecial,
    elvDiscount,
    elvNet,
    elvTotalWithGst,
    shaftBase,
    shaftSpecial,
    shaftDiscount,
    shaftNet,
    shaftTotalWithGst,
    totalSpecial,
    totalDiscount,
    subtotal,
    gstAmount,
    orderValue,
    hasDiscount,
    breakdownText,
  };
}

quotationRouter.get('/bdm-stage-wise', async (req: any, res: Response) => {
  try {
    const { search, bdmId, bdmName, stage, status, month, year, fromDate, toDate } = req.query;

    const query: any = {};
    const andConditions: any[] = [];
    const isBdmRequester = isBdmRoleUser(req.user);

    // Date / Month range resolution
    let dateRange: { start: Date; end: Date } | null = null;
    const now = new Date();

    const parseYmdBoundary = (raw: string, isEndOfDay: boolean): Date | null => {
      const s = String(raw || '').trim();
      const ymdMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (ymdMatch) {
        const y = parseInt(ymdMatch[1], 10);
        const m = parseInt(ymdMatch[2], 10) - 1;
        const d = parseInt(ymdMatch[3], 10);
        return isEndOfDay
          ? new Date(y, m, d, 23, 59, 59, 999)
          : new Date(y, m, d, 0, 0, 0, 0);
      }
      const parsed = new Date(s);
      if (isNaN(parsed.getTime())) return null;
      if (isEndOfDay) {
        parsed.setHours(23, 59, 59, 999);
      } else {
        parsed.setHours(0, 0, 0, 0);
      }
      return parsed;
    };

    if (fromDate || toDate) {
      const start = (fromDate && parseYmdBoundary(String(fromDate), false)) || new Date(0);
      const end = (toDate && parseYmdBoundary(String(toDate), true)) || new Date(2100, 0, 1, 23, 59, 59, 999);
      dateRange = { start, end };
    } else if (month && month !== 'ALL') {
      const mStr = String(month).trim();
      if (mStr === 'THIS_MONTH' || mStr === 'current') {
        const y = now.getFullYear();
        const m = now.getMonth();
        dateRange = {
          start: new Date(y, m, 1, 0, 0, 0, 0),
          end: new Date(y, m + 1, 0, 23, 59, 59, 999),
        };
      } else if (mStr === 'LAST_MONTH' || mStr === 'previous') {
        const y = now.getFullYear();
        const m = now.getMonth() - 1;
        dateRange = {
          start: new Date(y, m, 1, 0, 0, 0, 0),
          end: new Date(y, m + 1, 0, 23, 59, 59, 999),
        };
      } else if (/^\d{4}-\d{1,2}$/.test(mStr)) {
        const [yStr, monthVal] = mStr.split('-');
        const y = parseInt(yStr, 10);
        const m = parseInt(monthVal, 10) - 1;
        dateRange = {
          start: new Date(y, m, 1, 0, 0, 0, 0),
          end: new Date(y, m + 1, 0, 23, 59, 59, 999),
        };
      } else if (!isNaN(Number(mStr)) && Number(mStr) >= 1 && Number(mStr) <= 12) {
        const m = Number(mStr) - 1;
        const y = year ? Number(year) : now.getFullYear();
        dateRange = {
          start: new Date(y, m, 1, 0, 0, 0, 0),
          end: new Date(y, m + 1, 0, 23, 59, 59, 999),
        };
      }
    } else if (year && year !== 'ALL' && !isNaN(Number(year))) {
      const y = Number(year);
      dateRange = {
        start: new Date(y, 0, 1, 0, 0, 0, 0),
        end: new Date(y, 11, 31, 23, 59, 59, 999),
      };
    }

    if (dateRange) {
      const matchingBases = await Quotation.distinct('baseOfferNo', {
        $or: [
          { createdAt: { $gte: dateRange.start, $lte: dateRange.end } },
          { updatedAt: { $gte: dateRange.start, $lte: dateRange.end } },
        ],
      });
      query.baseOfferNo = { $in: matchingBases };
    }

    // STRICT role-based scoping: a logged-in BDM can ONLY ever see quotations created by their own BDM account.
    // Query overrides (?all=true, ?bdmId=..., ?bdmName=...) are strictly ignored for BDM users.
    if (isBdmRequester) {
      andConditions.push(buildStrictBdmQuotationFilter(req.user));
    } else if (bdmId) {
      query.bdmId = bdmId;
    } else if (bdmName && bdmName !== 'ALL') {
      const escapedBdm = escapeRegex(String(bdmName).trim());
      andConditions.push({
        $or: [
          { bdmName: new RegExp(`^${escapedBdm}$`, 'i') },
          { 'data.representativeName': new RegExp(`^${escapedBdm}$`, 'i') },
        ],
      });
    }

    if (stage) {
      query.stage = Number(stage);
    }

    if (status && status !== 'ALL') {
      query.status = status;
    }

    if (search) {
      const s = escapeRegex(String(search).trim());
      const searchRegex = new RegExp(s, 'i');
      andConditions.push({
        $or: [
          { customerName: searchRegex },
          { customerPhone: searchRegex },
          { customerCity: searchRegex },
          { baseOfferNo: searchRegex },
          { offerNo: searchRegex },
          { bdmName: searchRegex },
          { 'data.model': searchRegex },
        ],
      });
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    const quotations = await Quotation.find(query).sort({ updatedAt: -1 });

    // Group quotations by baseOfferNo
    const groupedMap = new Map<string, any>();

    for (const q of quotations) {
      const base = q.baseOfferNo;
      if (!groupedMap.has(base)) {
        groupedMap.set(base, {
          baseOfferNo: base,
          customerName: q.customerName,
          customerPhone: q.customerPhone,
          customerCity: q.customerCity,
          bdmId: q.bdmId,
          bdmName: q.bdmName || q.data?.representativeName || 'Unassigned BDM',
          bdmEmail: q.bdmEmail || q.data?.representativeEmail || '',
          bdmPhone: q.bdmPhone || q.data?.representativePhone || '',
          createdByRole: q.createdByRole || 'BDM',
          highestStage: q.stage,
          latestStatus: q.status,
          elevatorModel: q.data?.model || 'AE 03 Gearless Belt Home series EV',
          noOfStops: q.data?.noOfStops || 'G+2',
          totalTravelHeight: q.data?.totalTravelHeight || '',
          doorAccess: q.data?.doorOpening || q.data?.doorAccess || 'inline',
          createdAt: q.createdAt,
          updatedAt: q.updatedAt,
          stages: {},
          createdCustomerId: q.createdCustomerId,
          createdCustomerCode: q.createdCustomerCode,
          createdProjectId: q.createdProjectId,
          createdProjectCode: q.createdProjectCode,
        });
      }

      const group = groupedMap.get(base);
      if (q.stage > group.highestStage) {
        group.highestStage = q.stage;
        group.latestStatus = q.status;
      }
      if (new Date(q.updatedAt) > new Date(group.updatedAt)) {
        group.updatedAt = q.updatedAt;
      }
      if (q.createdCustomerCode) group.createdCustomerCode = q.createdCustomerCode;
      if (q.createdProjectCode) group.createdProjectCode = q.createdProjectCode;

      const isDiscountStage = q.stage === 4;
      const pricing = buildQuotationPricingBreakdown(q.data, isDiscountStage);
      const elevatorPrice = pricing.elvBase;
      const specialElevatorPrice = pricing.elvSpecial > 0 ? pricing.elvSpecial : undefined;
      const elevatorDiscountPrice = pricing.elvDiscount > 0 ? pricing.elvDiscount : undefined;

      const shaftPrice = pricing.shaftBase;
      const specialShaftPrice = pricing.shaftSpecial > 0 ? pricing.shaftSpecial : undefined;
      const shaftDiscountPrice = pricing.shaftDiscount > 0 ? pricing.shaftDiscount : undefined;
      const grandTotal = pricing.orderValue;

      group.stages[`stage${q.stage}`] = {
        _id: q._id,
        stage: q.stage,
        offerNo: q.offerNo,
        status: q.status,
        elevatorPrice,
        specialElevatorPrice,
        elevatorDiscountPrice,
        shaftPrice,
        specialShaftPrice,
        shaftDiscountPrice,
        totalSpecial: pricing.totalSpecial,
        totalDiscount: pricing.totalDiscount,
        subtotal: pricing.subtotal,
        gstRate: pricing.gstRate,
        grandTotal,
        updatedAt: q.updatedAt,
        sentToWhatsAppAt: q.sentToWhatsAppAt,
        finalizedAt: q.finalizedAt,
        crmApprovedAt: q.crmApprovedAt,
        data: q.data,
      };
    }

    // Convert map to list and calculate metrics & variances
    const customerQuotations: any[] = [];
    let totalPipelineValue = 0;
    let totalStage1 = 0;
    let totalStage2 = 0;
    let totalStage3 = 0;
    let totalStage4 = 0;
    let totalCrmApproved = 0;

    for (const item of groupedMap.values()) {
      const s1 = item.stages.stage1;
      const s2 = item.stages.stage2;
      const s3 = item.stages.stage3;
      const s4 = item.stages.stage4;

      if (s1) totalStage1++;
      if (s2) totalStage2++;
      if (s3) totalStage3++;
      if (s4) totalStage4++;
      if (item.latestStatus === 'CRM_APPROVED' || s4?.status === 'CRM_APPROVED' || s3?.status === 'CRM_APPROVED') totalCrmApproved++;

      const currentAmount = s4?.grandTotal || s3?.grandTotal || s2?.grandTotal || s1?.grandTotal || 0;
      totalPipelineValue += currentAmount;

      const priceDiff = s4 && s1 ? s4.grandTotal - s1.grandTotal : s3 && s1 ? s3.grandTotal - s1.grandTotal : s2 && s1 ? s2.grandTotal - s1.grandTotal : 0;
      item.priceVariance = priceDiff;
      item.currentAmount = currentAmount;

      customerQuotations.push(item);
    }

    // Fetch active BDM users (for BDM role, strictly return only the logged-in BDM)
    const bdmUsers = isBdmRequester
      ? [
          {
            _id: req.user._id,
            name: req.user.name,
            email: req.user.email,
            phone: req.user.phone || '',
          },
        ]
      : await User.find({ role: 'BDM', isActive: true }).select('_id name email phone');

    // Extract available year-months and per-date counts for calendar filter (scoped to active non-date filters)
    const calendarCountQuery: any = { ...query };
    delete calendarCountQuery.baseOfferNo;
    const recentDateQuotes = await Quotation.find(calendarCountQuery)
      .select('baseOfferNo createdAt updatedAt')
      .sort({ createdAt: -1 })
      .limit(2000)
      .lean();
    const monthsSet = new Set<string>();
    const dateBaseOfferMap = new Map<string, Set<string>>();
    const registerDateKey = (dt: any, baseNo: string) => {
      if (!dt) return;
      const d = new Date(dt);
      if (isNaN(d.getTime())) return;
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      monthsSet.add(`${y}-${m}`);
      const ymd = `${y}-${m}-${day}`;
      if (!dateBaseOfferMap.has(ymd)) {
        dateBaseOfferMap.set(ymd, new Set());
      }
      dateBaseOfferMap.get(ymd)!.add(baseNo || ymd);
    };
    recentDateQuotes.forEach((q) => {
      registerDateKey(q.createdAt, q.baseOfferNo);
      registerDateKey(q.updatedAt, q.baseOfferNo);
    });
    const quotationDateCounts: Record<string, number> = {};
    for (const [ymd, set] of dateBaseOfferMap.entries()) {
      quotationDateCounts[ymd] = set.size;
    }
    const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    monthsSet.add(currentYm);
    const availableMonths = Array.from(monthsSet).sort().reverse();

    return res.json({
      success: true,
      count: customerQuotations.length,
      metrics: {
        totalBaseQuotations: customerQuotations.length,
        totalStage1,
        totalStage2,
        totalStage3,
        totalStage4,
        totalCrmApproved,
        totalPipelineValue,
      },
      availableBdms: bdmUsers,
      availableMonths,
      quotationDateCounts,
      activeDateRange: dateRange ? { start: dateRange.start, end: dateRange.end } : null,
      data: customerQuotations,
    });
  } catch (err: any) {
    console.error('[BdmStageWiseQuotations] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

function hasNonEmptyManualPdfEdits(manualPdfEdits: any): boolean {
  if (!manualPdfEdits || typeof manualPdfEdits !== 'object') return false;
  const checkTemplate = (pages: any) =>
    Boolean(
      pages &&
      typeof pages === 'object' &&
      Object.values(pages).some((list: any) => Array.isArray(list) && list.length > 0)
    );
  return checkTemplate(manualPdfEdits.standard) || checkTemplate(manualPdfEdits.circle);
}

/**
 * Syncs customer-scoped manual "Edit on PDF" patches across ALL stages (1-4) of a single baseOfferNo.
 * Never affects any other customer's quotation.
 */
async function syncManualPdfEditsAcrossStages(baseOfferNo: string, manualPdfEdits: any) {
  if (!baseOfferNo) return { matchedCount: 0, modifiedCount: 0 };
  if (hasNonEmptyManualPdfEdits(manualPdfEdits)) {
    return Quotation.updateMany(
      { baseOfferNo },
      { $set: { 'data.manualPdfEdits': manualPdfEdits } }
    );
  }
  if (manualPdfEdits === null) {
    return Quotation.updateMany(
      { baseOfferNo },
      { $unset: { 'data.manualPdfEdits': '' } }
    );
  }
  return { matchedCount: 0, modifiedCount: 0 };
}

/**
 * Resolves shared manualPdfEdits for a quotation from sibling stages of the same baseOfferNo
 * if the requested stage document does not already contain them.
 */
async function getSharedManualPdfEditsForBaseOffer(baseOfferNo: string): Promise<any | undefined> {
  if (!baseOfferNo) return undefined;
  const sibling = await Quotation.findOne({
    baseOfferNo,
    'data.manualPdfEdits': { $exists: true, $ne: null },
  })
    .sort({ updatedAt: -1 })
    .select('data.manualPdfEdits')
    .lean();
  const edits = (sibling as any)?.data?.manualPdfEdits;
  return hasNonEmptyManualPdfEdits(edits) ? edits : undefined;
}

/**
 * PATCH /api/quotations/manual-edits
 * Persists manual "Edit on PDF" patches for a specific customer (baseOfferNo) across all its stages (1-4).
 */
quotationRouter.patch('/manual-edits', async (req: any, res: Response) => {
  try {
    const { baseOfferNo: inputBase, offerNo: inputOffer, manualPdfEdits } = req.body || {};
    const rawOffer = inputBase || inputOffer || '';
    if (!rawOffer) {
      return res.status(400).json({ success: false, message: 'baseOfferNo or offerNo is required' });
    }
    const { baseOfferNo } = extractBaseOfferNo(rawOffer);
    if (isBdmRoleUser(req.user)) {
      const existingAny = await Quotation.findOne({ baseOfferNo }).lean();
      if (existingAny && !isQuotationOwnedByBdm(existingAny, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: you can only modify quotations created by your own BDM account.',
        });
      }
    }
    const normalizedPayload = hasNonEmptyManualPdfEdits(manualPdfEdits) ? manualPdfEdits : null;
    const result: any = await syncManualPdfEditsAcrossStages(baseOfferNo, normalizedPayload);

    return res.json({
      success: true,
      baseOfferNo,
      matchedCount: result?.matchedCount ?? 0,
      modifiedCount: result?.modifiedCount ?? 0,
    });
  } catch (err: any) {
    console.error('[QuotationManualEdits] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/quotations/save-stage
 * Saves or updates quotation data for a specific stage (1, 2, 3, or 4)
 */
quotationRouter.post('/save-stage', async (req: any, res: Response) => {
  try {
    const {
      stage = 1,
      baseOfferNo: inputBase,
      offerNo: inputOffer,
      data,
      customerPhone,
      customerName,
      customerCity,
      customerGoogleMapsLink,
      status,
      bdmId: inputBdmId,
      bdmName: inputBdmName,
      bdmEmail: inputBdmEmail,
      bdmPhone: inputBdmPhone,
      createdByRole: inputRole,
    } = req.body;

    if (!data) {
      return res.status(400).json({ success: false, message: 'Quotation data snapshot is required' });
    }

    const stageNum = (Number(stage) === 2 ? 2 : Number(stage) === 3 ? 3 : Number(stage) === 4 ? 4 : 1) as 1 | 2 | 3 | 4;
    const rawOffer = inputOffer || data.offerNo || '';
    const { baseOfferNo } = extractBaseOfferNo(inputBase || rawOffer);
    const finalOfferNo = formatStageOfferNo(baseOfferNo, stageNum);

    if (isBdmRoleUser(req.user)) {
      const existingForBase = await Quotation.findOne({ baseOfferNo }).lean();
      if (existingForBase && !isQuotationOwnedByBdm(existingForBase, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: this offer number belongs to another BDM.',
        });
      }
    }

    const bdmData = await resolveBdmData(
      req,
      data,
      inputBdmId,
      inputBdmName,
      inputBdmEmail,
      inputBdmPhone,
      inputRole
    );

    // Sync offerNo and representative inside data snapshot
    const updatedData: Record<string, any> = {
      ...data,
      offerNo: finalOfferNo,
      representativeName: bdmData.bdmName || data.representativeName || 'Alpha Elevators BDM',
      representativePhone: bdmData.bdmPhone || data.representativePhone || '',
      representativeEmail: bdmData.bdmEmail || data.representativeEmail || '',
    };

    const incomingHasManualEdits = hasNonEmptyManualPdfEdits(updatedData.manualPdfEdits);
    if (!incomingHasManualEdits && updatedData.manualPdfEdits === undefined) {
      const siblingManualEdits = await getSharedManualPdfEditsForBaseOffer(baseOfferNo);
      if (siblingManualEdits) {
        updatedData.manualPdfEdits = siblingManualEdits;
      }
    }

    const clientName = customerName || data.clientName || 'Valued Customer';
    const clientCity = customerCity || data.projectCity || '';
    const phone = customerPhone || data.customerPhone || data.representativePhone || '';
    const googleMapsLinkVal = String(customerGoogleMapsLink || data.googleMapsLink || '').trim();

    if (googleMapsLinkVal && !updatedData.googleMapsLink) {
      updatedData.googleMapsLink = googleMapsLinkVal;
    }

    const updateDoc: any = {
      baseOfferNo,
      stage: stageNum,
      offerNo: finalOfferNo,
      customerName: clientName,
      customerPhone: phone,
      customerCity: clientCity,
      customerGoogleMapsLink: googleMapsLinkVal || undefined,
      data: updatedData,
      status: status || 'DRAFT',
    };

    if (bdmData.bdmId) updateDoc.bdmId = bdmData.bdmId;
    if (bdmData.bdmName) updateDoc.bdmName = bdmData.bdmName;
    if (bdmData.bdmEmail) updateDoc.bdmEmail = bdmData.bdmEmail;
    if (bdmData.bdmPhone) updateDoc.bdmPhone = bdmData.bdmPhone;
    if (bdmData.createdByRole) updateDoc.createdByRole = bdmData.createdByRole;
    if (bdmData.createdById) updateDoc.createdById = bdmData.createdById;
    if (bdmData.createdByName) updateDoc.createdByName = bdmData.createdByName;

    const quotation = await Quotation.findOneAndUpdate(
      { baseOfferNo, stage: stageNum },
      { $set: updateDoc },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    if (incomingHasManualEdits) {
      await syncManualPdfEditsAcrossStages(baseOfferNo, updatedData.manualPdfEdits);
    }

    return res.json({
      success: true,
      message: `Stage ${stageNum} saved successfully with Offer No: ${finalOfferNo}`,
      data: quotation,
    });
  } catch (err: any) {
    console.error('[QuotationSaveStage] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/quotations/by-offer/:offerNo
 * Find quotation by full offerNo (with suffix) or baseOfferNo and optional ?stage=1|2|3
 */
quotationRouter.get('/by-offer/:offerNo', async (req: any, res: Response) => {
  try {
    const rawOffer = decodeURIComponent(req.params.offerNo);
    const stageQuery = req.query.stage ? Number(req.query.stage) : undefined;

    const { baseOfferNo, stage: extractedStage } = extractBaseOfferNo(rawOffer);
    const targetStage = stageQuery || extractedStage || 1;

    // 1. Try finding exact offerNo
    let quotation = await Quotation.findOne({
      $or: [{ offerNo: rawOffer }, { offerNo: `${baseOfferNo}-${targetStage}` }],
    });

    // 2. Fallback: match baseOfferNo and highest stage or targetStage
    if (!quotation) {
      quotation = await Quotation.findOne({ baseOfferNo, stage: targetStage });
    }

    if (!quotation) {
      // Return highest existing stage for this baseOfferNo
      quotation = await Quotation.findOne({ baseOfferNo }).sort({ stage: -1 });
    }

    if (!quotation) {
      return res.status(404).json({
        success: false,
        message: `No quotation found matching "${rawOffer}"`,
      });
    }

    if (isBdmRoleUser(req.user) && !isQuotationOwnedByBdm(quotation, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: you can only view quotations created by your own BDM account.',
      });
    }

    const quotationObj = quotation.toObject ? quotation.toObject() : { ...quotation };
    if (!hasNonEmptyManualPdfEdits(quotationObj?.data?.manualPdfEdits)) {
      const sharedEdits = await getSharedManualPdfEditsForBaseOffer(quotationObj.baseOfferNo || baseOfferNo);
      if (sharedEdits) {
        quotationObj.data = {
          ...(quotationObj.data || {}),
          manualPdfEdits: sharedEdits,
        };
      }
    }

    return res.json({
      success: true,
      data: quotationObj,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/quotations/stage-history/:offerNo
 * Returns all stages (1, 2, 3, 4) available for this quotation
 */
quotationRouter.get('/stage-history/:offerNo', async (req: any, res: Response) => {
  try {
    const rawOffer = decodeURIComponent(req.params.offerNo);
    const { baseOfferNo } = extractBaseOfferNo(rawOffer);

    const historyQuery: any = isBdmRoleUser(req.user)
      ? { $and: [{ baseOfferNo }, buildStrictBdmQuotationFilter(req.user)] }
      : { baseOfferNo };

    const stages = await Quotation.find(historyQuery).sort({ stage: 1 });
    if (isBdmRoleUser(req.user) && stages.length === 0) {
      const existsForOther = await Quotation.exists({ baseOfferNo });
      if (existsForOther) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: you can only view quotations created by your own BDM account.',
        });
      }
    }

    const sharedEdits = stages.length > 0 ? await getSharedManualPdfEditsForBaseOffer(baseOfferNo) : undefined;
    const enrichedStages = stages.map((doc) => {
      const obj = doc.toObject ? doc.toObject() : { ...(doc as any) };
      if (sharedEdits && !hasNonEmptyManualPdfEdits(obj?.data?.manualPdfEdits)) {
        obj.data = {
          ...(obj.data || {}),
          manualPdfEdits: sharedEdits,
        };
      }
      return obj;
    });

    return res.json({
      success: true,
      baseOfferNo,
      count: enrichedStages.length,
      data: enrichedStages,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/quotations/finalize
 * Finalizes current stage, adds suffix (-1, -2, -3, -4) and marks status = FINALIZED
 */
quotationRouter.post('/finalize', async (req: any, res: Response) => {
  try {
    const { offerNo: inputOffer, stage = 1, data, customerPhone } = req.body;

    const stageNum = (Number(stage) === 2 ? 2 : Number(stage) === 3 ? 3 : Number(stage) === 4 ? 4 : 1) as 1 | 2 | 3 | 4;
    const rawOffer = inputOffer || data?.offerNo || '';
    const { baseOfferNo } = extractBaseOfferNo(rawOffer);
    const finalOfferNo = formatStageOfferNo(baseOfferNo, stageNum);

    if (isBdmRoleUser(req.user)) {
      const existingForBase = await Quotation.findOne({ baseOfferNo }).lean();
      if (existingForBase && !isQuotationOwnedByBdm(existingForBase, req.user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: this offer number belongs to another BDM.',
        });
      }
    }

    const updatedData: Record<string, any> = {
      ...(data || {}),
      offerNo: finalOfferNo,
    };

    const incomingHasManualEdits = hasNonEmptyManualPdfEdits(updatedData.manualPdfEdits);
    if (!incomingHasManualEdits && updatedData.manualPdfEdits === undefined) {
      const siblingManualEdits = await getSharedManualPdfEditsForBaseOffer(baseOfferNo);
      if (siblingManualEdits) {
        updatedData.manualPdfEdits = siblingManualEdits;
      }
    }

    const clientName = updatedData.clientName || 'Valued Customer';
    const phone = customerPhone || updatedData.customerPhone || '';

    const bdmData = await resolveBdmData(req, updatedData);

    const updateDoc: any = {
      baseOfferNo,
      stage: stageNum,
      offerNo: finalOfferNo,
      customerName: clientName,
      customerPhone: phone,
      data: updatedData,
      status: 'FINALIZED',
      finalizedAt: new Date(),
    };

    if (bdmData.bdmId) updateDoc.bdmId = bdmData.bdmId;
    if (bdmData.bdmName) updateDoc.bdmName = bdmData.bdmName;
    if (bdmData.bdmEmail) updateDoc.bdmEmail = bdmData.bdmEmail;
    if (bdmData.bdmPhone) updateDoc.bdmPhone = bdmData.bdmPhone;
    if (bdmData.createdByRole) updateDoc.createdByRole = bdmData.createdByRole;
    if (bdmData.createdById) updateDoc.createdById = bdmData.createdById;
    if (bdmData.createdByName) updateDoc.createdByName = bdmData.createdByName;

    const quotation = await Quotation.findOneAndUpdate(
      { baseOfferNo, stage: stageNum },
      { $set: updateDoc },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    if (incomingHasManualEdits) {
      await syncManualPdfEditsAcrossStages(baseOfferNo, updatedData.manualPdfEdits);
    }

    return res.json({
      success: true,
      message: `Quotation Stage ${stageNum} finalized successfully! Offer No: ${finalOfferNo}`,
      data: quotation,
    });
  } catch (err: any) {
    console.error('[QuotationFinalize] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/quotations/whatsapp-send
 * Dispatches or prepares WhatsApp message with Quotation PDF attached directly
 */
quotationRouter.post('/whatsapp-send', async (req: Request, res: Response) => {
  try {
    const { offerNo, stage = 1, customerPhone, messageText, customerName, pdfBase64, data } = req.body;

    if (!customerPhone) {
      return res.status(400).json({ success: false, message: 'Customer WhatsApp phone number is required' });
    }

    const { baseOfferNo } = extractBaseOfferNo(offerNo);
    const stageNum = (Number(stage) === 2 ? 2 : Number(stage) === 3 ? 3 : Number(stage) === 4 ? 4 : 1) as 1 | 2 | 3 | 4;
    const finalOfferNo = formatStageOfferNo(baseOfferNo, stageNum);

    if (isBdmRoleUser((req as any).user)) {
      const existingForBase = await Quotation.findOne({ baseOfferNo }).lean();
      if (existingForBase && !isQuotationOwnedByBdm(existingForBase, (req as any).user)) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: you can only send quotations created by your own BDM account.',
        });
      }
    }

    // Format phone to clean international digits
    const cleanedDigits = customerPhone.replace(/\D/g, '');
    const intlPhone =
      cleanedDigits.startsWith('91') && cleanedDigits.length === 12
        ? cleanedDigits
        : cleanedDigits.length === 10
        ? `91${cleanedDigits}`
        : cleanedDigits;

    // Retrieve active quote data if not passed in request body
    let activeData = data;
    if (!activeData) {
      const existingQuote = await Quotation.findOne({ baseOfferNo, stage: stageNum });
      if (existingQuote && existingQuote.data) {
        activeData = existingQuote.data;
      }
    }

    // 1. Generate or Save the Quotation PDF Attachment!
    const { filePath, relativeUrl, fileName } = await generateOrSaveQuotationPdf({
      data: {
        ...(activeData || {}),
        offerNo: finalOfferNo,
        clientName: customerName || activeData?.clientName || 'Customer',
      },
      stage: stageNum,
      pdfBase64,
    });

    const backendUrl =
      process.env.APP_URL ||
      (config.nodeEnv === 'production' ? 'https://crmapi.alphaelevators.io' : `http://localhost:${config.port || 5000}`);
    const fullPdfUrl = `${backendUrl}${relativeUrl}`;

    const stageLabel = stageNum === 1 ? 'Initial Proposal' : stageNum === 2 ? 'Negotiation Revision' : 'Final Commercial Proposal';
    const clientName = customerName || activeData?.clientName || 'Valued Customer';
    const effectiveElevator = resolveEffectiveQuotationElevatorPrice(activeData);
    const effectiveShaft = resolveEffectiveQuotationShaftPrice(activeData);
    const totalContractVal = Math.round((effectiveElevator + effectiveShaft) * 1.18);

    const caption = `📄 *Alpha Elevators - Official Quotation Proposal (${stageLabel})*

Dear ${clientName},

Please find attached your official quotation proposal document.

• *Offer Number:* ${finalOfferNo}
• *Lifecycle Stage:* Stage ${stageNum} (${stageLabel})
• *Model Selected:* ${activeData?.model || 'Alpha Home Elevator'}
• *Stops & Height:* ${activeData?.noOfStops || 'G+2'} (${activeData?.totalTravelHeight || '7000mm'})
• *Total Contract Value:* INR ${totalContractVal.toLocaleString('en-IN')} (Incl. 18% GST)

Kindly review the attached official PDF. Our technical team is available to assist with civil dimensions and site measurements.

Warm regards,  
*Alpha Elevators Technical Sales Team*`;

    const textToSend = messageText || caption;

    // Update Quotation record in DB with pdfUrl and BDM details
    const bdmData = await resolveBdmData(req, activeData);
    const waUpdateDoc: any = {
      customerPhone: intlPhone,
      status: 'SENT_TO_CUSTOMER',
      sentToWhatsAppAt: new Date(),
      'data.pdfUrl': relativeUrl,
    };
    if (bdmData.bdmId) waUpdateDoc.bdmId = bdmData.bdmId;
    if (bdmData.bdmName) waUpdateDoc.bdmName = bdmData.bdmName;
    if (bdmData.bdmEmail) waUpdateDoc.bdmEmail = bdmData.bdmEmail;
    if (bdmData.bdmPhone) waUpdateDoc.bdmPhone = bdmData.bdmPhone;
    if (bdmData.createdByRole) waUpdateDoc.createdByRole = bdmData.createdByRole;

    await Quotation.findOneAndUpdate(
      { baseOfferNo, stage: stageNum },
      { $set: waUpdateDoc },
      { upsert: false }
    );

    // 2. Dispatch the actual PDF document attachment via WhatsApp Web Bot
    let botSent = false;
    let botMsgId = '';
    const botStatus = whatsAppWebBot.getStatus();

    if (botStatus.isConnected) {
      try {
        console.log(`[QuotationWhatsApp] Attaching and sending PDF document "${fileName}" directly to +${intlPhone}`);
        const docRes = await whatsAppWebBot.sendDirectDocument(
          `+${intlPhone}`,
          filePath,
          fileName,
          caption
        );

        if (docRes.success) {
          botSent = true;
          botMsgId = docRes.messageId || '';
          console.log(`[QuotationWhatsApp] PDF attached & sent successfully to +${intlPhone}! ID: ${botMsgId}`);
        } else {
          console.warn('[QuotationWhatsApp] sendDirectDocument error:', docRes.error);
          // Fallback to text message
          const msgRes = await whatsAppWebBot.sendDirectMessage(`+${intlPhone}`, textToSend);
          if (msgRes.success) {
            botSent = true;
            botMsgId = msgRes.messageId || '';
          }
        }
      } catch (botErr: any) {
        console.warn('[QuotationWhatsApp] Web Bot dispatch error:', botErr.message);
      }
    } else if (config.wati.token) {
      // 3. Dispatch via WATI file session
      try {
        const watiRes = await watiService.sendGroupMedia({
          groupId: `QTN_${finalOfferNo.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
          customerPhone: intlPhone,
          mediaType: 'document',
          mediaUrl: fullPdfUrl,
          filename: fileName,
          caption,
        });
        if (watiRes.success) {
          botSent = true;
          botMsgId = watiRes.messageId || '';
        }
      } catch (watiErr: any) {
        console.warn('[QuotationWhatsApp] WATI dispatch error:', watiErr.message);
      }
    }

    // 4. WhatsApp Direct Click-to-Chat URL (includes direct PDF download link)
    const directWaText = `${caption}\n\n📥 *Download PDF Proposal Document:*\n${fullPdfUrl}`;
    const directWaUrl = `https://api.whatsapp.com/send?phone=${intlPhone}&text=${encodeURIComponent(directWaText)}`;

    return res.json({
      success: true,
      message: botSent
        ? `Quotation PDF document attached and sent directly to +${intlPhone} via WhatsApp!`
        : `Quotation PDF generated and WhatsApp link ready with attached document link for +${intlPhone}`,
      botSent,
      botMsgId,
      phone: intlPhone,
      pdfUrl: relativeUrl,
      fullPdfUrl,
      directWaUrl,
    });
  } catch (err: any) {
    console.error('[QuotationWhatsAppSend] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/quotations/request-approval
 * Submits a Stage 3 quotation for CRM Approval (used by BDM role).
 * Does NOT create Customer or Project yet. Sends reminder to CRM and Admin.
 */
quotationRouter.post('/request-approval', async (req: any, res: Response) => {
  try {
    const {
      offerNo: inputOffer,
      quotationId,
      notes,
      bdmId: inputBdmId,
      bdmName: inputBdmName,
      bdmPhone: inputBdmPhone,
    } = req.body;

    let quotation: any = null;
    if (quotationId) {
      quotation = await Quotation.findById(quotationId);
    } else if (inputOffer) {
      const { baseOfferNo } = extractBaseOfferNo(inputOffer);
      quotation = await Quotation.findOne({ baseOfferNo, stage: 4 });
      if (!quotation) {
        quotation = await Quotation.findOne({ baseOfferNo, stage: 3 });
      }
      if (!quotation) {
        quotation = await Quotation.findOne({ baseOfferNo }).sort({ stage: -1 });
      }
    }

    if (!quotation) {
      return res.status(404).json({ success: false, message: 'Quotation not found for approval request' });
    }

    if (isBdmRoleUser(req.user) && !isQuotationOwnedByBdm(quotation, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: you can only request approval for quotations created by your own BDM account.',
      });
    }

    if (quotation.status === 'CRM_APPROVED') {
      return res.json({
        success: true,
        alreadyApproved: true,
        message: `Quotation is already approved by CRM (Project: ${quotation.createdProjectCode || 'Created'})`,
        quotation,
      });
    }

    const qData = quotation.data || {};
    const pricing = buildQuotationPricingBreakdown(qData, true);
    const stageLabel = `Stage ${quotation.stage || 4}`;

    const bdmName = req.user?.name || inputBdmName || quotation.bdmName || quotation.data?.representativeName || 'BDM';
    const bdmRole = req.user?.role || 'BDM';
    const bdmId = req.user ? req.user._id : inputBdmId || quotation.bdmId;
    const bdmPhone = req.user?.phone || inputBdmPhone || quotation.bdmPhone || quotation.data?.representativePhone;
    const bdmEmail = req.user?.email || quotation.bdmEmail;
    const customerName = qData.clientName || quotation.customerName || 'Customer';

    quotation.status = 'APPROVAL_REQUESTED';
    quotation.approvalRequestedAt = new Date();
    quotation.approvalRequestedBy = bdmId;
    quotation.approvalRequestedByName = bdmName;
    quotation.approvalRequestedByRole = bdmRole;
    if (bdmId) quotation.bdmId = bdmId;
    if (bdmName) quotation.bdmName = bdmName;
    if (bdmPhone) quotation.bdmPhone = bdmPhone;
    if (bdmEmail) quotation.bdmEmail = bdmEmail;
    if (notes) quotation.stageNotes = notes;
    await quotation.save();

    // Create Reminder for all active CRM, Admin, and Technical Manager (Kishore) users
    const notifyUsers = await User.find({ role: { $in: ['CRM', 'ADMIN', 'TECHNICAL_MANAGER'] }, isActive: true });
    for (const u of notifyUsers) {
      const existing = await Reminder.findOne({
        userId: u._id,
        $or: [
          { relatedQuotationId: quotation._id },
          { relatedQuotationOfferNo: quotation.offerNo },
        ],
        status: 'PENDING',
      });

      if (!existing) {
        await Reminder.create({
          userId: u._id,
          title: `Quotation Approval Request: ${quotation.offerNo} (${customerName})`,
          notes: `BDM ${bdmName} submitted ${stageLabel} Quotation for ${customerName}.\n${pricing.breakdownText}\nPlease review and approve to auto-create Customer & Project on CRM.`,
          dueAt: new Date(),
          status: 'PENDING',
          type: 'QUOTATION_APPROVAL',
          relatedQuotationId: quotation._id,
          relatedQuotationOfferNo: quotation.offerNo,
          customerName,
          actionRequired: true,
        });
      }
    }

    return res.json({
      success: true,
      requestSent: true,
      message: `Approval request submitted for Quotation ${quotation.offerNo}! Notifications sent to CRM and Admin on reminders.`,
      quotation,
    });
  } catch (err: any) {
    console.error('[QuotationRequestApproval] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/quotations/crm-approve
 * Approves a Stage 3 quotation and automatically creates Customer and Project on CRM!
 * If requested by BDM role, does NOT create immediately; routes to request-approval instead.
 */
quotationRouter.post('/crm-approve', async (req: any, res: Response) => {
  try {
    const { offerNo: inputOffer, quotationId } = req.body;

    let quotation: any = null;
    if (quotationId) {
      quotation = await Quotation.findById(quotationId);
    } else if (inputOffer) {
      const { baseOfferNo } = extractBaseOfferNo(inputOffer);
      quotation = await Quotation.findOne({ baseOfferNo, stage: 4 });
      if (!quotation) {
        quotation = await Quotation.findOne({ baseOfferNo, stage: 3 });
      }
      if (!quotation) {
        // Fallback to highest existing stage
        quotation = await Quotation.findOne({ baseOfferNo }).sort({ stage: -1 });
      }
    }

    if (!quotation) {
      return res.status(404).json({ success: false, message: 'Quotation not found for CRM approval' });
    }

    // If quotation was already CRM approved, return existing customer & project idempotently
    if (quotation.status === 'CRM_APPROVED' && quotation.createdProjectId) {
      const existingProject = await Project.findById(quotation.createdProjectId);
      const existingCustomer = quotation.createdCustomerId
        ? await Customer.findById(quotation.createdCustomerId)
        : null;

      // Ensure any lingering approval reminders are dismissed
      await Reminder.updateMany(
        {
          $or: [
            { relatedQuotationId: quotation._id },
            { relatedQuotationOfferNo: quotation.offerNo },
          ],
          status: 'PENDING',
        },
        { status: 'DISMISSED' }
      );

      if (existingProject) {
        return res.json({
          success: true,
          alreadyApproved: true,
          message: `Quotation ${quotation.offerNo} is already approved! Project ${existingProject.projectId} and Customer ${existingCustomer?.customerId || quotation.createdCustomerCode} are active.`,
          customer: existingCustomer,
          project: existingProject,
          quotation,
        });
      }
    }

    const qData = quotation.data || {};
    const pricing = buildQuotationPricingBreakdown(qData, true);
    const orderValue = pricing.orderValue;
    const stageLabel = `Stage ${quotation.stage || 4}`;

    const fullName = qData.clientName || quotation.customerName || 'New Client';
    const phone = quotation.customerPhone || qData.customerPhone || qData.representativePhone || '9800000000';
    const city = qData.projectCity || quotation.customerCity || 'Mumbai';

    // Resolve Billing Address, Shipping Address, and Google Maps link from current quotation or sibling stages
    let billingAddr = String(qData.billingAddress || '').trim();
    let shippingAddr =
      qData.sameAsBilling !== false && billingAddr
        ? billingAddr
        : String(qData.shippingAddress || '').trim();
    let googleMapsLink = String(qData.googleMapsLink || quotation.customerGoogleMapsLink || '').trim();

    if ((!billingAddr || !shippingAddr || !googleMapsLink) && quotation.baseOfferNo) {
      const siblingQuotes = await Quotation.find({ baseOfferNo: quotation.baseOfferNo })
        .select('customerGoogleMapsLink data.googleMapsLink data.billingAddress data.shippingAddress data.sameAsBilling stage')
        .sort({ stage: -1 })
        .lean();
      for (const sq of siblingQuotes) {
        const sqData = (sq as any).data || {};
        if (!billingAddr && sqData.billingAddress && String(sqData.billingAddress).trim()) {
          billingAddr = String(sqData.billingAddress).trim();
        }
        if (!shippingAddr) {
          const candidateShip =
            sqData.sameAsBilling !== false && sqData.billingAddress
              ? String(sqData.billingAddress).trim()
              : String(sqData.shippingAddress || '').trim();
          if (candidateShip) {
            shippingAddr = candidateShip;
          }
        }
        if (!googleMapsLink) {
          const candidateMap = String(sqData.googleMapsLink || (sq as any).customerGoogleMapsLink || '').trim();
          if (candidateMap) {
            googleMapsLink = candidateMap;
          }
        }
      }
    }

    if (!shippingAddr && billingAddr) shippingAddr = billingAddr;
    if (!billingAddr && shippingAddr) billingAddr = shippingAddr;

    const rawSiteAddress = String(qData.siteAddress || '').trim();
    const isDefaultDummySiteAddr = rawSiteAddress === '124 Anna Nagar Main Rd, Chennai';

    let siteAddress = '';
    if (billingAddr && shippingAddr) {
      siteAddress =
        billingAddr.toLowerCase() === shippingAddr.toLowerCase()
          ? billingAddr
          : `Billing: ${billingAddr} | Shipping: ${shippingAddr}`;
    } else if (billingAddr || shippingAddr) {
      siteAddress = billingAddr || shippingAddr;
    } else if (rawSiteAddress && !isDefaultDummySiteAddr) {
      siteAddress = rawSiteAddress;
    } else {
      siteAddress = googleMapsLink || `${city}, Site Location`;
    }

    // If requester is BDM: Do NOT create Customer + Project immediately. Send request to CRM & Admin reminders!
    if (req.user?.role === 'BDM') {
      const bdmName = req.user?.name || quotation.bdmName || 'BDM';

      quotation.status = 'APPROVAL_REQUESTED';
      quotation.approvalRequestedAt = new Date();
      quotation.approvalRequestedBy = req.user._id;
      quotation.approvalRequestedByName = bdmName;
      quotation.approvalRequestedByRole = 'BDM';
      quotation.bdmId = req.user._id;
      quotation.bdmName = bdmName;
      if (req.user.phone) quotation.bdmPhone = req.user.phone;
      if (req.user.email) quotation.bdmEmail = req.user.email;
      await quotation.save();

      const notifyUsers = await User.find({ role: { $in: ['CRM', 'ADMIN', 'TECHNICAL_MANAGER'] }, isActive: true });
      for (const u of notifyUsers) {
        const existing = await Reminder.findOne({
          userId: u._id,
          $or: [
            { relatedQuotationId: quotation._id },
            { relatedQuotationOfferNo: quotation.offerNo },
          ],
          status: 'PENDING',
        });

        if (!existing) {
          await Reminder.create({
            userId: u._id,
            title: `Quotation Approval Request: ${quotation.offerNo} (${fullName})`,
            notes: `BDM ${bdmName} submitted ${stageLabel} Quotation for ${fullName}.\n${pricing.breakdownText}\nPlease review and approve to auto-create Customer & Project on CRM.`,
            dueAt: new Date(),
            status: 'PENDING',
            type: 'QUOTATION_APPROVAL',
            relatedQuotationId: quotation._id,
            relatedQuotationOfferNo: quotation.offerNo,
            customerName: fullName,
            actionRequired: true,
          });
        }
      }

      return res.json({
        success: true,
        requestSent: true,
        message: `Approval request sent to CRM & Admin! The Customer and Project will be created once CRM or Admin reviews and approves on their Reminders.`,
        quotation,
      });
    }

    // Resolve target BDM for this quotation so Customer & Project are assigned to this particular BDM
    let targetBdmId = quotation.bdmId;
    let targetBdmName = quotation.bdmName;
    let targetBdmPhone = quotation.bdmPhone;
    let targetBdmEmail = quotation.bdmEmail;

    if (!targetBdmId && quotation.approvalRequestedBy && quotation.approvalRequestedByRole === 'BDM') {
      targetBdmId = quotation.approvalRequestedBy;
      if (quotation.approvalRequestedByName) targetBdmName = quotation.approvalRequestedByName;
    }

    if (!targetBdmId && quotation.createdById && quotation.createdByRole === 'BDM') {
      targetBdmId = quotation.createdById;
      if (quotation.createdByName) targetBdmName = quotation.createdByName;
    }

    let bdmUser: any = null;
    if (targetBdmId) {
      try {
        bdmUser = await User.findById(targetBdmId);
      } catch (e) {}
    }

    if (!bdmUser) {
      const candidateNames = [
        targetBdmName,
        quotation.approvalRequestedByName,
        quotation.data?.representativeName,
        quotation.createdByName,
      ].filter((n) => typeof n === 'string' && n.trim());

      for (const name of candidateNames) {
        bdmUser = await User.findOne({
          role: 'BDM',
          name: new RegExp(`^${name.trim()}$`, 'i'),
        });
        if (bdmUser) break;
      }
    }

    if (!bdmUser) {
      const candidatePhones = [
        targetBdmPhone,
        quotation.data?.representativePhone,
      ].filter(Boolean);

      for (const phoneStr of candidatePhones) {
        const cleaned = String(phoneStr).replace(/\D/g, '').slice(-10);
        if (cleaned) {
          bdmUser = await User.findOne({
            role: 'BDM',
            phone: new RegExp(cleaned),
          });
          if (bdmUser) break;
        }
      }
    }

    if (bdmUser) {
      targetBdmId = bdmUser._id;
      targetBdmName = bdmUser.name;
      targetBdmPhone = bdmUser.phone || targetBdmPhone;
      targetBdmEmail = bdmUser.email || targetBdmEmail;
    }

    // Persist verified BDM onto quotation
    if (targetBdmId) quotation.bdmId = targetBdmId;
    if (targetBdmName) quotation.bdmName = targetBdmName;
    if (targetBdmPhone) quotation.bdmPhone = targetBdmPhone;
    if (targetBdmEmail) quotation.bdmEmail = targetBdmEmail;

    // 1. Resolve or Create individual Customer for this quotation
    let customer: any = null;
    if (quotation.createdCustomerId) {
      customer = await Customer.findById(quotation.createdCustomerId);
    }

    // Check if quotation references an existing customer code or ID
    const existingCode = qData?.existingCustomerId || quotation.createdCustomerCode;
    if (!customer && existingCode) {
      customer = await Customer.findOne({
        $or: [
          { customerId: String(existingCode).trim().toUpperCase() },
          ...(String(existingCode).match(/^[0-9a-fA-F]{24}$/) ? [{ _id: existingCode }] : []),
        ],
      });
    }

    // Check if customer exists by phone number
    if (!customer && phone) {
      const cleanPhone = phone.replace(/\D/g, '').slice(-10);
      if (cleanPhone && cleanPhone.length >= 10) {
        customer = await Customer.findOne({
          $or: [
            { phoneNumber: new RegExp(cleanPhone) },
            { whatsappNumber: new RegExp(cleanPhone) },
          ],
        });
      }
    }

    if (!customer) {
      const customerId = await getNextCustomerId();
      customer = await Customer.create({
        customerId,
        isOldCustomer: false,
        fullName: fullName.trim(),
        phoneNumber: phone.trim(),
        whatsappNumber: phone.trim(),
        email: qData.clientEmail ? String(qData.clientEmail).trim() : undefined,
        address: siteAddress || googleMapsLink || `${city}, Site Location`,
        googleMapsLink: googleMapsLink || undefined,
        city: city.trim(),
        state: 'Maharashtra',
        pincode: '400001',
        customerType: 'Residential',
        leadSource: 'Quotation Proposal',
        assignedEmployee: targetBdmName || undefined,
        bdmId: targetBdmId || undefined,
        bdmPhone: targetBdmPhone || undefined,
        notes: `Auto-created upon CRM approval of Quotation ${quotation.offerNo}${targetBdmName ? ` (Assigned BDM: ${targetBdmName})` : ''}`,
      });
    } else {
      let changed = false;
      if (targetBdmId && (!customer.bdmId || String(customer.bdmId) !== String(targetBdmId))) {
        customer.bdmId = targetBdmId;
        changed = true;
      }
      if (targetBdmName && (!customer.assignedEmployee || customer.assignedEmployee === 'Assigned')) {
        customer.assignedEmployee = targetBdmName;
        changed = true;
      }
      if (targetBdmPhone && !customer.bdmPhone) {
        customer.bdmPhone = targetBdmPhone;
        changed = true;
      }
      if (googleMapsLink && customer.googleMapsLink !== googleMapsLink) {
        customer.googleMapsLink = googleMapsLink;
        changed = true;
      }
      if (
        siteAddress &&
        (!customer.address ||
          /Site Location$/i.test(customer.address) ||
          customer.address === '124 Anna Nagar Main Rd, Chennai')
      ) {
        customer.address = siteAddress;
        changed = true;
      }
      if (qData.clientEmail && !customer.email) {
        customer.email = String(qData.clientEmail).trim();
        changed = true;
      }
      if (changed) {
        await customer.save();
      }
    }

    // 2. Resolve or Create individual Project linked to this individual customer
    let newProject: any = null;
    if (quotation.createdProjectId) {
      newProject = await Project.findById(quotation.createdProjectId);
    }

    const quotationWarrantyText =
      (typeof qData.warranty === 'string' && qData.warranty.trim()) ||
      'Lifetime- MOTOR WARRANTY, 5 years - manufacturing warranty + 1 Years Free Maintenance';
    const quotationMotorWarranty =
      (typeof qData.motorWarranty === 'string' && qData.motorWarranty.trim()) || 'Lifetime';
    const quotationMfgWarranty =
      (typeof qData.manufacturingWarranty === 'string' && qData.manufacturingWarranty.trim()) || '5 years';
    const quotationFreeMaint =
      (typeof qData.freeMaintenance === 'string' && qData.freeMaintenance.trim()) || '1 Years';

    const parseQuotationDate = (raw?: any): Date | null => {
      if (!raw) return null;
      if (raw instanceof Date && !isNaN(raw.getTime())) return raw;
      const str = String(raw).trim();
      if (!str) return null;
      // Handle DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY (Quotation Offer Date / Signing Date format)
      const dmyMatch = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
      if (dmyMatch) {
        const d = parseInt(dmyMatch[1], 10);
        const m = parseInt(dmyMatch[2], 10) - 1;
        let y = parseInt(dmyMatch[3], 10);
        if (y < 100) y += 2000;
        const parsed = new Date(y, m, d, 12, 0, 0, 0);
        if (!isNaN(parsed.getTime()) && parsed.getDate() === d && parsed.getMonth() === m) {
          return parsed;
        }
      }
      // Handle ISO YYYY-MM-DD
      const ymdMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (ymdMatch) {
        const y = parseInt(ymdMatch[1], 10);
        const m = parseInt(ymdMatch[2], 10) - 1;
        const d = parseInt(ymdMatch[3], 10);
        const parsed = new Date(y, m, d, 12, 0, 0, 0);
        if (!isNaN(parsed.getTime())) return parsed;
      }
      const fallback = new Date(str);
      return isNaN(fallback.getTime()) ? null : fallback;
    };

    // Auto-fill Project Order Date from Quotation (Offer Date -> Client Sign Date -> Alpha Sign Date -> Quotation Created/Now)
    const resolvedQuotationOrderDate =
      parseQuotationDate(qData.offerDate) ||
      parseQuotationDate(qData.clientSignDate) ||
      parseQuotationDate(qData.alphaSignDate) ||
      parseQuotationDate(quotation.createdAt) ||
      new Date();

    const extractPage5ManualDeliveryText = (manualEdits: any): string | undefined => {
      if (!manualEdits || typeof manualEdits !== 'object') return undefined;
      const pagePatches: any[] = [
        ...(Array.isArray(manualEdits.standard?.[4]) ? manualEdits.standard[4] : []),
        ...(Array.isArray(manualEdits.standard?.['4']) ? manualEdits.standard['4'] : []),
        ...(Array.isArray(manualEdits.circle?.[3]) ? manualEdits.circle[3] : []),
        ...(Array.isArray(manualEdits.circle?.['3']) ? manualEdits.circle['3'] : []),
      ];
      for (const patch of pagePatches) {
        if (!patch || patch.kind !== 'replace' || typeof patch.afterHtml !== 'string') continue;
        const beforeTxt = String(patch.beforeHtml || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const afterTxt = String(patch.afterHtml || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (
          afterTxt &&
          (/post confirmation|material delivery|working days|\b\d+\s*days?\b/i.test(beforeTxt) ||
            /time of (?:material )?delivery/i.test(String(patch.anchorKey || '')))
        ) {
          return afterTxt;
        }
      }
      return undefined;
    };

    const parseDeliveryNum = (raw: any): number | null => {
      if (raw === undefined || raw === null || raw === '') return null;
      const n = Number(raw);
      if (!isNaN(n) && n > 0) return Math.round(n);
      const m = String(raw).match(/(\d+)\s*(?:working\s*)?days?/i);
      if (m) {
        const parsed = parseInt(m[1], 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
      }
      return null;
    };

    const page5ManualDeliveryText = extractPage5ManualDeliveryText(qData.manualPdfEdits);
    const page5DeliveryTimeText =
      page5ManualDeliveryText ||
      (typeof qData.deliveryTime === 'string' && qData.deliveryTime.trim() ? qData.deliveryTime.trim() : undefined);

    const approvedDeliveryDays =
      (page5ManualDeliveryText ? parseDeliveryNum(page5ManualDeliveryText) : null) ||
      (qData.deliveryApprovalStatus === 'APPROVED' ? parseDeliveryNum(qData.deliveryApprovalDays) : null) ||
      parseDeliveryNum(page5DeliveryTimeText) ||
      parseDeliveryNum(qData.deliveryDays) ||
      120;

    const resolvedMaterialDeliveryTime =
      page5DeliveryTimeText || `${approvedDeliveryDays} days post confirmation on drawings and finishes.`;

    if (!newProject) {
      const advPct = 30;
      const advanceAmount = Math.round((orderValue * advPct) / 100);
      const projectId = await getNextProjectId();

      newProject = await Project.create({
        projectId,
        customerId: customer._id,
        customerCode: customer.customerId,
        projectName: `${fullName.replace(/^Dear\s*/i, '').trim()} Residence`,
        siteAddress: siteAddress || googleMapsLink || `${city}, Site Location`,
        billingAddress: billingAddr || undefined,
        shippingAddress: shippingAddr || undefined,
        googleMapsLink: googleMapsLink || undefined,
        liftModel: qData.model || 'AE 03 Gearless Belt Home series EV',
        liftType: 'Home Lift',
        numberOfFloors: qData.noOfStops || 'G+2',
        shaftModel: qData.shaftType || 'Glass Shaft',
        liftAmount: pricing.elvTotalWithGst,
        liftBaseAmount: pricing.elvSpecial > 0 ? pricing.elvSpecial : pricing.elvBase,
        liftDiscountAmount: pricing.elvDiscount,
        shaftAmount: pricing.shaftTotalWithGst,
        shaftBaseAmount: pricing.shaftSpecial > 0 ? pricing.shaftSpecial : pricing.shaftBase,
        shaftDiscountAmount: pricing.shaftDiscount,
        gstRate: pricing.gstRate,
        orderValue,
        advancePercentage: advPct,
        advanceAmount,
        balanceAmount: orderValue,
        totalPaid: 0,
        paymentStatus: 'PENDING',
        orderDate: resolvedQuotationOrderDate,
        expectedDeliveryDate: new Date(resolvedQuotationOrderDate.getTime() + approvedDeliveryDays * 24 * 60 * 60 * 1000),
        productionTimelineDays: approvedDeliveryDays,
        materialDeliveryTime: resolvedMaterialDeliveryTime,
        projectStatus: 'PAYMENT_RECEIVED',
        assignedEmployee: targetBdmName || undefined,
        bdmId: targetBdmId || undefined,
        bdmPhone: targetBdmPhone || undefined,
        amcWarranty: quotationWarrantyText,
        motorWarranty: quotationMotorWarranty,
        manufacturingWarranty: quotationMfgWarranty,
        freeMaintenance: quotationFreeMaint,
        amcSource: 'QUOTATION',
        quotationOfferNo: quotation.offerNo,
        notes: `Generated automatically from approved ${stageLabel} Quotation ${quotation.offerNo}${targetBdmName ? ` (Assigned BDM: ${targetBdmName})` : ''}. ${pricing.breakdownText.replace(/\n/g, ' | ')}. Travel: ${qData.totalTravelHeight || '7000mm'}, Door: ${qData.doorSpecifications || 'SS 304 Grade'}, Power: ${qData.powerSupply || 'Single Phase'}.`,
      });
    } else {
      let projectUpdated = false;
      const isUntouchedDefaultOrderDate =
        !newProject.orderDate ||
        (newProject.createdAt &&
          Math.abs(new Date(newProject.orderDate).getTime() - new Date(newProject.createdAt).getTime()) < 5000);
      if (isUntouchedDefaultOrderDate && resolvedQuotationOrderDate) {
        newProject.orderDate = resolvedQuotationOrderDate;
        projectUpdated = true;
      }
      if ((!newProject.productionTimelineDays || newProject.productionTimelineDays === 60) && approvedDeliveryDays) {
        newProject.productionTimelineDays = approvedDeliveryDays;
        projectUpdated = true;
      }
      if (!newProject.materialDeliveryTime && resolvedMaterialDeliveryTime) {
        newProject.materialDeliveryTime = resolvedMaterialDeliveryTime;
        projectUpdated = true;
      }
      if (!newProject.liftBaseAmount && (pricing.elvSpecial > 0 || pricing.elvBase > 0)) {
        newProject.liftBaseAmount = pricing.elvSpecial > 0 ? pricing.elvSpecial : pricing.elvBase;
        newProject.liftDiscountAmount = pricing.elvDiscount;
        newProject.liftAmount = pricing.elvTotalWithGst;
        newProject.shaftBaseAmount = pricing.shaftSpecial > 0 ? pricing.shaftSpecial : pricing.shaftBase;
        newProject.shaftDiscountAmount = pricing.shaftDiscount;
        newProject.shaftAmount = pricing.shaftTotalWithGst;
        newProject.gstRate = pricing.gstRate;
        projectUpdated = true;
      }
      if (!newProject.amcWarranty) {
        newProject.amcWarranty = quotationWarrantyText;
        newProject.motorWarranty = quotationMotorWarranty;
        newProject.manufacturingWarranty = quotationMfgWarranty;
        newProject.freeMaintenance = quotationFreeMaint;
        newProject.amcSource = 'QUOTATION';
        newProject.quotationOfferNo = quotation.offerNo;
        projectUpdated = true;
      }
      if (googleMapsLink && !newProject.googleMapsLink) {
        newProject.googleMapsLink = googleMapsLink;
        projectUpdated = true;
      }
      if (billingAddr && !newProject.billingAddress) {
        newProject.billingAddress = billingAddr;
        projectUpdated = true;
      }
      if (shippingAddr && !newProject.shippingAddress) {
        newProject.shippingAddress = shippingAddr;
        projectUpdated = true;
      }
      if (
        siteAddress &&
        (!newProject.siteAddress ||
          /Site Location$/i.test(newProject.siteAddress) ||
          newProject.siteAddress === '124 Anna Nagar Main Rd, Chennai')
      ) {
        newProject.siteAddress = siteAddress;
        projectUpdated = true;
      }
      if (projectUpdated) {
        await newProject.save();
      }
    }

    invalidateApiCache('projects:');

    // 3. Mark Quotation as CRM_APPROVED
    quotation.status = 'CRM_APPROVED';
    quotation.crmApprovedAt = new Date();
    quotation.crmApprovedBy = req.user ? req.user._id : 'CRM Admin';
    quotation.createdCustomerId = customer._id;
    quotation.createdCustomerCode = customer.customerId;
    quotation.createdProjectId = newProject._id;
    quotation.createdProjectCode = newProject.projectId;
    await quotation.save();

    // 4. Dismiss pending Quotation Approval Reminders for this quotation
    await Reminder.updateMany(
      {
        $or: [
          { relatedQuotationId: quotation._id },
          { relatedQuotationOfferNo: quotation.offerNo },
        ],
        status: 'PENDING',
      },
      { status: 'DISMISSED' }
    );

    // 5. Create initial "Next Work" reminder for CRM, Admin, and Technical Manager (Kishore) for this new project
    const crmUsers = await User.find({ role: { $in: ['CRM', 'ADMIN', 'TECHNICAL_MANAGER'] }, isActive: true });
    for (const u of crmUsers) {
      const existingWorkRem = await Reminder.findOne({
        userId: u._id,
        relatedProjectId: newProject._id,
        type: 'PROJECT_NEXT_WORK',
        status: 'PENDING',
      });
      if (!existingWorkRem) {
        await Reminder.create({
          userId: u._id,
          title: `Next Move: Schedule Site Visit (PM) - ${newProject.projectName} (${newProject.projectId})`,
          notes: `Customer: ${customer.fullName}. Project auto-created from Quotation ${quotation.offerNo}. Next work: Coordinate with customer to schedule site visit for shaft measurements.${targetBdmName ? ` (BDM: ${targetBdmName})` : ''}`,
          dueAt: new Date(),
          status: 'PENDING',
          type: 'PROJECT_NEXT_WORK',
          relatedProjectId: newProject._id,
          relatedCustomerId: customer._id,
          customerName: customer.fullName,
          actionRequired: true,
        });
      }
    }

    // 6. Notify the assigned BDM that their quotation was approved and customer + project was assigned to them
    if (targetBdmId) {
      const existingBdmRem = await Reminder.findOne({
        userId: targetBdmId,
        $or: [
          { relatedQuotationId: quotation._id },
          { relatedProjectId: newProject._id },
        ],
        status: 'PENDING',
      });
      if (!existingBdmRem) {
        await Reminder.create({
          userId: targetBdmId,
          title: `🎉 Quotation Approved: ${customer.fullName} (${customer.customerId})`,
          notes: `Your ${stageLabel} Quotation (${quotation.offerNo}) for ${customer.fullName} has been approved by CRM/Admin!\n${pricing.breakdownText}\nCustomer ${customer.customerId} and Project ${newProject.projectId} have been created and added to your portfolio.`,
          dueAt: new Date(),
          status: 'PENDING',
          type: 'GENERAL',
          relatedCustomerId: customer._id,
          relatedProjectId: newProject._id,
          relatedQuotationId: quotation._id,
          actionRequired: false,
        });
      }
    }

    return res.json({
      success: true,
      message: `Quotation Approved by CRM! Customer ${customer.customerId} and Project ${newProject.projectId} created and assigned to BDM ${targetBdmName || 'assigned'} successfully.`,
      customer,
      project: newProject,
      quotation,
      pricingBreakdown: pricing,
    });
  } catch (err: any) {
    console.error('[QuotationCrmApprove] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/quotations/export-excel/:offerNo
 * Exports an Excel (.xlsx) file comparing Stage 1, Stage 2, and Stage 3 side-by-side
 */
quotationRouter.get('/export-excel/:offerNo', async (req: any, res: Response) => {
  try {
    const rawOffer = decodeURIComponent(req.params.offerNo);
    const { baseOfferNo } = extractBaseOfferNo(rawOffer);

    const exportQuery: any = isBdmRoleUser(req.user)
      ? { $and: [{ baseOfferNo }, buildStrictBdmQuotationFilter(req.user)] }
      : { baseOfferNo };

    const stages = await Quotation.find(exportQuery).sort({ stage: 1 });

    if (stages.length === 0) {
      if (isBdmRoleUser(req.user)) {
        const existsForOther = await Quotation.exists({ baseOfferNo });
        if (existsForOther) {
          return res.status(403).json({
            success: false,
            message: 'Access denied: you can only export quotations created by your own BDM account.',
          });
        }
      }
      return res.status(404).json({
        success: false,
        message: `No quotation history found for "${rawOffer}"`,
      });
    }

    const s1 = stages.find((s) => s.stage === 1);
    const s2 = stages.find((s) => s.stage === 2);
    const s3 = stages.find((s) => s.stage === 3);
    const s4 = stages.find((s) => s.stage === 4);

    const getStageEffectiveElv = (stg?: any) => (stg?.data ? resolveEffectiveQuotationElevatorPrice(stg.data, stg.stage === 4) : 0);
    const getStageEffectiveShaft = (stg?: any) => (stg?.data ? resolveEffectiveQuotationShaftPrice(stg.data, stg.stage === 4) : 0);

    const s1Total = s1?.data ? Math.round((getStageEffectiveElv(s1) + getStageEffectiveShaft(s1)) * 1.18) : 0;
    const s2Total = s2?.data ? Math.round((getStageEffectiveElv(s2) + getStageEffectiveShaft(s2)) * 1.18) : 0;
    const s3Total = s3?.data ? Math.round((getStageEffectiveElv(s3) + getStageEffectiveShaft(s3)) * 1.18) : 0;
    const s4Total = s4?.data ? Math.round((getStageEffectiveElv(s4) + getStageEffectiveShaft(s4)) * 1.18) : 0;

    const priceDiff = s4Total ? s4Total - s1Total : s3Total ? s3Total - s1Total : s2Total ? s2Total - s1Total : 0;
    const priceDiffText = priceDiff === 0 ? 'No change' : priceDiff > 0 ? `+₹${priceDiff.toLocaleString('en-IN')}` : `-₹${Math.abs(priceDiff).toLocaleString('en-IN')}`;

    const rows = [
      {
        'Parameter / Field': 'Offer Code & Suffix',
        'Stage 1 (Initial: -1)': s1?.offerNo || 'N/A',
        'Stage 2 (Negotiation: -2)': s2?.offerNo || 'N/A',
        'Stage 3 (Negotiation 2: -3)': s3?.offerNo || 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.offerNo || 'N/A',
        'Stage Comparison & Variance': s4 ? 'Stage 4 Finalized' : s3 ? 'Stage 3 In Negotiation 2' : s2 ? 'Stage 2 In Negotiation' : 'Stage 1 Initial',
      },
      {
        'Parameter / Field': 'Customer Full Name',
        'Stage 1 (Initial: -1)': s1?.data?.clientName || s1?.customerName || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.clientName || s2?.customerName || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.clientName || s3?.customerName || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.clientName || s4?.customerName || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Project City',
        'Stage 1 (Initial: -1)': s1?.data?.projectCity || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.projectCity || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.projectCity || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.projectCity || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Customer WhatsApp Contact',
        'Stage 1 (Initial: -1)': s1?.customerPhone || '',
        'Stage 2 (Negotiation: -2)': s2?.customerPhone || '',
        'Stage 3 (Negotiation 2: -3)': s3?.customerPhone || '',
        'Stage 4 (Final & CRM: -4)': s4?.customerPhone || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Elevator Model',
        'Stage 1 (Initial: -1)': s1?.data?.model || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.model || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.model || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.model || '',
        'Stage Comparison & Variance': s1?.data?.model !== (s4?.data?.model || s3?.data?.model) && (s4 || s3) ? `Changed to ${s4?.data?.model || s3?.data?.model}` : 'Unchanged',
      },
      {
        'Parameter / Field': 'No of Stops',
        'Stage 1 (Initial: -1)': s1?.data?.noOfStops || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.noOfStops || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.noOfStops || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.noOfStops || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Total Travel Height',
        'Stage 1 (Initial: -1)': s1?.data?.totalTravelHeight || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.totalTravelHeight || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.totalTravelHeight || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.totalTravelHeight || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'No of Openings & Floor Numbering',
        'Stage 1 (Initial: -1)': `${s1?.data?.noOfOpenings || ''} (${s1?.data?.floorNumbering || ''})`,
        'Stage 2 (Negotiation: -2)': `${s2?.data?.noOfOpenings || ''} (${s2?.data?.floorNumbering || ''})`,
        'Stage 3 (Negotiation 2: -3)': `${s3?.data?.noOfOpenings || ''} (${s3?.data?.floorNumbering || ''})`,
        'Stage 4 (Final & CRM: -4)': `${s4?.data?.noOfOpenings || ''} (${s4?.data?.floorNumbering || ''})`,
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Door Access Type',
        'Stage 1 (Initial: -1)': s1?.data?.doorAccess || 'inline',
        'Stage 2 (Negotiation: -2)': s2?.data?.doorAccess || 'inline',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.doorAccess || 'inline',
        'Stage 4 (Final & CRM: -4)': s4?.data?.doorAccess || 'inline',
        'Stage Comparison & Variance': s1?.data?.doorAccess !== (s4?.data?.doorAccess || s3?.data?.doorAccess) && (s4 || s3) ? `Changed to ${s4?.data?.doorAccess || s3?.data?.doorAccess}` : 'Unchanged',
      },
      {
        'Parameter / Field': 'Door Technical Specifications',
        'Stage 1 (Initial: -1)': s1?.data?.doorSpecifications || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.doorSpecifications || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.doorSpecifications || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.doorSpecifications || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Cabin Walls & Finishes',
        'Stage 1 (Initial: -1)': s1?.data?.cabinWalls || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.cabinWalls || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.cabinWalls || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.cabinWalls || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Operating Panels (COP & LOP)',
        'Stage 1 (Initial: -1)': s1?.data?.copAndLop || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.copAndLop || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.copAndLop || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.copAndLop || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Power Supply',
        'Stage 1 (Initial: -1)': s1?.data?.powerSupply || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.powerSupply || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.powerSupply || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.powerSupply || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Shaft Structure Specifications',
        'Stage 1 (Initial: -1)': s1?.data?.shaftType || '',
        'Stage 2 (Negotiation: -2)': s2?.data?.shaftType || '',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.shaftType || '',
        'Stage 4 (Final & CRM: -4)': s4?.data?.shaftType || '',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Elevator Basic Price (MRP) (₹)',
        'Stage 1 (Initial: -1)': s1?.data?.elevatorPrice || 0,
        'Stage 2 (Negotiation: -2)': s2?.data?.elevatorPrice || 0,
        'Stage 3 (Negotiation 2: -3)': s3?.data?.elevatorPrice || 0,
        'Stage 4 (Final & CRM: -4)': s4?.data?.elevatorPrice || 0,
        'Stage Comparison & Variance': `Net Diff: ₹${((Number(s4?.data?.elevatorPrice || s3?.data?.elevatorPrice || s2?.data?.elevatorPrice || 0) - Number(s1?.data?.elevatorPrice || 0))).toLocaleString('en-IN')}`,
      },
      {
        'Parameter / Field': 'Elevators Discount Price (₹)',
        'Stage 1 (Initial: -1)': s1?.data?.elevatorDiscountPrice || 'N/A',
        'Stage 2 (Negotiation: -2)': s2?.data?.elevatorDiscountPrice || 'N/A',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.elevatorDiscountPrice || 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.data?.elevatorDiscountPrice || 'N/A',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Shaft Basic Price (MRP) (₹)',
        'Stage 1 (Initial: -1)': s1?.data?.shaftPrice || 0,
        'Stage 2 (Negotiation: -2)': s2?.data?.shaftPrice || 0,
        'Stage 3 (Negotiation 2: -3)': s3?.data?.shaftPrice || 0,
        'Stage 4 (Final & CRM: -4)': s4?.data?.shaftPrice || 0,
        'Stage Comparison & Variance': `Net Diff: ₹${((Number(s4?.data?.shaftPrice || s3?.data?.shaftPrice || s2?.data?.shaftPrice || 0) - Number(s1?.data?.shaftPrice || 0))).toLocaleString('en-IN')}`,
      },
      {
        'Parameter / Field': 'Shaft Discount Price (₹)',
        'Stage 1 (Initial: -1)': s1?.data?.shaftDiscountPrice || 'N/A',
        'Stage 2 (Negotiation: -2)': s2?.data?.shaftDiscountPrice || 'N/A',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.shaftDiscountPrice || 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.data?.shaftDiscountPrice || 'N/A',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'GST Amount (18%) (₹)',
        'Stage 1 (Initial: -1)': Math.round(((getStageEffectiveElv(s1) + getStageEffectiveShaft(s1)) * 18) / 100),
        'Stage 2 (Negotiation: -2)': Math.round(((getStageEffectiveElv(s2) + getStageEffectiveShaft(s2)) * 18) / 100),
        'Stage 3 (Negotiation 2: -3)': Math.round(((getStageEffectiveElv(s3) + getStageEffectiveShaft(s3)) * 18) / 100),
        'Stage 4 (Final & CRM: -4)': Math.round(((getStageEffectiveElv(s4) + getStageEffectiveShaft(s4)) * 18) / 100),
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Grand Total Contract Value (₹)',
        'Stage 1 (Initial: -1)': s1Total,
        'Stage 2 (Negotiation: -2)': s2Total,
        'Stage 3 (Negotiation 2: -3)': s3Total,
        'Stage 4 (Final & CRM: -4)': s4Total,
        'Stage Comparison & Variance': `Total Variance: ${priceDiffText}`,
      },
      {
        'Parameter / Field': 'Motor Warranty Term',
        'Stage 1 (Initial: -1)': s1?.data?.motorWarranty || 'Lifetime',
        'Stage 2 (Negotiation: -2)': s2?.data?.motorWarranty || 'Lifetime',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.motorWarranty || 'Lifetime',
        'Stage 4 (Final & CRM: -4)': s4?.data?.motorWarranty || 'Lifetime',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Manufacturing Defect Warranty',
        'Stage 1 (Initial: -1)': s1?.data?.manufacturingWarranty || '5 years',
        'Stage 2 (Negotiation: -2)': s2?.data?.manufacturingWarranty || '5 years',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.manufacturingWarranty || '5 years',
        'Stage 4 (Final & CRM: -4)': s4?.data?.manufacturingWarranty || '5 years',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Free Maintenance Period',
        'Stage 1 (Initial: -1)': s1?.data?.freeMaintenance || '1 Years',
        'Stage 2 (Negotiation: -2)': s2?.data?.freeMaintenance || '1 Years',
        'Stage 3 (Negotiation 2: -3)': s3?.data?.freeMaintenance || '1 Years',
        'Stage 4 (Final & CRM: -4)': s4?.data?.freeMaintenance || '1 Years',
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Material Delivery Days',
        'Stage 1 (Initial: -1)': `${s1?.data?.deliveryDays || 120} days`,
        'Stage 2 (Negotiation: -2)': `${s2?.data?.deliveryDays || 120} days`,
        'Stage 3 (Negotiation 2: -3)': `${s3?.data?.deliveryDays || 120} days`,
        'Stage 4 (Final & CRM: -4)': `${s4?.data?.deliveryDays || 120} days`,
        'Stage Comparison & Variance': '',
      },
      {
        'Parameter / Field': 'Quotation Lifecycle Status',
        'Stage 1 (Initial: -1)': s1?.status || 'N/A',
        'Stage 2 (Negotiation: -2)': s2?.status || 'N/A',
        'Stage 3 (Negotiation 2: -3)': s3?.status || 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.status || 'N/A',
        'Stage Comparison & Variance': (s4?.status === 'CRM_APPROVED' || s3?.status === 'CRM_APPROVED') ? 'Approved & Provisioned on CRM' : s4?.status || s3?.status || '',
      },
      {
        'Parameter / Field': 'Created CRM Customer Code',
        'Stage 1 (Initial: -1)': 'N/A',
        'Stage 2 (Negotiation: -2)': 'N/A',
        'Stage 3 (Negotiation 2: -3)': 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.createdCustomerCode || s3?.createdCustomerCode || 'Pending Approval',
        'Stage Comparison & Variance': s4?.createdCustomerCode || s3?.createdCustomerCode || '',
      },
      {
        'Parameter / Field': 'Created CRM Project Code',
        'Stage 1 (Initial: -1)': 'N/A',
        'Stage 2 (Negotiation: -2)': 'N/A',
        'Stage 3 (Negotiation 2: -3)': 'N/A',
        'Stage 4 (Final & CRM: -4)': s4?.createdProjectCode || s3?.createdProjectCode || 'Pending Approval',
        'Stage Comparison & Variance': s4?.createdProjectCode || s3?.createdProjectCode || '',
      },
    ];

    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = [{ wch: 32 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 30 }, { wch: 28 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Stage Comparison');

    const cleanFileBase = baseOfferNo.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `${cleanFileBase}_Stage_Comparison.xlsx`;

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buffer);
  } catch (err: any) {
    console.error('[QuotationExportExcel] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/quotations/base/:baseOfferNo
 * Deletes all stages for a quotation group (STRICTLY restricted to Ashiqur Rahman)
 */
quotationRouter.delete('/base/:baseOfferNo', async (req: any, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (!isAshiqurRahmanUser(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Ashiqur Rahman is authorized to delete BDM quotations.',
      });
    }

    const rawOffer = decodeURIComponent(req.params.baseOfferNo || '').trim();
    if (!rawOffer) {
      return res.status(400).json({ success: false, message: 'Base offer number is required' });
    }

    const { baseOfferNo } = extractBaseOfferNo(rawOffer);
    const matches = await Quotation.find({
      $or: [{ baseOfferNo }, { offerNo: rawOffer }],
    })
      .select('_id offerNo baseOfferNo')
      .lean();

    if (matches.length === 0) {
      return res.status(404).json({ success: false, message: `No quotation found for ${baseOfferNo}` });
    }

    const ids = matches.map((m) => m._id);
    const offerNos = matches.map((m) => m.offerNo).filter(Boolean);

    const delRes = await Quotation.deleteMany({ _id: { $in: ids } });

    await Reminder.deleteMany({
      $or: [
        { relatedQuotationId: { $in: ids } },
        { relatedQuotationOfferNo: { $in: [...offerNos, baseOfferNo, rawOffer] } },
      ],
    }).catch(() => {});

    invalidateApiCache();

    return res.json({
      success: true,
      deletedCount: delRes.deletedCount || ids.length,
      baseOfferNo,
      message: `Deleted quotation ${baseOfferNo} (${delRes.deletedCount || ids.length} stage record${(delRes.deletedCount || ids.length) === 1 ? '' : 's'})`,
    });
  } catch (err: any) {
    console.error('[DeleteQuotationByBase] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/quotations/stage/:id
 * Deletes a single stage quotation record (STRICTLY restricted to Ashiqur Rahman)
 */
quotationRouter.delete('/stage/:id', async (req: any, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (!isAshiqurRahmanUser(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Ashiqur Rahman is authorized to delete BDM quotations.',
      });
    }

    const { id } = req.params;
    const quotation = await Quotation.findById(id);
    if (!quotation) {
      return res.status(404).json({ success: false, message: 'Quotation stage not found' });
    }

    await Quotation.deleteOne({ _id: quotation._id });

    await Reminder.deleteMany({
      $or: [
        { relatedQuotationId: quotation._id },
        { relatedQuotationOfferNo: quotation.offerNo },
      ],
    }).catch(() => {});

    invalidateApiCache();

    return res.json({
      success: true,
      id: quotation._id,
      offerNo: quotation.offerNo,
      message: `Deleted ${quotation.offerNo} (Stage ${quotation.stage})`,
    });
  } catch (err: any) {
    console.error('[DeleteQuotationStage] Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

