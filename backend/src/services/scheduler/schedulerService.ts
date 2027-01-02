import cron from 'node-cron';
import fs from 'fs';
import path from 'path';
import {
  Project,
  Customer,
  WhatsAppMessage,
  WhatsAppMessageLog,
  WhatsAppTemplate,
  IProject,
  WhatsAppChannel,
  User,
  Reminder,
} from '../../models';
import { whatsappService, watiService, whatsAppWebBot, getWhatsAppBotForUser, normalizeWhatsAppPhone } from '../whatsapp';
import { logProjectActivity } from '../activity/activityService';
import { config } from '../../config';
import { runAndUploadDailyCrmBackup } from '../export/driveBackupService';

let isJobRunning = false;
let isDrawingApprovalJobRunning = false;
let isProductionPaymentJobRunning = false;
let isReadinessPaymentJobRunning = false;
let isEscalationMatrixJobRunning = false;
let isScheduleDateJobRunning = false;
let isDueRemindersJobRunning = false;
let isAutoDispatchCycleRunning = false;
let isHeartbeatRunning = false;
let schedulerInitialized = false;

/**
 * Formats a date as YYYY-MM-DD in Asia/Kolkata (IST) timezone for daily idempotency keys.
 */
export function getISTDateKey(date: Date = new Date()): string {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Atomically claims a single-send slot in MongoDB (via WhatsAppMessageLog's unique idempotencyKey index)
 * BEFORE calling WhatsApp Bot. Guarantees that even across concurrent cron ticks, slow retries, or
 * multiple backend instances, an automated customer group message can NEVER be sent 2-3 times on the same day.
 */
async function claimDailyAutomatedGroupSend(params: {
  projectId: any;
  projectCode: string;
  groupId: string;
  inviteTarget: string;
  templateName: string;
  messageText: string;
  messageType?: 'text' | 'image' | 'template' | 'document';
  now?: Date;
  customIdempotencyKey?: string;
}): Promise<{ claimed: boolean; logDoc?: any; idempotencyKey: string; reason?: string }> {
  const now = params.now || new Date();
  const istDateKey = getISTDateKey(now);
  const { startOfTodayIST } = getISTDayRanges(now);
  const idempotencyKey =
    params.customIdempotencyKey || `${params.projectCode}_${params.templateName}_${istDateKey}`;

  // 1. Guard: Has this exact project + template already been SENT today (IST)?
  const existingSentMessage = await WhatsAppMessage.findOne({
    projectId: params.projectId,
    templateName: params.templateName,
    direction: 'OUTGOING',
    status: { $in: ['SENT', 'DELIVERED', 'READ'] },
    createdAt: { $gte: startOfTodayIST },
  }).lean();

  if (existingSentMessage) {
    return {
      claimed: false,
      idempotencyKey,
      reason: `${params.templateName} already delivered today for ${params.projectCode}`,
    };
  }

  // 2. Guard: Has the exact same message already been sent or is currently SENDING to this WhatsApp group today?
  // Protects even when multiple projects share the same WhatsApp group invite link or groupId.
  const groupCandidates = Array.from(
    new Set([params.groupId, params.inviteTarget].filter((v): v is string => Boolean(v && v.trim())))
  );
  if (groupCandidates.length > 0) {
    const groupOrFilters: any[] = [{ groupId: { $in: groupCandidates } }];
    if (params.inviteTarget && params.inviteTarget.trim()) {
      groupOrFilters.push({ 'metadata.inviteTarget': params.inviteTarget.trim() });
    }
    const existingGroupLog = await WhatsAppMessageLog.findOne({
      $or: groupOrFilters,
      messageText: params.messageText,
      status: { $in: ['SENT', 'DELIVERED', 'READ', 'SENDING'] },
      createdAt: { $gte: startOfTodayIST },
    }).lean();

    if (existingGroupLog) {
      return {
        claimed: false,
        idempotencyKey,
        reason: `Identical message already sent/in-flight to group today (${groupCandidates[0]})`,
      };
    }
  }

  // 3. Atomic MongoDB Claim via unique sparse index on WhatsAppMessageLog.idempotencyKey
  const STALE_SENDING_MS = 5 * 60 * 1000; // 5 minutes
  const FAILED_RETRY_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes cooldown before retrying a failed send
  const MAX_DAILY_ATTEMPTS = 3;

  try {
    const logDoc = await WhatsAppMessageLog.create({
      projectId: params.projectId,
      groupId: params.groupId || params.inviteTarget || 'GROUP',
      messageText: params.messageText,
      messageType: params.messageType || 'text',
      scheduledAt: now,
      attemptedAt: now,
      status: 'SENDING',
      attemptCount: 1,
      idempotencyKey,
      isDryRun: config.wati.dryRun,
      metadata: {
        inviteTarget: params.inviteTarget ? params.inviteTarget.trim() : undefined,
        templateName: params.templateName,
      },
    });
    return { claimed: true, logDoc, idempotencyKey };
  } catch (err: any) {
    if (err?.code !== 11000) {
      throw err;
    }

    // Another concurrent run or earlier attempt already created this idempotencyKey
    const existingLog = await WhatsAppMessageLog.findOne({ idempotencyKey });
    if (!existingLog) {
      return { claimed: false, idempotencyKey, reason: 'Concurrent idempotency collision' };
    }

    if (['SENT', 'DELIVERED', 'READ'].includes(existingLog.status)) {
      return { claimed: false, idempotencyKey, reason: `Already sent (${idempotencyKey})` };
    }

    const lastAttemptMs = existingLog.attemptedAt ? new Date(existingLog.attemptedAt).getTime() : 0;
    const elapsedMs = now.getTime() - lastAttemptMs;

    if (existingLog.status === 'FAILED' && (existingLog.attemptCount || 0) >= MAX_DAILY_ATTEMPTS) {
      return {
        claimed: false,
        idempotencyKey,
        reason: `Max daily retry attempts (${MAX_DAILY_ATTEMPTS}) reached for ${idempotencyKey}`,
      };
    }

    const canReclaim =
      existingLog.status === 'AWAITING_PROVIDER_CAPABILITY' ||
      (existingLog.status === 'FAILED' && elapsedMs >= FAILED_RETRY_COOLDOWN_MS) ||
      (existingLog.status === 'SENDING' && elapsedMs >= STALE_SENDING_MS);

    if (!canReclaim) {
      return {
        claimed: false,
        idempotencyKey,
        reason: `Active lock or cooldown (${existingLog.status}) for ${idempotencyKey}`,
      };
    }

    const reclaimed = await WhatsAppMessageLog.findOneAndUpdate(
      {
        _id: existingLog._id,
        status: existingLog.status,
        attemptedAt: existingLog.attemptedAt,
      },
      {
        $set: {
          groupId: params.groupId || params.inviteTarget || 'GROUP',
          messageText: params.messageText,
          attemptedAt: now,
          status: 'SENDING',
          lastError: undefined,
          isDryRun: config.wati.dryRun,
        },
        $inc: { attemptCount: 1 },
      },
      { new: true }
    );

    if (!reclaimed) {
      return { claimed: false, idempotencyKey, reason: 'Lost atomic reclaim race' };
    }

    return { claimed: true, logDoc: reclaimed, idempotencyKey };
  }
}

// Project Status to friendly timeline stage names (matching Project Execution Timeline)
export const PROJECT_STATUS_LABELS: Record<string, string> = {
  PAYMENT_RECEIVED: 'Advance Payment Received',
  SITE_MEASUREMENT: 'Site Visit',
  DESIGN: 'Drawing and Cabin',
  CUSTOMER_APPROVAL: 'Drawing and Cabin Design Approval',
  ENGINEERING: 'Production Payment',
  MANUFACTURING: 'Approval Drawing to factory',
  QUALITY_CHECK: 'Rediness Payment',
  DELIVERY: 'Pre Site Visit',
  DISPATCH: 'Expected Delivery',
  INSTALLATION: 'Installation Start Date',
  INSTALLATION_DONE_PAYMENT_PENDING: 'Installation Done Payment Pending',
  TESTING: 'Handover',
  COMPLETED: 'Project Completed',
};

export function formatProjectStatus(status: string): string {
  if (!status) return 'General';
  return PROJECT_STATUS_LABELS[status] || status.replace(/_/g, ' ');
}

// Map Project Status to Approved WhatsApp Template Name
export const STAGE_TEMPLATE_MAP: Record<string, string> = {
  PAYMENT_RECEIVED: 'SITE_VISIT_SCHEDULE_PM',
  SITE_MEASUREMENT: 'SITE_VISIT_COMPLETED',
  DESIGN: 'DRAWING_CABIN_APPROVAL',
  CUSTOMER_APPROVAL: 'DRAWING_CABIN_APPROVAL_REMINDER',
  ENGINEERING: 'PRODUCTION_PAYMENT_RECEIVED',
  MANUFACTURING: 'PRODUCTION_UPDATE_STAGE_1',
  PRODUCTION_IN_PROGRESS: 'PRODUCTION_UPDATE_STAGE_1',
  QUALITY_CHECK: 'READINESS_PAYMENT',
  DISPATCH: 'MATERIAL_DISPATCHED_PM',
  MATERIAL_DISPATCHED: 'MATERIAL_DISPATCHED_PM',
  MATERIAL_IN_TRANSIT: 'MATERIAL_IN_TRANSIT',
  DELIVERY: 'PRE_INSTALLATION_SITE_VISIT_PM',
  MATERIAL_DELIVERY: 'MATERIAL_UNLOADING',
  INSTALLATION: 'INSTALLATION_IN_PROGRESS',
  INSTALLATION_DONE_PAYMENT_PENDING: 'HAND_OVER_PAYMENT_PENDING',
  TESTING: 'HAND_OVER_PM',
  COMPLETED: 'HAND_OVER_PM',
};

// Map current stage to Next Milestone description based on Project Execution Timeline
export const STAGE_NEXT_MILESTONE_MAP: Record<string, string> = {
  PAYMENT_RECEIVED: 'Site Visit',
  SITE_MEASUREMENT: 'Drawing and Cabin',
  DESIGN: 'Drawing and Cabin Design Approval',
  CUSTOMER_APPROVAL: 'Production Payment',
  ENGINEERING: 'Production in progress',
  MANUFACTURING: 'Readiness Payment',
  PRODUCTION_IN_PROGRESS: 'Readiness Payment',
  QUALITY_CHECK: 'Material ready to Dispatch',
  DISPATCH: 'Material in transit',
  MATERIAL_DISPATCHED: 'Material in transit',
  MATERIAL_IN_TRANSIT: 'Pre Site Visit',
  DELIVERY: 'Material Delivered',
  MATERIAL_DELIVERY: 'Installation in Progress',
  INSTALLATION: 'Installation Done Payment Pending',
  INSTALLATION_DONE_PAYMENT_PENDING: 'Handover',
  TESTING: 'Project Completed',
  COMPLETED: 'Project Completed',
};

/**
 * Formats a date as YYYY-MM-DD for idempotency tracking
 */
export function formatDateKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

/**
 * Calculates next update date given frequency days:
 * - 0.0208 = 30 minutes once
 * - 0.0416 = 1 hour once
 * - 1.25 = 30 hours once
 * - 1, 10, 15, 20 or custom days
 */
export function calculateNextUpdateDate(days: number = 15, fromDate: Date = new Date()): Date {
  const numDays = Number(days);

  // 2 minutes once (0.001388 day or <= 0.003)
  if (numDays > 0 && numDays <= 0.003) {
    const nextDate = new Date(fromDate);
    nextDate.setMinutes(nextDate.getMinutes() + 2);
    return nextDate;
  }

  // 30 minutes once (0.0208 day or <= 0.025)
  if (numDays > 0.003 && numDays <= 0.025) {
    const nextDate = new Date(fromDate);
    nextDate.setMinutes(nextDate.getMinutes() + 30);
    return nextDate;
  }

  // 1 hour once (0.0416 day or < 0.1 day)
  if (numDays > 0.025 && numDays < 0.1) {
    const nextDate = new Date(fromDate);
    nextDate.setHours(nextDate.getHours() + 1);
    return nextDate;
  }

  // 30 hours once (1.25 days)
  if (numDays >= 1.24 && numDays <= 1.26) {
    const nextDate = new Date(fromDate);
    nextDate.setHours(nextDate.getHours() + 30);
    return nextDate;
  }

  const validDays = [1, 10, 15, 20].includes(numDays)
    ? numDays
    : numDays > 0
    ? numDays
    : 15;
  const nextDate = new Date(fromDate);
  nextDate.setDate(nextDate.getDate() + validDays);
  // Default to 09:00 AM local time for day-based intervals
  nextDate.setHours(9, 0, 0, 0);
  return nextDate;
}

// Full dictionary of the 20 approved Alpha Elevators WhatsApp milestone templates
export const APPROVED_MILESTONE_TEMPLATES: Record<string, string> = {
  SITE_VISIT_SCHEDULE_PM: `Dear Sir/Madam,

Your site visit has been scheduled for [Date] at [Time]. Our technical team will visit the site for measurement and inspection.
Kindly ensure site accessibility during the scheduled time.

Regards,
Alpha Elevators Team`,

  SITE_VISIT_COMPLETED: `Dear Sir/Madam,

We have successfully completed the site visit on the scheduled date and shared the site visit report with you in this WhatsApp group.

Kindly review the report. Our team will now initiate the drawing process based on the site measurements.

Thank you for your support and cooperation.

Regards,
Alpha Elevators Team`,

  DRAWING_CABIN_APPROVAL: `Dear Sir/Madam,

The elevator drawing and cabin design are ready for your review and approval. Kindly review and confirm your approval to proceed to the next stage.

Please note that once the cabin design is approved and the 40% production payment is received, we will proceed with production, and material delivery will take 120 days from that date.

Regards,
Alpha Elevators Team`,

  DRAWING_CABIN_APPROVAL_REMINDER: `Dear Sir/Madam,

This is a gentle reminder to kindly review and approve the elevator drawing and cabin design shared with you, so that we can proceed with the next stage without delay.

Regards,
Alpha Elevators Team`,

  THANK_YOU_FOR_APPROVAL: `Dear Sir/Madam,

Thanks for your approval Our team is currently working on the elevator drawing, and we will share it with you once it is ready.

Regards,
Alpha Elevators Team`,

  PRODUCTION_PAYMENT: `Dear Sir/Madam,

Thank you for the production payment. We have received the payment and will proceed with the production process accordingly.

Regards,
Alpha Elevators Team`,

  PRODUCTION_PAYMENT_REMINDER: `Dear Sir/Madam,

Kindly release the production payment to initiate the production process. Please note that the production timeline is approximately 60 days from the date of payment and approval.

Regards,
Alpha Elevators Team`,

  PRODUCTION_PAYMENT_RECEIVED: `Dear Sir/Madam,

Thank you for the production payment. We have received the payment and will proceed with the production process accordingly.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_1: `Dear Sir/Madam,

Your elevator is currently in the fabrication and material processing stage. We will keep you informed about the next stage of production within 15 days.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_2: `Dear Sir/Madam,

The brackets, guide rails, counterweights, and other elevator accessories and hardware have moved to the production stage. You can expect our next production update within the next 15 days.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_3: `Dear Sir/Madam,

Your elevator is currently in the door fabrication stage, which includes doors, door motors, and ceiling components. We will provide you with further progress details within 15 days.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_4: `Dear Sir/Madam,

Your elevator is currently in the assembly stage, which includes electrical and mechanical assembly. We will share an update on the assembly progress within the next 15 days.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_5: `Dear Sir/Madam,

Your elevator is currently in the finishing stage, including powder coating and cabin finishing. We will keep you updated on the finishing progress over the next 15 days.

Regards,
Alpha Elevators Team`,

  PRODUCTION_UPDATE_STAGE_6: `Dear Sir/Madam,

Your elevator is currently in the final inspection stage. All quality checks are being completed, after which the materials will be prepared for dispatch. We will notify you once the final inspection is completed and the material is ready for dispatch.

Regards,
Alpha Elevators Team`,

  READINESS_PAYMENT: `Dear Sir/Madam,

Your elevator is ready for dispatch. Kindly release the readiness payment to proceed with the material dispatch process.
We request you to complete the payment at the earliest to avoid any delay in dispatch.

Regards,
Alpha Elevators Team`,

  READINESS_PAYMENT_REMINDER: `Dear Sir/Madam,

This is a gentle reminder to kindly release the Readiness payment to proceed with the Material dispatch.
We request you to complete the payment at the earliest to avoid any delay in the dispatch schedule.

Regards,
Alpha Elevators Team`,

  READINESS_PAYMENT_RECEIVED: `Dear Sir/Madam,

Thank you for the readiness payment. We have received the payment and will proceed with the material dispatch process accordingly.

Regards,
Alpha Elevators Team`,

  MATERIAL_DISPATCHED_PM: `Dear Sir/Madam,

Your elevator material has been dispatched through VRL Logistics.
VRL Tracking No.: [Tracking Number]
You can use the above tracking number to track the material movement. We will keep you updated on the delivery status.
Note: Kindly ensure proper space and access for safe unloading and material storage.

Regards,
Alpha Elevators Team`,

  MATERIAL_IN_TRANSIT: `Dear Sir/Madam,

Your elevator material is currently in transit via VRL Logistics.
VRL Tracking No.: [Tracking Number]
The consignment is on schedule. Our site team will contact you shortly to coordinate the site arrival and unloading.

Regards,
Alpha Elevators Team`,

  PRE_INSTALLATION_SITE_VISIT_PM: `Dear Sir/Madam,

Our technical team will visit the site for a pre-installation inspection to verify site readiness and installation requirements.
Kindly ensure the site is ready and accessible for the scheduled visit.

Regards,
Alpha Elevators Team`,

  MATERIAL_UNLOADING: `Dear Sir/Madam,

Your elevator material has been Delivered to the site and unloading is in progress. We will keep you Updated on our installation team arrival shortly.

Regards,
Alpha Elevators Team`,

  INSTALLATION_TEAM_ARRIVAL_PM: `Dear Sir/Madam,

Our installation team has arrived at the site and will commence the elevator installation work as per the planned schedule.

Regards,
Alpha Elevators Team`,

  INSTALLATION_IN_PROGRESS: `Dear Sir/Madam,

Elevator installation is currently in progress at your site. Our engineering crew is executing the erection, rail alignment, and mechanical assembly as per strict quality norms.
We will keep you informed on each milestone.

Regards,
Alpha Elevators Team`,

  INSTALLATION_FEEDBACK: `Dear Sir/Madam,

As the installation work is in progress, kindly share your feedback or any concerns regarding the work. Our team will be happy to assist and address them promptly.

Regards,
Alpha Elevators Team`,

  HAND_OVER_PAYMENT_PENDING: `Dear Sir/Madam,

This is to inform you that the elevator installation and testing have been completed. The elevator is now ready for Handover.
Kindly arrange the final pending payment to complete the handover sign-off and warranty certificate activation.

Regards,
Alpha Elevators Team`,

  HAND_OVER_PM: `Dear Sir/Madam,

This is to inform you that the elevator installation work is expected to be completed by tomorrow. Kindly share a convenient date and time for the handover, so that we can plan and complete the necessary handover formalities accordingly.

Regards,
Alpha Elevators Team`,
};

/**
 * Generates verified, fact-checked project update message text from database attributes
 * using the 20 approved Alpha Elevators WhatsApp templates.
 */
// Stages eligible for automated Production Stage 1-6 interval messages:
// ONLY while the project is actively in Production in Progress (MANUFACTURING / PRODUCTION_IN_PROGRESS).
// Once moved to Readiness Payment (QUALITY_CHECK) or any later stage, NO Production stage messages are sent.
export const POST_PRODUCTION_PAYMENT_STAGES: string[] = [
  'MANUFACTURING',
  'PRODUCTION_IN_PROGRESS',
];

// Readiness Payment and every stage after it — Production Stage 1-6 messages must NEVER be sent in these stages
export const READINESS_AND_LATER_STAGES: string[] = [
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
];

export function generateProjectUpdateText(
  project: any,
  customer: any,
  customNote?: string,
  overrideTemplateKey?: string
): string {
  const status = project?.projectStatus || 'SITE_MEASUREMENT';

  // Determine corresponding template key
  let templateKey = overrideTemplateKey;
  if (!templateKey) {
    if (status === 'ENGINEERING') {
      templateKey = 'PRODUCTION_PAYMENT_RECEIVED';
    } else if (status === 'MANUFACTURING' || status === 'PRODUCTION_IN_PROGRESS') {
      const pStage = project?.productionStage || 1;
      if (pStage === 2) {
        templateKey = 'PRODUCTION_UPDATE_STAGE_2';
      } else if (pStage === 3) {
        templateKey = 'PRODUCTION_UPDATE_STAGE_3';
      } else if (pStage === 4) {
        templateKey = 'PRODUCTION_UPDATE_STAGE_4';
      } else if (pStage === 5) {
        templateKey = 'PRODUCTION_UPDATE_STAGE_5';
      } else if (pStage >= 6) {
        templateKey = 'PRODUCTION_UPDATE_STAGE_6';
      } else {
        templateKey = 'PRODUCTION_UPDATE_STAGE_1';
      }
    } else if (status === 'SITE_MEASUREMENT') {
      templateKey = 'SITE_VISIT_COMPLETED';
    } else {
      templateKey = STAGE_TEMPLATE_MAP[status] || 'SITE_VISIT_COMPLETED';
    }
  }

  let text = APPROVED_MILESTONE_TEMPLATES[templateKey] || APPROVED_MILESTONE_TEMPLATES.SITE_VISIT_COMPLETED;

  // Individual Vehicle transport format for Material in Transit / Material Dispatched templates
  if (
    project?.transportMode === 'INDIVIDUAL_VEHICLE' &&
    (templateKey === 'MATERIAL_IN_TRANSIT' || templateKey === 'MATERIAL_DISPATCHED_PM')
  ) {
    const vehicleNo = project?.vehicleNumber?.trim() || 'PENDING';
    const transporterName = project?.transporterName?.trim() || 'Transporter';
    const gstLine = project?.transporterGstNumber?.trim()
      ? `\nGST Number: ${project.transporterGstNumber.trim()}`
      : '';
    const panLine = project?.transporterPanNumber?.trim()
      ? `\nPAN Number: ${project.transporterPanNumber.trim()}`
      : '';

    if (templateKey === 'MATERIAL_IN_TRANSIT') {
      text =
        `Dear Sir/Madam,\n\n` +
        `Your elevator material is currently in transit via Individual Vehicle.\n` +
        `Vehicle Number: ${vehicleNo}\n` +
        `Transporter Name: ${transporterName}${gstLine}${panLine}\n` +
        `The consignment is on schedule. Our site team will contact you shortly to coordinate the site arrival and unloading.\n\n` +
        `Regards,\nAlpha Elevators Team`;
    } else {
      text =
        `Dear Sir/Madam,\n\n` +
        `Your elevator material has been dispatched through Individual Vehicle.\n` +
        `Vehicle Number: ${vehicleNo}\n` +
        `Transporter Name: ${transporterName}${gstLine}${panLine}\n` +
        `We will keep you updated on the delivery status.\n` +
        `Note: Kindly ensure proper space and access for safe unloading and material storage.\n\n` +
        `Regards,\nAlpha Elevators Team`;
    }
  }

  // Substitute interval days into production stage templates if interval is not 15 days
  const intervalDays = project?.whatsapp?.intervalDays || project?.updateFrequencyDays || 15;
  const intervalText =
    intervalDays <= 0.003
      ? 'within 2 minutes'
      : intervalDays <= 0.025
      ? 'within 30 minutes'
      : intervalDays < 0.1
      ? 'within 1 hour'
      : intervalDays >= 1.24 && intervalDays <= 1.26
      ? 'within 30 hours'
      : intervalDays === 1
      ? 'within 1 day'
      : `within ${intervalDays} days`;
  text = text.replace(/within (?:10|15) days/gi, intervalText);

  // Substitute [Date] placeholder
  if (text.includes('[Date]')) {
    const stageDatesAny = project?.stageDates as any;
    const siteVisitStage = stageDatesAny?.get ? stageDatesAny.get('SITE_MEASUREMENT') : stageDatesAny?.['SITE_MEASUREMENT'];
    const dateVal = siteVisitStage?.scheduleDate || siteVisitStage?.executedDate || project?.installationDate || new Date();
    const formattedDate = new Date(dateVal).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    text = text.replace(/\[Date\]/gi, formattedDate);
  }

  // Substitute [Time] placeholder
  if (text.includes('[Time]')) {
    text = text.replace(/\[Time\]/gi, '11:00 AM');
  }

  // Substitute [Tracking Number] placeholder
  if (text.includes('[Tracking Number]')) {
    const tracking = project?.vrlLrNumber || project?.trackingNumber || 'VRL-PENDING';
    text = text.replace(/\[Tracking Number\]/gi, tracking);
  }

  if (customNote && customNote.trim()) {
    const signOff = '\n\nRegards,\nAlpha Elevators Team';
    if (text.endsWith(signOff)) {
      text = text.slice(0, -signOff.length) + `\n\nNote: ${customNote.trim()}` + signOff;
    } else {
      text += `\n\nNote: ${customNote.trim()}`;
    }
  }

  return text;
}

/**
 * Core automation processor: checks and executes due WhatsApp updates
 * Features atomic job claiming, MongoDB job persistence, idempotency, and WATI provider integration.
 * Interval group messages are executed for any stages working after the Production Payment stage
 * in a 3-stage sequence:
 * - Interval 1: Production Update – Stage 1 Production & Fabrication
 * - Interval 2: Production Update – Stage 2 Finishing & Assembly
 * - Interval 3: Production Update – Stage 3 Final Inspection
 * After Stage 3, interval updates cease.
 */
export async function processDueWhatsAppUpdates(): Promise<{
  processed: number;
  sent: number;
  awaitingCapability: number;
  skipped: number;
  failed: number;
  details: any[];
}> {
  if (isJobRunning) {
    console.log('[Scheduler] Previous execution still active. Skipping concurrent cycle.');
    return { processed: 0, sent: 0, awaitingCapability: 0, skipped: 0, failed: 0, details: [] };
  }

  // Never claim or lock scheduled jobs when the WhatsApp Web Bot is disconnected (unless dryRun).
  // This prevents disconnected instances (e.g. local dev laptops or brief disconnects) from poisoning
  // MongoDB idempotency keys and blocking the connected production VPS from auto-sending.
  const initialBotStatus = whatsAppWebBot.getStatus();
  if (!config.wati.dryRun && !initialBotStatus.isConnected) {
    return { processed: 0, sent: 0, awaitingCapability: 0, skipped: 0, failed: 0, details: [] };
  }

  isJobRunning = true;
  const now = new Date();
  const results: any[] = [];
  let sentCount = 0;
  let awaitingCapabilityCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  try {
    // 1. Find candidate projects:
    // Production interval updates work across any active stages after Production Payment
    const dueProjects = await Project.find({
      $and: [
        { projectStatus: { $in: POST_PRODUCTION_PAYMENT_STAGES } },
        {
          $or: [
            { productionStage: { $in: [1, 2, 3, 4, 5, 6] } },
            { productionStage: { $exists: false } },
            { productionStage: null },
          ],
        },
        {
          $or: [
            { 'whatsapp.groupId': { $exists: true, $ne: '' } },
            { whatsappGroupId: { $exists: true, $ne: '' } },
            { 'whatsapp.inviteLink': { $exists: true, $ne: '' } },
          ],
        },
        {
          $or: [
            { 'whatsapp.updatesEnabled': true },
            { automationEnabled: true },
          ],
        },
        {
          $or: [
            { 'whatsapp.paused': false },
            { 'whatsapp.paused': { $exists: false } },
            { isPaused: false },
            { isPaused: { $exists: false } },
          ],
        },
        {
          $or: [
            { nextUpdateAt: { $lte: now } },
            { 'whatsapp.nextUpdateAt': { $lte: now } },
            { nextUpdateAt: { $exists: false } },
            { nextUpdateAt: null },
          ],
        },
      ],
    })
      .select('-drawingData -installationStages.images -installationStages.imageUrl')
      .populate('customerId', '-documents.data');

    console.log(`[Scheduler] Evaluated ${dueProjects.length} candidate projects due for WhatsApp update at ${now.toISOString()}`);

    for (const project of dueProjects) {
      // Never send Production stage messages once project has moved to Readiness Payment (QUALITY_CHECK) or any later stage,
      // or if Production in Progress / Readiness Payment is already marked executed
      const stageDatesAny = project.stageDates as any;
      const mfgExecuted = stageDatesAny?.get
        ? stageDatesAny.get('MANUFACTURING')?.executedDate
        : stageDatesAny?.['MANUFACTURING']?.executedDate;
      const qcExecuted = stageDatesAny?.get
        ? stageDatesAny.get('QUALITY_CHECK')?.executedDate
        : stageDatesAny?.['QUALITY_CHECK']?.executedDate;

      if (
        !POST_PRODUCTION_PAYMENT_STAGES.includes(project.projectStatus) ||
        READINESS_AND_LATER_STAGES.includes(project.projectStatus) ||
        mfgExecuted ||
        qcExecuted
      ) {
        if (project.nextUpdateAt || project.whatsapp?.nextUpdateAt) {
          project.nextUpdateAt = undefined;
          if (project.whatsapp) project.whatsapp.nextUpdateAt = undefined;
          await project.save().catch(() => {});
        }
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: 'Project is in Readiness Payment or a later stage — Production stage messages disabled',
        });
        continue;
      }

      const customer = project.customerId as any;
      const groupId = project.whatsapp?.groupId || project.whatsappGroupId || project.whatsapp?.inviteLink;
      const intervalDays = project.whatsapp?.intervalDays || project.updateFrequencyDays || 10;

      // Ensure customer exists and has opted in
      if (!customer || !customer.whatsappOptIn) {
        console.log(`[Scheduler] Skipping project ${project.projectId}: WhatsApp opt-in is FALSE or customer not found.`);
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: 'Customer WhatsApp opt-in disabled',
        });
        continue;
      }

      // Strict gate: never auto-send a Production Stage message to a customer group unless this project
      // is currently authorized & listed in Today's Actions — Scheduled WhatsApp Updates for today (IST)
      if (!isAuthorizedForTodayAutoGroupSend(project, 'PRODUCTION_STAGE', now)) {
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: 'Not scheduled in Today\'s Actions for today (IST) — automatic group delivery strictly gated',
        });
        continue;
      }

      // Check postpone date
      if (project.postponedUntil && project.postponedUntil > now) {
        console.log(`[Scheduler] Skipping project ${project.projectId}: Postponed until ${project.postponedUntil.toISOString()}`);
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: `Postponed until ${project.postponedUntil.toISOString()}`,
        });
        continue;
      }

      // Check pause reason
      if (project.whatsapp?.paused || project.pauseReason) {
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: project.pauseReason || 'Automation paused',
        });
        continue;
      }

      // Determine current production update stage (1, 2, 3, 4, 5, or 6)
      let currentStage = project.productionStage || 1;
      if (!project.productionStage || project.productionStage === 1) {
        const stage1Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_1`) },
            { messageText: new RegExp('fabrication and material processing', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage1Sent) {
          currentStage = 2;
        }
      }
      if (currentStage === 2) {
        const stage2Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_2`) },
            { messageText: new RegExp('brackets, guide rails|accessories and hardware', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage2Sent) {
          currentStage = 3;
        }
      }
      if (currentStage === 3) {
        const stage3Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_3`) },
            { messageText: new RegExp('door fabrication stage', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage3Sent) {
          currentStage = 4;
        }
      }
      if (currentStage === 4) {
        const stage4Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_4`) },
            { messageText: new RegExp('assembly stage', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage4Sent) {
          currentStage = 5;
        }
      }
      if (currentStage === 5) {
        const stage5Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_5`) },
            { messageText: new RegExp('finishing stage', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage5Sent) {
          currentStage = 6;
        }
      }
      if (currentStage === 6) {
        const stage6Sent = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          $or: [
            { idempotencyKey: new RegExp(`^${project.projectId}_prod_stage_6`) },
            { messageText: new RegExp('final inspection stage', 'i') },
          ],
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        });
        if (stage6Sent) {
          currentStage = 7;
        }
      }

      if (currentStage >= 7) {
        console.log(`[Scheduler] Project ${project.projectId}: All 6 production update stages completed. Clearing nextUpdateAt.`);
        project.productionStage = 7;
        project.nextUpdateAt = undefined;
        if (project.whatsapp) {
          project.whatsapp.nextUpdateAt = undefined;
        }
        await project.save();
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: 'All 6 production update stages completed',
        });
        continue;
      }

      const templateKey =
        currentStage === 1
          ? 'PRODUCTION_UPDATE_STAGE_1'
          : currentStage === 2
          ? 'PRODUCTION_UPDATE_STAGE_2'
          : currentStage === 3
          ? 'PRODUCTION_UPDATE_STAGE_3'
          : currentStage === 4
          ? 'PRODUCTION_UPDATE_STAGE_4'
          : currentStage === 5
          ? 'PRODUCTION_UPDATE_STAGE_5'
          : 'PRODUCTION_UPDATE_STAGE_6';

      // 2. Build atomic Idempotency Key per stage: `${projectId}_prod_stage_${currentStage}_interval${intervalDays}`
      const idempotencyKey = `${project.projectId}_prod_stage_${currentStage}_interval${intervalDays}`;

      // Check if already completed in WhatsAppMessageLog
      const existingSuccess = await WhatsAppMessageLog.findOne({
        idempotencyKey,
        status: { $in: ['SENT', 'DELIVERED', 'READ'] },
      });

      if (existingSuccess) {
        console.log(`[Scheduler] Idempotency protected: Project ${project.projectId} stage ${currentStage} already completed.`);
        skippedCount++;
        // Advance stage if stuck
        project.productionStage = currentStage + 1;
        if (project.productionStage >= 7) {
          project.nextUpdateAt = undefined;
          if (project.whatsapp) project.whatsapp.nextUpdateAt = undefined;
        } else {
          project.nextUpdateAt = calculateNextUpdateDate(intervalDays, now);
          if (project.whatsapp) project.whatsapp.nextUpdateAt = project.nextUpdateAt;
        }
        await project.save();
        results.push({
          projectId: project.projectId,
          status: 'IDEMPOTENT_SKIPPED',
          reason: `Stage ${currentStage} already sent successfully`,
        });
        continue;
      }

      // 3. Generate Fact-Checked Message Text for this specific stage
      const messageContent = generateProjectUpdateText(project, customer, undefined, templateKey);

      // Verify bot is still connected before claiming the atomic job lock
      const botStatus = whatsAppWebBot.getStatus();
      if (!config.wati.dryRun && !botStatus.isConnected) {
        console.warn(`[Scheduler] Skipping ${project.projectId} without locking idempotency key: WhatsApp Web Bot is disconnected (${botStatus.status}).`);
        skippedCount++;
        results.push({
          projectId: project.projectId,
          status: 'SKIPPED',
          reason: 'WhatsApp Web Bot disconnected — deferred for connected instance',
        });
        continue;
      }

      // 4. Atomic Job Claiming via WhatsAppMessageLog (reclaims previous AWAITING_PROVIDER_CAPABILITY / FAILED / stale SENDING logs)
      const { startOfTodayIST } = getISTDayRanges(now);
      const inviteTargetPreCheck = project.whatsapp?.inviteLink || groupId!;
      const groupCandidates = Array.from(
        new Set([groupId, inviteTargetPreCheck].filter((v): v is string => Boolean(v && String(v).trim())))
      );
      if (groupCandidates.length > 0) {
        const alreadySentSameGroupToday = await WhatsAppMessageLog.findOne({
          groupId: { $in: groupCandidates },
          messageText: messageContent,
          status: { $in: ['SENT', 'DELIVERED', 'READ', 'SENDING'] },
          createdAt: { $gte: startOfTodayIST },
        }).lean();

        if (alreadySentSameGroupToday) {
          console.log(`[Scheduler] Same-group daily dedupe skipped ${project.projectId} (${templateKey})`);
          skippedCount++;
          continue;
        }
      }

      const STALE_SENDING_MS = 5 * 60 * 1000; // 5 minutes
      const FAILED_RETRY_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes cooldown before retrying a failed send
      const MAX_FAILED_ATTEMPTS = 3;
      let messageLog: any = null;
      try {
        messageLog = await WhatsAppMessageLog.create({
          projectId: project._id,
          groupId: groupId!,
          messageText: messageContent,
          messageType: 'text',
          scheduledAt: now,
          attemptedAt: now,
          status: 'SENDING',
          attemptCount: 1,
          idempotencyKey,
          isDryRun: config.wati.dryRun,
        });
      } catch (err: any) {
        if (err.code === 11000) {
          const existingLog = await WhatsAppMessageLog.findOne({ idempotencyKey });
          if (existingLog) {
            if (['SENT', 'DELIVERED', 'READ'].includes(existingLog.status)) {
              console.log(`[Scheduler] Stage ${currentStage} for ${project.projectId} already sent (key: ${idempotencyKey}).`);
              skippedCount++;
              continue;
            }
            const lastAttemptMs = existingLog.attemptedAt ? new Date(existingLog.attemptedAt).getTime() : 0;
            const elapsedMs = now.getTime() - lastAttemptMs;
            const canReclaim =
              existingLog.status === 'AWAITING_PROVIDER_CAPABILITY' ||
              (existingLog.status === 'FAILED' &&
                elapsedMs >= FAILED_RETRY_COOLDOWN_MS &&
                (existingLog.attemptCount || 0) < MAX_FAILED_ATTEMPTS) ||
              (existingLog.status === 'SENDING' && elapsedMs >= STALE_SENDING_MS);

            if (canReclaim) {
              messageLog = await WhatsAppMessageLog.findOneAndUpdate(
                {
                  _id: existingLog._id,
                  status: existingLog.status,
                  attemptedAt: existingLog.attemptedAt,
                },
                {
                  $set: {
                    groupId: groupId!,
                    messageText: messageContent,
                    attemptedAt: now,
                    status: 'SENDING',
                    lastError: undefined,
                    isDryRun: config.wati.dryRun,
                  },
                  $inc: { attemptCount: 1 },
                },
                { new: true }
              );
            }
          }

          if (!messageLog) {
            console.log(`[Scheduler] Job collision/cooldown skipped for ${project.projectId} (idempotency key: ${idempotencyKey})`);
            skippedCount++;
            continue;
          }
          console.log(`[Scheduler] Reclaimed previous non-sent job for ${project.projectId} (key: ${idempotencyKey}, attempt #${messageLog.attemptCount})`);
        } else {
          throw err;
        }
      }

      // Also create WhatsAppMessage record for backward-compatibility with UI stream
      const legacyMessageDoc = await WhatsAppMessage.create({
        projectId: project._id,
        projectCode: project.projectId,
        customerId: customer._id,
        customerName: customer.fullName,
        groupId: groupId!,
        templateName: templateKey,
        messageType: 'text',
        recipientType: 'group',
        direction: 'OUTGOING',
        messageContent,
        status: 'SENDING',
        isAutomated: true,
        idempotencyKey,
      });

      // 5. Dispatch directly inside group via WhatsApp Web Bot (Use Bot for group interval messages, do not use WATI)
      const inviteTarget = project.whatsapp?.inviteLink || groupId!;

      let anySuccess = false;
      let lastMsgId = '';
      let sendResult: any = null;

      if (config.wati.dryRun) {
        anySuccess = true;
        lastMsgId = `DRY_SCHED_${Date.now()}`;
        sendResult = { success: true, messageId: lastMsgId };
      } else if (botStatus.isConnected) {
        console.log(`[Scheduler] Dispatching automated inside-group update (Stage ${currentStage}) for ${project.projectId} via Web Bot`);
        sendResult = await whatsAppWebBot.sendMessageToGroup(inviteTarget, messageContent);
        if (sendResult.success) {
          anySuccess = true;
          lastMsgId = sendResult.messageId || `BOT_${Date.now()}`;
        }
      } else {
        // WhatsApp Web Bot is disconnected. Do NOT invoke WATI for group interval messages.
        console.warn(`[Scheduler] WhatsApp Web Bot not connected for group ${groupId}. Bot status: ${botStatus.status}. Retaining job in AWAITING_PROVIDER_CAPABILITY.`);
        sendResult = {
          success: false,
          status: 'AWAITING_PROVIDER_CAPABILITY',
          error: 'WhatsApp Web Bot is disconnected. Scan the QR code in WhatsApp settings to enable automated group updates.',
        };
      }

      if (anySuccess) {
        sentCount++;
        messageLog.status = 'SENT';
        messageLog.sentAt = new Date();
        messageLog.providerMessageId = lastMsgId || `BOT_${Date.now()}`;
        messageLog.lastError = undefined;
        await messageLog.save();

        legacyMessageDoc.status = 'SENT';
        legacyMessageDoc.metaMessageId = lastMsgId || `BOT_${Date.now()}`;
        legacyMessageDoc.sentAt = new Date();
        await legacyMessageDoc.save();

        // Advance to next production update stage
        const nextStage = currentStage + 1;
        project.productionStage = nextStage;
        project.lastUpdateAt = new Date();
        project.postponedUntil = undefined;

        if (nextStage >= 7) {
          // All 6 stages completed: clear nextUpdateAt so no further interval messages occur!
          project.nextUpdateAt = undefined;
          if (project.whatsapp) {
            project.whatsapp.lastUpdateAt = project.lastUpdateAt;
            project.whatsapp.nextUpdateAt = undefined;
          }
          console.log(`[Scheduler] Project ${project.projectId}: Finished final production stage (Stage 6). Stopped interval updates.`);

          // Trigger Readiness Payment reminder workflow in odd-day format (Day 1 sent, Day 3 next...)
          try {
            await handleSixStageProductionCompletedWorkflow(project);
          } catch (rErr: any) {
            console.error('[Scheduler] Error triggering readiness payment workflow:', rErr);
          }
        } else {
          // Advance nextUpdateAt by configured interval for next stage
          project.nextUpdateAt = calculateNextUpdateDate(intervalDays, now);
          if (project.whatsapp) {
            project.whatsapp.lastUpdateAt = project.lastUpdateAt;
            project.whatsapp.nextUpdateAt = project.nextUpdateAt;
          }
          console.log(`[Scheduler] Project ${project.projectId}: Stage ${currentStage} sent. Stage ${nextStage} scheduled for ${project.nextUpdateAt.toISOString()}`);
        }
        await project.save();

        // Update WhatsAppChannel
        await WhatsAppChannel.findOneAndUpdate(
          { whatsappGroupId: groupId },
          { lastUpdateDate: new Date(), nextUpdateDate: project.nextUpdateAt }
        );

        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'WHATSAPP_SENT',
          description: `Automated WhatsApp update sent to group (${groupId}) for Production Update Stage ${currentStage}`,
          metadata: {
            providerMessageId: sendResult.messageId,
            productionStage: currentStage,
            nextProductionStage: nextStage <= 6 ? nextStage : 'COMPLETED',
            intervalDays,
          },
        });

        results.push({
          projectId: project.projectId,
          status: 'SENT',
          messageId: sendResult.messageId,
          stage: currentStage,
        });
      } else if (sendResult.status === 'AWAITING_PROVIDER_CAPABILITY') {
        // As per Section 8:
        // Keep scheduled jobs in awaiting-provider-capability state and appear in the CRM for review.
        // Do NOT mark them as sent, and DO NOT advance nextUpdateAt.
        awaitingCapabilityCount++;
        messageLog.status = 'AWAITING_PROVIDER_CAPABILITY';
        messageLog.lastError = sendResult.error;
        await messageLog.save();

        legacyMessageDoc.status = 'FAILED';
        legacyMessageDoc.errorMessage = sendResult.error;
        await legacyMessageDoc.save();

        console.log(`[Scheduler] Project ${project.projectId}: Saved update in AWAITING_PROVIDER_CAPABILITY state.`);

        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'STATUS_CHANGE',
          description: `Scheduled WhatsApp update logged in AWAITING_PROVIDER_CAPABILITY state: ${sendResult.error}`,
          metadata: { error: sendResult.error },
        });

        results.push({
          projectId: project.projectId,
          status: 'AWAITING_PROVIDER_CAPABILITY',
          error: sendResult.error,
        });
      } else {
        // Transient or fatal error: Handle exponential retry
        failedCount++;
        messageLog.status = 'FAILED';
        messageLog.lastError = sendResult.error;
        messageLog.attemptCount += 1;
        await messageLog.save();

        legacyMessageDoc.status = 'FAILED';
        legacyMessageDoc.errorMessage = sendResult.error;
        await legacyMessageDoc.save();

        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'WHATSAPP_FAILED',
          description: `Failed to dispatch WhatsApp group update: ${sendResult.error}`,
          metadata: { error: sendResult.error },
        });

        results.push({
          projectId: project.projectId,
          status: 'FAILED',
          error: sendResult.error,
        });
      }
    }
  } catch (err: any) {
    console.error('[Scheduler] Fatal error during update check:', err);
  } finally {
    isJobRunning = false;
  }

  return {
    processed: results.length,
    sent: sentCount,
    awaitingCapability: awaitingCapabilityCount,
    skipped: skippedCount,
    failed: failedCount,
    details: results,
  };
}

/**
 * Dispatches "Schedule Site Visit" WhatsApp reminder EXCLUSIVELY to Yourself
 * (the connected WhatsApp Bot's own "Message yourself" self-chat).
 * Never sends this alert to Admin, CRM, Technical Manager, or any other user's phone number.
 */
export async function dispatchSiteVisitWhatsAppReminders(
  projectId: any,
  paidAmount?: number,
  reason: string = 'ADVANCE_RECORDED'
): Promise<{ success: boolean; sentCount: number; errors: string[] }> {
  const errors: string[] = [];
  let sentCount = 0;

  try {
    const project = await Project.findById(projectId).populate('customerId');
    if (!project) {
      return { success: false, sentCount: 0, errors: ['Project not found'] };
    }

    const customer = project.customerId as any;
    const customerName = customer?.fullName || 'Valued Client';
    const customerPhone = customer?.phoneNumber || 'N/A';
    const customerLocation = customer?.city || customer?.address || 'Site Address';
    const amtStr = (paidAmount || project.totalPaid || 0).toLocaleString('en-IN');

    const botStatus = whatsAppWebBot.getStatus();
    if (!botStatus.isConnected) {
      const errMsg = 'WhatsApp Web Bot is not connected (self-only Site Visit reminder skipped).';
      console.warn(`[SiteVisitReminder] ${errMsg}`);
      return { success: false, sentCount: 0, errors: [errMsg] };
    }

    const liveBotPhone = botStatus.botPhoneNumber
      ? normalizeWhatsAppPhone(botStatus.botPhoneNumber)
      : 'SELF';

    const siteVisitMsg =
      `🔔 *Action Required: Schedule Site Visit (Self Reminder)* 🔔\n\n` +
      `Dear Team / Admin (Yourself),\n` +
      `Advance payment has been officially recorded for Project *${project.projectName}* (${project.projectId})!\n\n` +
      `*Project & Customer Summary:*\n` +
      `• *Customer Name:* ${customerName}\n` +
      `• *Customer Phone:* ${customerPhone}\n` +
      `• *Location:* ${customerLocation}\n` +
      `• *Advance Received:* ₹${amtStr}\n` +
      `• *Current Stage:* Advance Payment Received ✅\n\n` +
      `👉 *Next Step Required:*\n` +
      `Please contact the customer and schedule the date & time for the *Site Visit (PM)* measurement on the Alpha Elevators CRM timeline.\n\n` +
      `Thank you,\nAlpha Elevators CRM`;

    const now = new Date();
    console.log(`[SiteVisitReminder] Dispatching self-only WhatsApp reminder for ${project.projectName} (${project.projectId}) via sendSelfMessage`);

    try {
      const res = await whatsAppWebBot.sendSelfMessage(siteVisitMsg);
      if (res.success) {
        sentCount = 1;
        console.log(`[SiteVisitReminder] Self-only WhatsApp reminder sent to Yourself (+${liveBotPhone}) via Web Bot`);

        try {
          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: `SELF_${liveBotPhone}`,
            recipientPhone: liveBotPhone,
            recipientName: 'Yourself (WhatsApp Bot)',
            messageText: `[SITE VISIT REMINDER SELF-ONLY (${reason})]:\n${siteVisitMsg}`,
            messageType: 'text',
            scheduledAt: now,
            attemptedAt: now,
            sentAt: now,
            providerMessageId: res.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });
        } catch (logErr: any) {
          console.warn('[SiteVisitReminder] Failed to create message log:', logErr.message);
        }

        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'WHATSAPP_SENT',
          description: `Site visit scheduling reminder WhatsApp alert dispatched to Yourself (Connected Bot Self-Chat only).`,
        });
      } else {
        console.warn(`[SiteVisitReminder] Web Bot sendSelfMessage failed: ${res.error}`);
        errors.push(`WebBot Self: ${res.error}`);
      }
    } catch (botErr: any) {
      console.error(`[SiteVisitReminder] Web Bot sendSelfMessage exception:`, botErr.message);
      errors.push(`WebBot Self Exception: ${botErr.message}`);
    }

    return { success: sentCount > 0, sentCount, errors };
  } catch (err: any) {
    console.error('[SiteVisitReminder] Error dispatching site visit reminders:', err);
    return { success: false, sentCount: 0, errors: [err.message] };
  }
}

/**
 * Triggers initial reminder for CRM and Admin users when Advance Payment Received is marked executed,
 * creating in-app reminders AND dispatching 1-to-1 WhatsApp alert messages to CRM, Admin,
 * and the connected WhatsApp bot number.
 */
export async function triggerAdvancePaymentReminderForCRMAndAdmin(projectId: any, paidAmount?: number): Promise<void> {
  try {
    const project = await Project.findById(projectId).populate('customerId');
    if (!project) return;

    const customer = project.customerId as any;
    const customerName = customer?.fullName || 'Valued Client';
    const customerPhone = customer?.phoneNumber || 'N/A';
    const amtStr = (paidAmount || project.totalPaid || 0).toLocaleString('en-IN');

    // Notify all active CRM, Admin, and Technical Manager (Kishore) team members
    const notifyUsers = await User.find({
      role: { $in: ['CRM', 'ADMIN', 'TECHNICAL_MANAGER'] },
      isActive: { $ne: false },
    });

    const now = new Date();

    for (const user of notifyUsers) {
      // 1. In-App CRM & Admin Reminder
      const existing = await Reminder.findOne({
        userId: user._id,
        relatedProjectId: project._id,
        status: 'PENDING',
        title: { $regex: /Schedule Site Visit/i },
      });

      if (!existing) {
        await Reminder.create({
          userId: user._id,
          title: `Schedule Site Visit - ${project.projectName}`,
          notes: `Advance payment has been received (₹${amtStr}) for ${project.projectName} (${project.projectId}). Please schedule the Site Visit (PM) date & time with customer ${customerName} (+${customerPhone}).`,
          dueAt: now,
          relatedProjectId: project._id,
          status: 'PENDING',
        });
        console.log(`[SiteVisitReminder] In-app reminder created for ${user.role} ${user.name}`);
      }
    }

    // 2. Dispatch 1-to-1 WhatsApp alert to CRM, Admin, AND the Connected Bot Number
    await dispatchSiteVisitWhatsAppReminders(project._id, paidAmount, 'ADVANCE_RECORDED');
  } catch (err: any) {
    console.error('[SiteVisitReminder] Error triggering advance payment reminder for CRM & Admin:', err);
  }
}

/**
 * Backward compatibility alias for triggerAdvancePaymentReminderForCRM
 */
export async function triggerAdvancePaymentReminderForCRM(projectId: any): Promise<void> {
  await triggerAdvancePaymentReminderForCRMAndAdmin(projectId);
}

/**
 * Sends the Customer Concern Escalation Matrix image directly to the project WhatsApp group
 */
export async function sendEscalationMatrixToProjectGroup(projectId: any): Promise<boolean> {
  try {
    const project = await Project.findById(projectId).populate('customerId');
    if (!project) return false;
    if (project.escalationMatrixSent) {
      console.log(`[EscalationMatrix] Already dispatched for project ${project.projectId}, skipping.`);
      return true;
    }

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) {
      console.warn(`[EscalationMatrix] No WhatsApp group target configured for ${project.projectId}`);
      return false;
    }

    const customer = project.customerId as any;
    const customerName = customer?.fullName || 'Valued Client';

    // Locate the Customer Concern Escalation Matrix image across all standard locations
    const candidatePaths = [
      path.resolve(__dirname, '../../../src/assets/escalation_matrix.jpg'),
      path.resolve(__dirname, '../../assets/escalation_matrix.jpg'),
      path.resolve(__dirname, '../../../uploads/assets/escalation_matrix.jpg'),
      path.resolve(process.cwd(), 'src/assets/escalation_matrix.jpg'),
      path.resolve(process.cwd(), 'backend/src/assets/escalation_matrix.jpg'),
      path.resolve(process.cwd(), 'uploads/assets/escalation_matrix.jpg'),
      path.resolve(process.cwd(), 'backend/uploads/assets/escalation_matrix.jpg'),
    ];

    let imagePath: string | null = null;
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        imagePath = p;
        break;
      }
    }

    if (!imagePath) {
      console.error('[EscalationMatrix] Escalation matrix image file not found in any candidate path.');
      return false;
    }

    const matrixCaption =
      `Alpha Elevators - Customer Concern Escalation Matrix 📞\n\n` +
      `Dear Sir/Madam,\n\n` +
      `Thank you for your advance payment confirmation. For your complete peace of mind and transparent project execution, please find our official Customer Concern Escalation Matrix attached above.\n\n` +
      `* Step 1 (Customer Relationship Manager): Dimple Sharma (+91 93848 20044 | crm@alphaelevators.in) - TAT: Within 24 Hours\n` +
      `* Step 2 (Technical Incharge): Sundram (+91 80560 41386 | sundaram@alphaelevators.in) - TAT: Within 24-48 Hours\n` +
      `* Step 3 (Technical Manager): Kishore (+91 93848 20214 | kishore@alphaelevators.in) - TAT: Within 48 Hours\n` +
      `* Step 4 (Operational Head): Abeal (+91 93848 20499 | abeal@alphaelevators.in) - TAT: Within 48 Hours\n\n` +
      `Kindly follow the escalation process step by step to ensure timely resolution of your concern.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    const botStatus = whatsAppWebBot.getStatus();
    const matrixLogText = `[CUSTOMER CONCERN ESCALATION MATRIX DISPATCHED]:\n${matrixCaption}`;
    const groupIdForLog = project.whatsapp?.groupId || project.whatsappGroupId || inviteTarget;

    // Atomically claim one-time Escalation Matrix dispatch slot BEFORE sending
    const claim = await claimDailyAutomatedGroupSend({
      projectId: project._id,
      projectCode: project.projectId,
      groupId: groupIdForLog,
      inviteTarget,
      templateName: 'ESCALATION_MATRIX',
      messageText: matrixLogText,
      messageType: 'image',
      customIdempotencyKey: `${project.projectId}_ESCALATION_MATRIX_ONCE`,
    });

    if (!claim.claimed) {
      console.log(`[EscalationMatrix] Skipping ${project.projectId}: ${claim.reason}`);
      return false;
    }

    let sentSuccess = false;
    let messageId: string | undefined;
    let lastError: string | undefined;

    if (botStatus.isConnected) {
      console.log(`[EscalationMatrix] Dispatching Escalation Matrix image to group ${inviteTarget} via WhatsApp Web Bot...`);
      const botRes = await whatsAppWebBot.sendDocumentToGroup(
        inviteTarget,
        imagePath,
        'Customer-Concern-Escalation-Matrix.jpg',
        matrixCaption
      );
      if (botRes.success) {
        sentSuccess = true;
        messageId = botRes.messageId;
      } else {
        lastError = botRes.error;
        console.warn('[EscalationMatrix] Bot dispatch notice:', botRes.error);
      }
    }

    // Fallback to WATI group message if Web Bot not connected or failed
    if (!sentSuccess) {
      try {
        console.log(`[EscalationMatrix] Dispatching Escalation Matrix notification to group via WATI...`);
        const watiRes = await watiService.sendGroupText({
          target: inviteTarget,
          targetType: 'GROUP',
          text: matrixCaption,
        });
        if (watiRes.success) {
          sentSuccess = true;
          messageId = watiRes.messageId;
        } else {
          lastError = watiRes.error || lastError;
        }
      } catch (wErr: any) {
        lastError = wErr.message;
        console.error('[EscalationMatrix] WATI group dispatch error:', wErr.message);
      }
    }

    if (sentSuccess) {
      project.escalationMatrixSent = true;
      project.escalationMatrixSentAt = new Date();
      await project.save();

      if (claim.logDoc) {
        claim.logDoc.status = 'SENT';
        claim.logDoc.sentAt = new Date();
        claim.logDoc.providerMessageId = messageId;
        claim.logDoc.lastError = undefined;
        await claim.logDoc.save();
      }

      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'WHATSAPP_SENT',
        description: `Customer Concern Escalation Matrix image dispatched automatically to WhatsApp group (${project.whatsappGroupName || inviteTarget})`,
      });

      console.log(`[EscalationMatrix] Successfully posted Customer Concern Escalation Matrix for project ${project.projectId}`);

      // Immediately follow with "Customer Project Journey" message
      try {
        const trackingNumber =
          project.transportMode === 'INDIVIDUAL_VEHICLE' && project.vehicleNumber
            ? `${project.vehicleNumber}${project.transporterName ? ` (${project.transporterName})` : ''}`
            : project.trackingNumber || project.vrlLrNumber || '[Tracking Number]';

        const journeyText =
          `Alpha Elevators – Customer Project Journey\n` +
          `1. Advance Payment Received\n` +
          `Starting Point\n` +
          `Once the advance payment is received, we will initiate the elevator project process.\n\n` +
          `2. Site Visit\n` +
          `Duration: Within 2–4 Days\n\n` +
          `Our technical team will schedule a site visit, inspect the location and complete the required measurements within 2–4 days.\n\n` +
          `3. Site Visit Report\n` +
          `Duration: On the Same Day of the Site Visit\n\n` +
          `Once the site visit is completed, we will prepare and share the site visit report with you on the same day.\n\n` +
          `4. Drawing & Cabin Design Preparation\n` +
          `Duration: Within 4 Days from the Site Visit Report\n\n` +
          `Based on the site visit report and measurements, our team will prepare the elevator drawing and cabin design within 4 days.\n\n` +
          `5. Drawing & Cabin Design Approval\n` +
          `Duration: Customer Approval Required Within 2 Days of Receiving the Drawings\n\n` +
          `Once the drawings and cabin design are ready, we will share them with you for review and approval. Kindly review and confirm your approval within 2 days so that we can proceed with the next stage without delay.\n\n` +
          `6. Production Payment\n` +
          `Duration: Expected Within 3 Days from the Drawing Approval Date\n\n` +
          `Kindly release the production payment within 3 days of drawing approval to initiate the production process.\n` +
          `Once the production payment is received, we will proceed with the production process accordingly.\n` +
          `Production & Installation Timeline: Approximately 120 days from the date of production payment and drawing approval.\n\n` +
          `7. Production\n` +
          `Duration: Approximately 90 Days\n` +
          `The production process will be carried out in stages:\n` +
          `We will update you on each stage once it is completed. Production progress updates will be shared approximately every 15 days.\n\n` +
          `8. Readiness Payment\n` +
          `Once your elevator is ready for dispatch, we will inform you and request the readiness payment to proceed with the material dispatch process.\n` +
          `Kindly complete the payment at the earliest to avoid any delay in dispatch.\n\n` +
          `9. Material Ready to Dispatch & In transit \n` +
          `Duration: Delivery Within 7 Days from Dispatch\n\n` +
          `Once the readiness payment is received, your elevator material will be dispatched through Partner Logistics Team\n\n` +
          `Partner Logistics  Team Tracking No.: ${trackingNumber}\n` +
          `You can use the tracking number to track the material movement.\n` +
          `We will keep you updated on the delivery status.\n` +
          `Note: Kindly ensure proper Covered space and access for safe unloading and material storage.\n` +
          `Note: Additional Warehouse Charges would Imply if you want us to Store the Material Incase there is no sufficient Covered Storage space at your site.\n\n` +
          `10. Pre-Installation Site Inspection\n` +
          `Duration: During Material Transit\n\n` +
          `While the elevator material is in transit, our technical team will simultaneously visit your site for a pre-installation inspection to verify site readiness and installation requirements.\n\n` +
          `11. Customer Scope of Work & Balance Payment \n\n` +
          `Complete all Civil, Electrical, Carpentry , Other Required Site Works before Material Delivery \n\n\n` +
          `12. Material Delivered\n\n` +
          `Your elevator material will be delivered to your site.\n\n` +
          `Kindly ensure that the site is ready and accessible for safe material unloading and storage.\n\n` +
          `12. Installation - Start \n` +
          `Duration: Within 25–30 Days from Material Delivery\n\n` +
          `Once the material is delivered to your site, our installation team will arrive and commence the installation work with in 25-30 days.\n` +
          `During the installation period, we will keep you updated on the work progress through regular notifications.\n\n` +
          `13. Final Handover.\n\n` +
          `Duration:  ( Subject to Site Readiness ) We will Completed within 25-30 days from Installation Start date\n` +
          `Once the installation is completed, we will carry out the final checks and complete the necessary handover formalities.\n\n` +
          `Project Completed!\n` +
          `Thank you for choosing Alpha Elevators.\n\n` +
          `Regards,\nAlpha Elevators Team`;

        // Small pause between messages so WhatsApp group receives them in order
        await new Promise((resolve) => setTimeout(resolve, 2000));

        let journeySentSuccess = false;
        let journeyMessageId: string | undefined;

        if (botStatus.isConnected) {
          console.log(`[EscalationMatrix] Dispatching Customer Project Journey message to group ${inviteTarget} via WhatsApp Web Bot...`);
          const journeyBotRes = await whatsAppWebBot.sendMessageToGroup(inviteTarget, journeyText);
          if (journeyBotRes.success) {
            journeySentSuccess = true;
            journeyMessageId = journeyBotRes.messageId;
          } else {
            console.warn('[EscalationMatrix] Bot journey dispatch notice:', journeyBotRes.error);
          }
        }

        if (!journeySentSuccess) {
          try {
            console.log(`[EscalationMatrix] Dispatching Customer Project Journey message to group via WATI...`);
            const watiJourneyRes = await watiService.sendGroupText({
              target: inviteTarget,
              targetType: 'GROUP',
              text: journeyText,
            });
            if (watiJourneyRes.success) {
              journeySentSuccess = true;
              journeyMessageId = watiJourneyRes.messageId;
            }
          } catch (jErr: any) {
            console.error('[EscalationMatrix] WATI group journey dispatch error:', jErr.message);
          }
        }

        if (journeySentSuccess) {
          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
            messageText: journeyText,
            messageType: 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: new Date(),
            providerMessageId: journeyMessageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });

          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Customer Project Journey message dispatched automatically to WhatsApp group (${project.whatsappGroupName || inviteTarget})`,
          });

          console.log(`[EscalationMatrix] Successfully posted Customer Project Journey for project ${project.projectId}`);
        }
      } catch (journeyErr: any) {
        console.error('[EscalationMatrix] Error sending Customer Project Journey message:', journeyErr.message);
      }

      return true;
    }

    if (claim.logDoc) {
      claim.logDoc.status = 'FAILED';
      claim.logDoc.lastError = lastError || 'Failed to dispatch Escalation Matrix';
      await claim.logDoc.save().catch(() => {});
    }

    return false;
  } catch (err: any) {
    console.error('[EscalationMatrix] Error sending escalation matrix:', err);
    return false;
  }
}

/**
 * Schedules Escalation Matrix dispatch 30 minutes after advance payment is recorded
 */
export async function scheduleEscalationMatrixDispatch(project: any): Promise<void> {
  try {
    const scheduledAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes from now
    project.escalationMatrixScheduledAt = scheduledAt;
    project.escalationMatrixSent = false;
    await project.save();

    console.log(`[EscalationMatrix] Scheduled 30-minute escalation matrix auto-dispatch for ${project.projectId} at ${scheduledAt.toISOString()}`);

    // Set in-process timeout for exact 30-minute execution
    setTimeout(async () => {
      try {
        await sendEscalationMatrixToProjectGroup(project._id);
      } catch (tErr: any) {
        console.error('[EscalationMatrix] Timer execution error:', tErr.message);
      }
    }, 30 * 60 * 1000);
  } catch (err: any) {
    console.error('[EscalationMatrix] Error scheduling escalation matrix:', err);
  }
}

/**
 * Background processor that sends any due escalation matrices (checked every 15 minutes)
 */
export async function processDueEscalationMatrixUpdates(): Promise<void> {
  if (isEscalationMatrixJobRunning) {
    return;
  }
  if (!whatsAppWebBot.getStatus().isConnected) return;

  isEscalationMatrixJobRunning = true;
  try {
    const now = new Date();
    const dueProjects = await Project.find({
      escalationMatrixScheduledAt: { $lte: now },
      escalationMatrixSent: { $ne: true },
      projectStatus: { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] },
    });

    for (const project of dueProjects) {
      if (!isAuthorizedForTodayAutoGroupSend(project, 'ESCALATION_MATRIX', now)) {
        continue;
      }
      await sendEscalationMatrixToProjectGroup(project._id);
    }
  } catch (err: any) {
    console.error('[EscalationMatrix] Error in processDueEscalationMatrixUpdates:', err);
  } finally {
    isEscalationMatrixJobRunning = false;
  }
}

/**
 * Handles the Drawing and Cabin Approved milestone workflow:
 * 1. Dispatches Message 1 (Review & Approve reminder) to WhatsApp Group
 * 2. Dispatches Message 2 (Kindly release production payment with [X] days delivery timeline) to WhatsApp Group
 * 3. Schedules Message 3 (Production payment release reminder with [X] days) to WhatsApp Group for 2 days later
 */
export async function handleDrawingAndCabinApprovedWorkflow(
  projectOrId: any,
  productionTimelineDays: number = 60,
  userId?: any,
  userName?: string,
  actorUser?: any
): Promise<{ success: boolean; message1Id?: string; message2Id?: string; error?: string }> {
  try {
    const project = typeof projectOrId === 'string' || projectOrId._bsontype
      ? await Project.findById(projectOrId)
      : projectOrId;

    if (!project) {
      return { success: false, error: 'Project not found' };
    }

    const days = Number(productionTimelineDays) > 0 ? Number(productionTimelineDays) : (project.productionTimelineDays || 60);
    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;

    const msg1Text =
      `Dear Sir/Madam,\n\n` +
      `This is a gentle reminder to kindly review and approves the elevator drawing and cabin design shared with you, so that we can proceed with the next stage without delay.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    const msg2Text =
      `Dear Sir/Madam,\n\n` +
      `Kindly release the production payment to initiate the production process. Please note that the production timeline is approximately ${days} days from the date of payment and approval.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    let message1Id: string | undefined;
    let message2Id: string | undefined;

    // Send immediately to WhatsApp Group via Web Bot (uses Kishore's personal bot when Kishore triggers)
    if (inviteTarget) {
      const activeBot = getWhatsAppBotForUser(actorUser);
      const botStatus = activeBot.getStatus();
      if (botStatus.isConnected) {
        // Message 1
        console.log(`[DrawingApproval] Sending Message 1 to group for ${project.projectId} via ${activeBot.getLabel()}`);
        const res1 = await activeBot.sendMessageToGroup(inviteTarget, msg1Text);
        if (res1.success) {
          message1Id = res1.messageId;
          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
            messageText: msg1Text,
            messageType: 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: new Date(),
            providerMessageId: res1.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });

          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Drawing & cabin review reminder dispatched to WhatsApp group via ${activeBot.getLabel()}`,
            userId,
            userName,
          });
        }

        // Delay 1.5 seconds so messages arrive in natural sequence
        await new Promise((resolve) => setTimeout(resolve, 1500));

        // Message 2
        console.log(`[DrawingApproval] Sending Message 2 to group for ${project.projectId} (${days} days timeline) via ${activeBot.getLabel()}`);
        const res2 = await activeBot.sendMessageToGroup(inviteTarget, msg2Text);
        if (res2.success) {
          message2Id = res2.messageId;
          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
            messageText: msg2Text,
            messageType: 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: new Date(),
            providerMessageId: res2.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });

          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Production payment release notice (${days} days delivery timeline) dispatched to WhatsApp group`,
            userId,
            userName,
          });
        }
      } else {
        console.warn(`[DrawingApproval] WhatsApp Web Bot not connected. Logged pending status.`);
      }
    }

    // Day 1 has now been sent!
    // Stop any Drawing & Cabin Approval reminders since drawing is now approved
    const now = new Date();
    const nextOddDayDue = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.drawingApprovalReminderStopped = true;
    project.drawingApprovalReminderNextDueAt = undefined;
    project.productionTimelineDays = days;
    project.productionPaymentReminderCount = 1; // Day 1 completed
    project.productionPaymentReminderLastSentAt = now;
    project.productionPaymentReminderNextDueAt = nextOddDayDue;
    project.productionPaymentReminderScheduledAt = nextOddDayDue;
    project.productionPaymentReminderSent = false;
    project.productionPaymentReminderStopped = false;
    await project.save();

    console.log(`[DrawingApproval] Day 1 Production Payment reminder sent. Scheduled Day 3 reminder for ${project.projectId} at ${nextOddDayDue.toISOString()}`);
    return { success: true, message1Id, message2Id };
  } catch (err: any) {
    console.error('[DrawingApproval] Error handling Drawing & Cabin Approval workflow:', err);
    return { success: false, error: err.message };
  }
}

/**
 * Sends odd-day follow-up reminder for Drawing & Cabin Design Approval to the project WhatsApp group
 * (Day 1 drawing shared, Day 2 neglected, Day 3 reminder sent, Day 4 neglected, Day 5 reminder sent...)
 */
export async function sendDrawingApprovalOddDayReminder(projectId: any): Promise<boolean> {
  try {
    const project = await Project.findById(projectId).populate('customerId', 'fullName whatsappOptIn');
    if (!project) return false;

    if (project.drawingApprovalReminderStopped) {
      return false;
    }

    const now = new Date();
    const { startOfTodayIST } = getISTDayRanges(now);
    if (project.postponedUntil && project.postponedUntil > now) {
      return false;
    }
    if (project.whatsapp?.paused || project.pauseReason) {
      return false;
    }
    if (project.drawingApprovalReminderNextDueAt && new Date(project.drawingApprovalReminderNextDueAt) > now) {
      return false;
    }
    if (project.drawingApprovalReminderLastSentAt && new Date(project.drawingApprovalReminderLastSentAt) >= startOfTodayIST) {
      return false;
    }

    const stageDatesAny = project.stageDates as any;
    const isApprovalExecuted = stageDatesAny?.get
      ? stageDatesAny.get('CUSTOMER_APPROVAL')?.executedDate
      : stageDatesAny?.['CUSTOMER_APPROVAL']?.executedDate;

    // Stop automatically once project is no longer in CUSTOMER_APPROVAL or approval is already executed
    if (project.projectStatus !== 'CUSTOMER_APPROVAL' || isApprovalExecuted) {
      project.drawingApprovalReminderStopped = true;
      project.drawingApprovalReminderNextDueAt = undefined;
      await project.save();
      return true;
    }

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) return false;

    // Never advance the schedule when the WhatsApp Web Bot is disconnected
    const botStatus = whatsAppWebBot.getStatus();
    if (!botStatus.isConnected) {
      return false;
    }

    const reminderText = APPROVED_MILESTONE_TEMPLATES.DRAWING_CABIN_APPROVAL_REMINDER;
    const groupIdForLog = project.whatsapp?.groupId || project.whatsappGroupId || inviteTarget;

    // Atomically claim today's single-send slot BEFORE dispatching to WhatsApp
    const claim = await claimDailyAutomatedGroupSend({
      projectId: project._id,
      projectCode: project.projectId,
      groupId: groupIdForLog,
      inviteTarget,
      templateName: 'DRAWING_CABIN_APPROVAL_REMINDER',
      messageText: reminderText,
      messageType: 'text',
      now,
    });

    if (!claim.claimed) {
      console.log(`[DrawingApprovalReminder] Skipping ${project.projectId}: ${claim.reason}`);
      return false;
    }

    const res = await whatsAppWebBot.sendMessageToGroup(inviteTarget, reminderText);
    if (!res.success) {
      console.warn(`[DrawingApprovalReminder] Failed to send for ${project.projectId}: ${res.error}`);
      if (claim.logDoc) {
        claim.logDoc.status = 'FAILED';
        claim.logDoc.lastError = res.error || 'Failed to send Drawing & Cabin Approval reminder';
        await claim.logDoc.save().catch(() => {});
      }
      return false;
    }

    const sentTime = new Date();
    const currentCount = (project.drawingApprovalReminderCount || 1) + 1;
    const oddDayNumber = currentCount * 2 - 1;
    const customer = project.customerId as any;

    if (claim.logDoc) {
      claim.logDoc.status = 'SENT';
      claim.logDoc.sentAt = sentTime;
      claim.logDoc.providerMessageId = res.messageId;
      claim.logDoc.lastError = undefined;
      await claim.logDoc.save();
    }

    await WhatsAppMessage.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer?._id || project.customerId,
      customerName: customer?.fullName || project.projectName || 'Customer',
      groupId: groupIdForLog,
      templateName: 'DRAWING_CABIN_APPROVAL_REMINDER',
      messageType: 'template',
      recipientType: 'group',
      direction: 'OUTGOING',
      messageContent: reminderText,
      status: 'SENT',
      metaMessageId: res.messageId,
      sentAt: sentTime,
      idempotencyKey: claim.idempotencyKey,
      isAutomated: true,
    }).catch(() => {});

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Day ${oddDayNumber} Drawing & Cabin Approval reminder dispatched automatically to WhatsApp group`,
    });

    // Advance count and schedule next odd day (2 days / 48 hours later) ONLY after verified send
    const nextOddDayDue = new Date(sentTime.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.drawingApprovalReminderCount = currentCount;
    project.drawingApprovalReminderLastSentAt = sentTime;
    project.drawingApprovalReminderNextDueAt = nextOddDayDue;
    project.postponedUntil = undefined;
    await project.save();

    console.log(`[DrawingApprovalReminder] Sent Day ${oddDayNumber} reminder for ${project.projectId}. Next due: ${nextOddDayDue.toISOString()}`);
    return true;
  } catch (err: any) {
    console.error('[DrawingApprovalReminder] Error sending odd-day reminder:', err);
    return false;
  }
}

/**
 * Background processor for odd-day Drawing & Cabin Approval reminders
 */
export async function processDueDrawingApprovalReminders(): Promise<void> {
  if (isDrawingApprovalJobRunning) {
    console.log('[DrawingApprovalReminder] Previous cycle still active. Skipping concurrent run.');
    return;
  }
  if (!whatsAppWebBot.getStatus().isConnected) return;

  isDrawingApprovalJobRunning = true;
  try {
    const now = new Date();
    const dueProjects = await Project.find({
      projectStatus: 'CUSTOMER_APPROVAL',
      drawingApprovalReminderStopped: { $ne: true },
      drawingApprovalReminderNextDueAt: { $lte: now },
      $and: [
        {
          $or: [
            { 'whatsapp.inviteLink': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
            { whatsappGroupId: { $regex: /chat\.whatsapp\.com|@g\.us/i } },
            { 'whatsapp.groupId': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
          ],
        },
        {
          $or: [
            { 'whatsapp.paused': false },
            { 'whatsapp.paused': { $exists: false } },
          ],
        },
        {
          $or: [
            { postponedUntil: { $exists: false } },
            { postponedUntil: null },
            { postponedUntil: { $lte: now } },
          ],
        },
      ],
    });

    for (const p of dueProjects) {
      if (!isAuthorizedForTodayAutoGroupSend(p, 'DRAWING_APPROVAL_REMINDER', now)) {
        continue;
      }
      await sendDrawingApprovalOddDayReminder(p._id);
    }
  } catch (err: any) {
    console.error('[DrawingApprovalReminder] Error in processDueDrawingApprovalReminders:', err);
  } finally {
    isDrawingApprovalJobRunning = false;
  }
}

/**
 * Sends odd-day follow-up reminder for production payment to the project WhatsApp group
 * (Day 1 sent at approval, Day 2 neglected, Day 3 sent, Day 4 neglected, Day 5 sent...)
 */
export async function sendProductionPaymentOddDayReminder(projectId: any): Promise<boolean> {
  try {
    const project = await Project.findById(projectId).populate('customerId', 'fullName');
    if (!project) return false;

    if (project.productionPaymentReminderStopped) {
      return false;
    }

    const now = new Date();
    const { startOfTodayIST } = getISTDayRanges(now);
    if (project.postponedUntil && project.postponedUntil > now) {
      return false;
    }
    if (project.whatsapp?.paused || project.pauseReason) {
      return false;
    }
    const nextProdPayDue = project.productionPaymentReminderNextDueAt || project.productionPaymentReminderScheduledAt;
    if (nextProdPayDue && new Date(nextProdPayDue) > now) {
      return false;
    }
    if (project.productionPaymentReminderLastSentAt && new Date(project.productionPaymentReminderLastSentAt) >= startOfTodayIST) {
      return false;
    }

    // Check if project completed or cancelled
    if (project.projectStatus === 'COMPLETED' || project.projectStatus === 'CANCELLED') {
      return false;
    }

    // Check if production payment has already been received or stage has advanced
    const { Payment } = await import('../../models');
    const existingPayment = await Payment.findOne({
      projectId: project._id,
      paymentStatus: 'SUCCESS',
      paymentType: { $regex: /production/i },
    });

    const isEngExecuted =
      project.stageDates?.get?.('ENGINEERING')?.executedDate ||
      (project.stageDates as any)?.['ENGINEERING']?.executedDate;
    const isCustomerApprovalExecuted =
      project.stageDates?.get?.('CUSTOMER_APPROVAL')?.executedDate ||
      (project.stageDates as any)?.['CUSTOMER_APPROVAL']?.executedDate;

    // Production Payment reminders ONLY apply AFTER Drawing & Cabin Approval is Done
    // (when current stage is Production Payment / ENGINEERING). Never send in DESIGN, CUSTOMER_APPROVAL, or later stages.
    if (
      existingPayment ||
      isEngExecuted ||
      project.paymentStatus === 'FULLY_PAID' ||
      project.projectStatus !== 'ENGINEERING' ||
      !isCustomerApprovalExecuted
    ) {
      console.log(
        `[ProductionReminder] Project ${project.projectId} is not in ENGINEERING with Drawing & Cabin Approval completed (status: ${project.projectStatus}). Stopping odd-day reminders.`
      );
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderSent = Boolean(existingPayment || isEngExecuted || project.paymentStatus === 'FULLY_PAID');
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
      await project.save();
      return true;
    }

    const days = project.productionTimelineDays || 60;
    const reminderText =
      `Dear Sir/Madam,\n\n` +
      `Kindly release the production payment to initiate the production process. Please note that the production timeline is approximately ${days} days from the date of payment and approval.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) return false;

    // Never advance schedule when WhatsApp Web Bot is disconnected
    const botStatus = whatsAppWebBot.getStatus();
    if (!botStatus.isConnected) {
      return false;
    }

    const groupIdForLog = project.whatsapp?.groupId || project.whatsappGroupId || inviteTarget;

    // Atomically claim today's single-send slot BEFORE dispatching to WhatsApp
    const claim = await claimDailyAutomatedGroupSend({
      projectId: project._id,
      projectCode: project.projectId,
      groupId: groupIdForLog,
      inviteTarget,
      templateName: 'PRODUCTION_PAYMENT_REMINDER',
      messageText: reminderText,
      messageType: 'text',
      now,
    });

    if (!claim.claimed) {
      console.log(`[ProductionReminder] Skipping ${project.projectId}: ${claim.reason}`);
      return false;
    }

    const res = await whatsAppWebBot.sendMessageToGroup(inviteTarget, reminderText);
    if (!res.success) {
      console.warn(`[ProductionReminder] Failed to send for ${project.projectId}: ${res.error}`);
      if (claim.logDoc) {
        claim.logDoc.status = 'FAILED';
        claim.logDoc.lastError = res.error || 'Failed to send Production Payment reminder';
        await claim.logDoc.save().catch(() => {});
      }
      return false;
    }

    const sentTime = new Date();
    const customer = project.customerId as any;
    const newCount = (project.productionPaymentReminderCount || 0) + 1;
    const oddDayNumber = newCount * 2 - 1; // 1->1, 2->3, 3->5, 4->7...

    if (claim.logDoc) {
      claim.logDoc.status = 'SENT';
      claim.logDoc.sentAt = sentTime;
      claim.logDoc.providerMessageId = res.messageId;
      claim.logDoc.lastError = undefined;
      await claim.logDoc.save();
    }

    await WhatsAppMessage.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer?._id || project.customerId,
      customerName: customer?.fullName || project.projectName || 'Customer',
      groupId: groupIdForLog,
      templateName: 'PRODUCTION_PAYMENT_REMINDER',
      messageType: 'template',
      recipientType: 'group',
      direction: 'OUTGOING',
      messageContent: reminderText,
      status: 'SENT',
      metaMessageId: res.messageId,
      sentAt: sentTime,
      idempotencyKey: claim.idempotencyKey,
      isAutomated: true,
    }).catch(() => {});

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Day ${oddDayNumber} Production Payment reminder (${days} days delivery timeline) dispatched to WhatsApp group`,
    });

    console.log(`[ProductionReminder] Sent Day ${oddDayNumber} reminder for project ${project.projectId}`);

    // Advance count and schedule next odd day (2 days / 48 hours later) ONLY after verified send
    const nextOddDayDue = new Date(sentTime.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.productionPaymentReminderCount = newCount;
    project.productionPaymentReminderLastSentAt = sentTime;
    project.productionPaymentReminderNextDueAt = nextOddDayDue;
    project.productionPaymentReminderScheduledAt = nextOddDayDue;
    project.postponedUntil = undefined;
    await project.save();

    return true;
  } catch (err: any) {
    console.error('[ProductionReminder] Error sending odd-day reminder:', err);
    return false;
  }
}

/**
 * Computes the next 09:00 AM IST UTC timestamp (today 09:00 AM IST if still ahead, otherwise tomorrow 09:00 AM IST).
 */
export function getNext9AmIST(now: Date = new Date()): Date {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  let next9AmIstUtc = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 9, 0, 0) - IST_OFFSET_MS
  );
  if (next9AmIstUtc <= now) {
    next9AmIstUtc = new Date(next9AmIstUtc.getTime() + 24 * 60 * 60 * 1000);
  }
  return next9AmIstUtc;
}

/**
 * Ensures any project currently in Production Payment (ENGINEERING) — even if moved directly
 * without clicking the "Approve Drawing & Cabin" workflow button — has its odd-day
 * Production Payment reminder initialized and active (respecting any future postponedUntil date).
 * Returns true if the project document was modified.
 */
export function ensureProductionPaymentReminderScheduled(project: any, now: Date = new Date()): boolean {
  if (!project || project.projectStatus !== 'ENGINEERING') {
    return false;
  }
  if (project.paymentStatus === 'FULLY_PAID') {
    return false;
  }

  const sd: any = project.stageDates;
  const engExec = sd?.get ? sd.get('ENGINEERING')?.executedDate : sd?.['ENGINEERING']?.executedDate;
  if (engExec) {
    return false;
  }

  let modified = false;

  // Ensure CUSTOMER_APPROVAL executedDate is recorded since the project is already in ENGINEERING
  const caStage = sd?.get ? sd.get('CUSTOMER_APPROVAL') : sd?.['CUSTOMER_APPROVAL'];
  if (!caStage?.executedDate) {
    if (!project.stageDates) {
      project.stageDates = new Map();
    }
    if (typeof project.stageDates.set === 'function') {
      project.stageDates.set('CUSTOMER_APPROVAL', {
        ...(caStage || {}),
        scheduleDate: caStage?.scheduleDate || now,
        executedDate: now,
      });
    } else {
      project.stageDates['CUSTOMER_APPROVAL'] = {
        ...(caStage || {}),
        scheduleDate: caStage?.scheduleDate || now,
        executedDate: now,
      };
    }
    modified = true;
  }

  // If no reminder due date is scheduled yet, initialize odd-day Production Payment reminders
  const existingDue = project.productionPaymentReminderNextDueAt || project.productionPaymentReminderScheduledAt;
  if (!existingDue) {
    const postponedDt = project.postponedUntil ? new Date(project.postponedUntil) : null;
    const nextDue = postponedDt && postponedDt > now ? postponedDt : getNext9AmIST(now);
    project.productionPaymentReminderStopped = false;
    project.productionPaymentReminderSent = false;
    project.productionPaymentReminderCount = project.productionPaymentReminderCount || 0;
    project.productionPaymentReminderNextDueAt = nextDue;
    project.productionPaymentReminderScheduledAt = nextDue;
    modified = true;
  } else if (project.productionPaymentReminderStopped) {
    project.productionPaymentReminderStopped = false;
    modified = true;
  }

  return modified;
}

/**
 * Enrolls all existing unpaid Production Payment (ENGINEERING) projects with valid WhatsApp groups
 * into the automatic odd-day Production Payment reminder schedule — even if they were moved to
 * ENGINEERING directly without triggering the "Approve Drawing & Cabin" workflow button.
 */
export async function enrollPendingProductionPaymentReminders(): Promise<number> {
  try {
    const now = new Date();
    const { Payment } = await import('../../models');

    const engProjects = await Project.find({
      projectStatus: 'ENGINEERING',
      paymentStatus: { $ne: 'FULLY_PAID' },
      $or: [
        { productionPaymentReminderNextDueAt: { $exists: false } },
        { productionPaymentReminderNextDueAt: null },
        { productionPaymentReminderStopped: true },
      ],
      $and: [
        {
          $or: [
            { 'whatsapp.inviteLink': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
            { whatsappGroupId: { $regex: /chat\.whatsapp\.com|@g\.us/i } },
            { 'whatsapp.groupId': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
          ],
        },
        {
          $or: [
            { 'whatsapp.paused': false },
            { 'whatsapp.paused': { $exists: false } },
          ],
        },
      ],
    });

    let enrolledCount = 0;
    for (const proj of engProjects) {
      const sd: any = proj.stageDates;
      const engExec = sd?.get ? sd.get('ENGINEERING')?.executedDate : sd?.['ENGINEERING']?.executedDate;
      if (engExec) continue;

      const existingProdPayment = await Payment.findOne({
        projectId: proj._id,
        paymentStatus: 'SUCCESS',
        paymentType: { $regex: /production/i },
      }).lean();

      if (existingProdPayment) {
        if (!proj.productionPaymentReminderStopped) {
          proj.productionPaymentReminderStopped = true;
          proj.productionPaymentReminderSent = true;
          proj.productionPaymentReminderNextDueAt = undefined;
          proj.productionPaymentReminderScheduledAt = undefined;
          await proj.save();
        }
        continue;
      }

      if (ensureProductionPaymentReminderScheduled(proj, now)) {
        await proj.save();
        enrolledCount++;
      }
    }

    if (enrolledCount > 0) {
      console.log(`[Scheduler] Enrolled ${enrolledCount} ENGINEERING project(s) into automatic Production Payment Reminders.`);
    }
    return enrolledCount;
  } catch (enrollErr: any) {
    console.error('[Scheduler] Production payment reminder enrollment notice:', enrollErr.message);
    return 0;
  }
}

/**
 * Background processor for odd-day production payment reminders (checked periodically)
 */
export async function processDueProductionPaymentReminders(): Promise<void> {
  if (isProductionPaymentJobRunning) {
    console.log('[ProductionReminder] Previous cycle still active. Skipping concurrent run.');
    return;
  }
  if (!whatsAppWebBot.getStatus().isConnected) return;

  isProductionPaymentJobRunning = true;
  try {
    const now = new Date();
    // Strictly only projects currently in Production Payment (ENGINEERING) after Drawing & Cabin Approval is Done
    const dueProjects = await Project.find({
      projectStatus: 'ENGINEERING',
      productionPaymentReminderStopped: { $ne: true },
      $or: [
        { productionPaymentReminderNextDueAt: { $lte: now } },
        { productionPaymentReminderScheduledAt: { $lte: now } },
      ],
    });

    for (const p of dueProjects) {
      if (!isAuthorizedForTodayAutoGroupSend(p, 'PRODUCTION_PAYMENT_REMINDER', now)) {
        continue;
      }
      await sendProductionPaymentOddDayReminder(p._id);
    }
  } catch (err: any) {
    console.error('[ProductionReminder] Error in processDueProductionPaymentReminders:', err);
  } finally {
    isProductionPaymentJobRunning = false;
  }
}

/**
 * Handles workflow triggered after the Six Stage Production message is sent to group:
 * 1. Advances project status to QUALITY_CHECK (Readiness Payment) if in manufacturing
 * 2. Sends Day 1 Readiness Payment reminder to WhatsApp group
 * 3. Schedules Day 3 Readiness Payment reminder (odd-day format: Day 1, Day 3, Day 5, etc.)
 */
export async function handleSixStageProductionCompletedWorkflow(
  projectOrId: any,
  userId?: any,
  userName?: string,
  actorUser?: any
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  try {
    const project = typeof projectOrId === 'string' || projectOrId._bsontype
      ? await Project.findById(projectOrId)
      : projectOrId;

    if (!project) return { success: false, error: 'Project not found' };

    // Move project to QUALITY_CHECK (Readiness Payment) if in MANUFACTURING
    if (project.projectStatus === 'MANUFACTURING' || project.projectStatus === 'PRODUCTION_IN_PROGRESS') {
      const prevStatus = project.projectStatus;
      project.projectStatus = 'QUALITY_CHECK';
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'STATUS_CHANGE',
        description: `Six-stage manufacturing updates completed. Project advanced from ${prevStatus} to "Readiness Payment".`,
        userId,
        userName,
      });
    }

    // Clear Production stage schedule whenever project enters Readiness Payment (QUALITY_CHECK)
    project.nextUpdateAt = undefined;
    if (project.whatsapp) {
      project.whatsapp.nextUpdateAt = undefined;
    }

    const reminderText =
      `Dear Sir/Madam,\n\n` +
      `This is a gentle reminder to kindly release the Readiness payment to proceed with the Material dispatch.\n` +
      `We request you to complete the payment at the earliest to avoid any delay in the dispatch schedule.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    let messageId: string | undefined;

    if (inviteTarget) {
      const activeBot = getWhatsAppBotForUser(actorUser);
      const botStatus = activeBot.getStatus();
      if (botStatus.isConnected) {
        console.log(`[ReadinessReminder] Sending Day 1 Readiness Payment reminder to group for ${project.projectId} via ${activeBot.getLabel()}`);
        const res = await activeBot.sendMessageToGroup(inviteTarget, reminderText);
        if (res.success) {
          messageId = res.messageId;
          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
            messageText: reminderText,
            messageType: 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: new Date(),
            providerMessageId: res.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });

          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Day 1 Readiness payment reminder dispatched to WhatsApp group`,
            userId,
            userName,
          });
        }
      }
    }

    // Day 1 has now been sent!
    // Next is Day 3 (2 days from now = 48 hours). Day 2 is neglected/skipped.
    const now = new Date();
    const nextOddDayDue = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.readinessPaymentReminderCount = 1; // Day 1 completed
    project.readinessPaymentReminderLastSentAt = now;
    project.readinessPaymentReminderNextDueAt = nextOddDayDue;
    project.readinessPaymentReminderStopped = false;
    await project.save();

    console.log(`[ReadinessReminder] Day 1 sent. Scheduled Day 3 Readiness Payment reminder for ${project.projectId} at ${nextOddDayDue.toISOString()}`);
    return { success: true, messageId };
  } catch (err: any) {
    console.error('[ReadinessReminder] Error handling six stage completion workflow:', err);
    return { success: false, error: err.message };
  }
}

/**
 * Sends odd-day follow-up reminder for Readiness Payment to the project WhatsApp group
 * (Day 1 sent after Stage 6, Day 2 neglected, Day 3 sent, Day 4 neglected, Day 5 sent...)
 */
export async function sendReadinessPaymentOddDayReminder(projectId: any): Promise<boolean> {
  try {
    const project = await Project.findById(projectId).populate('customerId', 'fullName');
    if (!project) return false;

    if (project.readinessPaymentReminderStopped) return false;

    const now = new Date();
    const { startOfTodayIST } = getISTDayRanges(now);
    if (project.postponedUntil && project.postponedUntil > now) {
      return false;
    }
    if (project.whatsapp?.paused || project.pauseReason) {
      return false;
    }
    if (project.readinessPaymentReminderNextDueAt && new Date(project.readinessPaymentReminderNextDueAt) > now) {
      return false;
    }
    if (project.readinessPaymentReminderLastSentAt && new Date(project.readinessPaymentReminderLastSentAt) >= startOfTodayIST) {
      return false;
    }

    // Check if project completed or cancelled
    if (project.projectStatus === 'COMPLETED' || project.projectStatus === 'CANCELLED') {
      return false;
    }

    // Check if readiness payment has already been received or project moved to DISPATCH or later
    const { Payment } = await import('../../models');
    const existingPayment = await Payment.findOne({
      projectId: project._id,
      paymentStatus: 'SUCCESS',
      paymentType: { $regex: /readiness|qc|quality/i },
    });

    const isQcExecuted =
      project.stageDates?.get?.('QUALITY_CHECK')?.executedDate ||
      (project.stageDates as any)?.['QUALITY_CHECK']?.executedDate;

    if (
      existingPayment ||
      isQcExecuted ||
      project.paymentStatus === 'FULLY_PAID' ||
      [
        'DISPATCH',
        'MATERIAL_DISPATCHED',
        'MATERIAL_IN_TRANSIT',
        'DELIVERY',
        'MATERIAL_DELIVERY',
        'INSTALLATION',
        'INSTALLATION_DONE_PAYMENT_PENDING',
        'TESTING',
        'COMPLETED',
      ].includes(project.projectStatus)
    ) {
      console.log(`[ReadinessReminder] Project ${project.projectId} already received readiness payment or dispatched. Stopping reminders.`);
      project.readinessPaymentReminderStopped = true;
      project.readinessPaymentReminderNextDueAt = undefined;
      await project.save();
      return true;
    }

    const reminderText =
      `Dear Sir/Madam,\n\n` +
      `This is a gentle reminder to kindly release the Readiness payment to proceed with the Material dispatch.\n` +
      `We request you to complete the payment at the earliest to avoid any delay in the dispatch schedule.\n\n` +
      `Regards,\nAlpha Elevators Team`;

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) return false;

    // Never advance schedule when WhatsApp Web Bot is disconnected
    const botStatus = whatsAppWebBot.getStatus();
    if (!botStatus.isConnected) {
      return false;
    }

    const groupIdForLog = project.whatsapp?.groupId || project.whatsappGroupId || inviteTarget;

    // Atomically claim today's single-send slot BEFORE dispatching to WhatsApp
    const claim = await claimDailyAutomatedGroupSend({
      projectId: project._id,
      projectCode: project.projectId,
      groupId: groupIdForLog,
      inviteTarget,
      templateName: 'READINESS_PAYMENT_REMINDER',
      messageText: reminderText,
      messageType: 'text',
      now,
    });

    if (!claim.claimed) {
      console.log(`[ReadinessReminder] Skipping ${project.projectId}: ${claim.reason}`);
      return false;
    }

    const res = await whatsAppWebBot.sendMessageToGroup(inviteTarget, reminderText);
    if (!res.success) {
      console.warn(`[ReadinessReminder] Failed to send for ${project.projectId}: ${res.error}`);
      if (claim.logDoc) {
        claim.logDoc.status = 'FAILED';
        claim.logDoc.lastError = res.error || 'Failed to send Readiness Payment reminder';
        await claim.logDoc.save().catch(() => {});
      }
      return false;
    }

    const sentTime = new Date();
    const customer = project.customerId as any;
    const newCount = (project.readinessPaymentReminderCount || 1) + 1;
    const oddDayNumber = newCount * 2 - 1; // 1->1, 2->3, 3->5, 4->7...

    if (claim.logDoc) {
      claim.logDoc.status = 'SENT';
      claim.logDoc.sentAt = sentTime;
      claim.logDoc.providerMessageId = res.messageId;
      claim.logDoc.lastError = undefined;
      await claim.logDoc.save();
    }

    await WhatsAppMessage.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer?._id || project.customerId,
      customerName: customer?.fullName || project.projectName || 'Customer',
      groupId: groupIdForLog,
      templateName: 'READINESS_PAYMENT_REMINDER',
      messageType: 'template',
      recipientType: 'group',
      direction: 'OUTGOING',
      messageContent: reminderText,
      status: 'SENT',
      metaMessageId: res.messageId,
      sentAt: sentTime,
      idempotencyKey: claim.idempotencyKey,
      isAutomated: true,
    }).catch(() => {});

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Day ${oddDayNumber} Readiness Payment reminder dispatched to WhatsApp group`,
    });

    console.log(`[ReadinessReminder] Sent Day ${oddDayNumber} reminder for project ${project.projectId}`);

    // Advance count and schedule next odd day (2 days / 48 hours later) ONLY after verified send
    const nextOddDayDue = new Date(sentTime.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.readinessPaymentReminderCount = newCount;
    project.readinessPaymentReminderLastSentAt = sentTime;
    project.readinessPaymentReminderNextDueAt = nextOddDayDue;
    project.postponedUntil = undefined;
    await project.save();

    return true;
  } catch (err: any) {
    console.error('[ReadinessReminder] Error sending odd-day reminder:', err);
    return false;
  }
}

/**
 * Background processor for odd-day Readiness Payment reminders (checked periodically)
 */
export async function processDueReadinessPaymentReminders(): Promise<void> {
  if (isReadinessPaymentJobRunning) {
    console.log('[ReadinessReminder] Previous cycle still active. Skipping concurrent run.');
    return;
  }
  if (!whatsAppWebBot.getStatus().isConnected) return;

  isReadinessPaymentJobRunning = true;
  try {
    const now = new Date();
    const dueProjects = await Project.find({
      readinessPaymentReminderNextDueAt: { $lte: now },
      readinessPaymentReminderStopped: { $ne: true },
      projectStatus: 'QUALITY_CHECK',
    });

    for (const p of dueProjects) {
      if (!isAuthorizedForTodayAutoGroupSend(p, 'READINESS_PAYMENT_REMINDER', now)) {
        continue;
      }
      await sendReadinessPaymentOddDayReminder(p._id);
    }
  } catch (err: any) {
    console.error('[ReadinessReminder] Error in processDueReadinessPaymentReminders:', err);
  } finally {
    isReadinessPaymentJobRunning = false;
  }
}

/**
 * Dismisses pending "Update Schedule Date" reminders for a project once Site Visit schedule date is set.
 */
export async function dismissScheduleDateRemindersForProject(projectId: any): Promise<void> {
  try {
    await Reminder.updateMany(
      {
        relatedProjectId: projectId,
        status: 'PENDING',
        title: { $regex: /Update Schedule Date|Schedule Site Visit/i },
      },
      { status: 'DISMISSED' }
    );
  } catch (err: any) {
    console.error('[Scheduler] Error dismissing schedule date reminders:', err);
  }
}

/**
 * Checks for projects where Advance Payment Received executedDate is set,
 * but Site Visit scheduleDate is not set. Sends/creates a reminder for CRM & Admin
 * every 3 hours until the schedule date is updated.
 * Also guarantees that 1-to-1 WhatsApp messages (including to yourself via WhatsApp bot)
 * are dispatched if not already delivered in the last 3 hours or if force=true.
 */
export async function checkScheduleDateReminders(force: boolean = false): Promise<void> {
  if (isScheduleDateJobRunning && !force) {
    return;
  }
  isScheduleDateJobRunning = true;
  try {
    const now = new Date();
    const projects = await Project.find({
      projectStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
    }).select('projectId projectName projectStatus stageDates');

    const notifyUsers = await User.find({
      role: { $in: ['CRM', 'ADMIN', 'TECHNICAL_MANAGER'] },
      isActive: { $ne: false },
    });
    if (!notifyUsers || notifyUsers.length === 0) return;

    for (const project of projects) {
      if (!project.stageDates) continue;

      const stageDatesAny = project.stageDates as any;
      const paymentStage = stageDatesAny.get ? stageDatesAny.get('PAYMENT_RECEIVED') : stageDatesAny['PAYMENT_RECEIVED'];
      const siteVisitStage = stageDatesAny.get ? stageDatesAny.get('SITE_MEASUREMENT') : stageDatesAny['SITE_MEASUREMENT'];

      const isAdvanceExecuted = paymentStage && paymentStage.executedDate;
      const isSiteVisitScheduled = siteVisitStage && siteVisitStage.scheduleDate;

      if (isAdvanceExecuted && !isSiteVisitScheduled) {
        let shouldDispatchWhatsApp = force;

        // Check if a WhatsApp reminder was already successfully dispatched in the last 3 hours
        const threeHoursAgo = new Date(now.getTime() - 3 * 60 * 60 * 1000);
        const recentLog = await WhatsAppMessageLog.findOne({
          projectId: project._id,
          status: 'SENT',
          messageText: { $regex: /SITE VISIT REMINDER/i },
          sentAt: { $gte: threeHoursAgo },
        });

        for (const user of notifyUsers) {
          const lastReminder = await Reminder.findOne({
            userId: user._id,
            relatedProjectId: project._id,
            title: { $regex: /Update Schedule Date|Schedule Site Visit/i },
          }).sort({ createdAt: -1 });

          const threeHoursMs = 3 * 60 * 60 * 1000;
          if (force || !lastReminder || now.getTime() - new Date(lastReminder.createdAt).getTime() >= threeHoursMs) {
            await Reminder.create({
              userId: user._id,
              title: `Schedule Site Visit - ${project.projectName}`,
              notes: `Reminder: Please update the Site Visit (PM) schedule date & time for project ${project.projectName}. Advance payment has been received.`,
              dueAt: now,
              relatedProjectId: project._id,
              status: 'PENDING',
              whatsappSent: true,
              whatsappSentAt: now,
            });
            console.log(`[Scheduler] Dispatched 3-hour schedule date update reminder for ${user.role} (${user.name}) on project ${project.projectName}`);
            shouldDispatchWhatsApp = true;
          }
        }

        // When reminder is triggered/due or no message was successfully logged recently, dispatch 1-to-1 WhatsApp messages (including to yourself via Bot number)
        if (shouldDispatchWhatsApp || !recentLog || force) {
          console.log(`[Scheduler] Dispatching site visit WhatsApp reminders (reason: ${force ? 'FORCED_CHECK' : !recentLog ? 'NO_RECENT_DISPATCH' : '3-HOUR_RECURRING'}) for ${project.projectName}`);
          await dispatchSiteVisitWhatsAppReminders(project._id, undefined, force ? 'FORCED_CHECK' : '3-HOUR_RECURRING');
        }
      } else if (isSiteVisitScheduled) {
        await dismissScheduleDateRemindersForProject(project._id);
      }
    }
  } catch (err: any) {
    console.error('[Scheduler] Error checking schedule date reminders:', err);
  } finally {
    isScheduleDateJobRunning = false;
  }
}

/**
 * Checks for any pending due reminders in the CRM that mention Site Visit,
 * and guarantees that a WhatsApp reminder is sent directly to yourself using the WhatsApp bot number.
 */
export async function processDueReminders(): Promise<void> {
  if (isDueRemindersJobRunning) {
    return;
  }
  isDueRemindersJobRunning = true;
  try {
    const now = new Date();
    const dueReminders = await Reminder.find({
      status: 'PENDING',
      dueAt: { $lte: now },
      whatsappSent: { $ne: true },
      title: { $regex: /site\s*visit/i },
    }).populate('relatedProjectId');

    for (const rem of dueReminders) {
      if (rem.relatedProjectId) {
        await dispatchSiteVisitWhatsAppReminders((rem.relatedProjectId as any)._id, undefined, 'REMINDER_DUE');
      } else {
        const selfMsg = `🔔 *CRM Reminder: Schedule Site Visit (Due Now)* 🔔\n\n` +
          `A scheduled site visit reminder is now due:\n` +
          `• *Title:* ${rem.title}\n` +
          (rem.notes ? `• *Notes:* ${rem.notes}\n` : '') +
          `• *Due Time:* ${new Date(rem.dueAt).toLocaleString('en-IN')}\n\n` +
          `Please contact the customer and schedule the site visit.\n\n` +
          `Thank you,\nAlpha Elevators CRM`;

        const res = await whatsAppWebBot.sendSelfMessage(selfMsg);
        if (res.success) {
          await WhatsAppMessageLog.create({
            recipientPhone: whatsAppWebBot.getStatus().botPhoneNumber || 'Bot',
            recipientName: 'Yourself (WhatsApp Bot)',
            messageText: `[SITE VISIT REMINDER (DUE)]: \n${selfMsg}`,
            messageType: 'text',
            scheduledAt: now,
            attemptedAt: now,
            sentAt: now,
            providerMessageId: res.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });
        }
      }
      rem.whatsappSent = true;
      rem.whatsappSentAt = now;
      await rem.save();
    }
  } catch (err: any) {
    console.error('[Scheduler] Error processing due reminders:', err);
  } finally {
    isDueRemindersJobRunning = false;
  }
}

/**
 * Evaluates a list of active projects and collects ALL automated WhatsApp scheduled items
 * matching the 6 auto-send reminder types:
 * 1. Production Stage 1-6 Updates (MANUFACTURING / PRODUCTION_IN_PROGRESS)
 * 2. Drawing & Cabin Approval Reminder (CUSTOMER_APPROVAL)
 * 3. Production Payment Reminder (odd-day)
 * 4. Readiness Payment Reminder (odd-day)
 * 5. Escalation Matrix & Project Journey
 * 6. Schedule Site Visit Reminder (Self-Chat)
 */
export interface ScheduledWhatsAppActionItem {
  project: any;
  reminderType:
    | 'PRODUCTION_STAGE'
    | 'DRAWING_APPROVAL_REMINDER'
    | 'PRODUCTION_PAYMENT_REMINDER'
    | 'READINESS_PAYMENT_REMINDER'
    | 'ESCALATION_MATRIX'
    | 'SITE_VISIT_SCHEDULE_REMINDER';
  reminderLabel: string;
  templateName: string;
  recipientLabel: string;
  scheduledAt: Date;
}

export function getISTDayRanges(now: Date = new Date()): {
  startOfTodayIST: Date;
  endOfTodayIST: Date;
  startOfTomorrowIST: Date;
  endOfTomorrowIST: Date;
  in7DaysIST: Date;
} {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const startOfTodayIST = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - IST_OFFSET_MS
  );
  const endOfTodayIST = new Date(startOfTodayIST.getTime() + 24 * 60 * 60 * 1000 - 1);
  const startOfTomorrowIST = new Date(startOfTodayIST.getTime() + 24 * 60 * 60 * 1000);
  const endOfTomorrowIST = new Date(startOfTomorrowIST.getTime() + 24 * 60 * 60 * 1000 - 1);
  const in7DaysIST = new Date(endOfTodayIST.getTime() + 7 * 24 * 60 * 60 * 1000);
  return { startOfTodayIST, endOfTodayIST, startOfTomorrowIST, endOfTomorrowIST, in7DaysIST };
}

/**
 * Strict gate for ALL automated customer WhatsApp group messages:
 * Returns true ONLY if this project + reminderType is listed in Today's Actions (today IST)
 * AND its scheduled time has arrived (<= now).
 * Guarantees NO automatic group message is ever sent unless it is shown in Today's Actions.
 */
export function isAuthorizedForTodayAutoGroupSend(
  project: any,
  reminderType:
    | 'PRODUCTION_STAGE'
    | 'DRAWING_APPROVAL_REMINDER'
    | 'PRODUCTION_PAYMENT_REMINDER'
    | 'READINESS_PAYMENT_REMINDER'
    | 'ESCALATION_MATRIX',
  now: Date = new Date()
): boolean {
  const ranges = getISTDayRanges(now);
  const { today } = collectScheduledWhatsAppActions([project], ranges);
  return today.some(
    (item) =>
      item.reminderType === reminderType &&
      item.recipientLabel === 'Customer Group' &&
      item.scheduledAt.getTime() <= now.getTime()
  );
}

export function collectScheduledWhatsAppActions(
  projects: any[],
  ranges: {
    startOfTodayIST: Date;
    endOfTodayIST: Date;
    startOfTomorrowIST: Date;
    endOfTomorrowIST: Date;
    in7DaysIST: Date;
  }
): {
  today: ScheduledWhatsAppActionItem[];
  tomorrow: ScheduledWhatsAppActionItem[];
  next7Days: ScheduledWhatsAppActionItem[];
} {
  const today: ScheduledWhatsAppActionItem[] = [];
  const tomorrow: ScheduledWhatsAppActionItem[] = [];
  const next7Days: ScheduledWhatsAppActionItem[] = [];
  const { startOfTodayIST, endOfTodayIST, startOfTomorrowIST, endOfTomorrowIST, in7DaysIST } = ranges;

  const isValidWhatsAppGroup = (p: any): boolean => {
    const target = String(p?.whatsapp?.inviteLink || p?.whatsapp?.groupId || p?.whatsappGroupId || '').trim();
    if (!target) return false;
    return /chat\.whatsapp\.com|@g\.us|^wati_grp_/i.test(target);
  };

  const getStageExec = (p: any, key: string) => {
    const sd = p?.stageDates;
    if (!sd) return null;
    return typeof sd.get === 'function' ? sd.get(key)?.executedDate : sd[key]?.executedDate;
  };
  const getStageSched = (p: any, key: string) => {
    const sd = p?.stageDates;
    if (!sd) return null;
    return typeof sd.get === 'function' ? sd.get(key)?.scheduleDate : sd[key]?.scheduleDate;
  };

  const pushBucket = (
    p: any,
    rawDate: Date | null | undefined,
    item: Omit<ScheduledWhatsAppActionItem, 'project' | 'scheduledAt'>
  ) => {
    const baseDt = rawDate ? new Date(rawDate) : new Date(endOfTodayIST);
    const postponedDt = p.postponedUntil ? new Date(p.postponedUntil) : null;
    const effectiveDt = postponedDt && postponedDt > baseDt ? postponedDt : baseDt;

    const record: ScheduledWhatsAppActionItem = {
      project: p,
      ...item,
      scheduledAt: effectiveDt,
    };

    // Neglect dates before today (only show items scheduled for today, tomorrow, or next 7 days)
    if (effectiveDt >= startOfTodayIST && effectiveDt <= endOfTodayIST) {
      today.push(record);
    } else if (effectiveDt >= startOfTomorrowIST && effectiveDt <= endOfTomorrowIST) {
      tomorrow.push(record);
    } else if (effectiveDt > endOfTomorrowIST && effectiveDt <= in7DaysIST) {
      next7Days.push(record);
    }
  };

  for (const p of projects) {
    if (!p || p.projectStatus === 'COMPLETED' || p.projectStatus === 'CANCELLED' || p.projectStatus === 'ON_HOLD') {
      continue;
    }
    const isPaused = Boolean(p.whatsapp?.paused || p.isPaused || p.pauseReason);
    const hasGroup = isValidWhatsAppGroup(p);
    const automationOn = p.whatsapp?.updatesEnabled === true || p.automationEnabled === true;

    // 1. Production Stage 1-6 Updates (MANUFACTURING / PRODUCTION_IN_PROGRESS)
    if (
      !isPaused &&
      hasGroup &&
      automationOn &&
      POST_PRODUCTION_PAYMENT_STAGES.includes(p.projectStatus) &&
      (!p.productionStage || p.productionStage <= 6) &&
      !getStageExec(p, 'MANUFACTURING') &&
      !getStageExec(p, 'QUALITY_CHECK')
    ) {
      const stg = p.productionStage || 1;
      const nextDt = p.nextUpdateAt || p.whatsapp?.nextUpdateAt || null;
      pushBucket(p, nextDt ? new Date(nextDt) : new Date(startOfTodayIST), {
        reminderType: 'PRODUCTION_STAGE',
        reminderLabel: `Production Stage ${stg} Update`,
        templateName: `PRODUCTION_UPDATE_STAGE_${stg}`,
        recipientLabel: 'Customer Group',
      });
    }

    // 2. Drawing & Cabin Approval Reminder (CUSTOMER_APPROVAL)
    if (
      !isPaused &&
      hasGroup &&
      p.projectStatus === 'CUSTOMER_APPROVAL' &&
      !p.drawingApprovalReminderStopped &&
      !getStageExec(p, 'CUSTOMER_APPROVAL') &&
      p.drawingApprovalReminderNextDueAt
    ) {
      pushBucket(p, new Date(p.drawingApprovalReminderNextDueAt), {
        reminderType: 'DRAWING_APPROVAL_REMINDER',
        reminderLabel: 'Drawing & Cabin Approval Reminder',
        templateName: 'DRAWING_CABIN_APPROVAL_REMINDER',
        recipientLabel: 'Customer Group',
      });
    }

    // 3. Production Payment Reminder (Odd-Day — strictly only in ENGINEERING after Drawing & Cabin Approval is Done)
    const prodPayDue = p.productionPaymentReminderNextDueAt || p.productionPaymentReminderScheduledAt;
    if (
      !isPaused &&
      hasGroup &&
      !p.productionPaymentReminderStopped &&
      prodPayDue &&
      p.projectStatus === 'ENGINEERING' &&
      Boolean(getStageExec(p, 'CUSTOMER_APPROVAL')) &&
      !getStageExec(p, 'ENGINEERING') &&
      p.paymentStatus !== 'FULLY_PAID'
    ) {
      pushBucket(p, new Date(prodPayDue), {
        reminderType: 'PRODUCTION_PAYMENT_REMINDER',
        reminderLabel: 'Production Payment Reminder',
        templateName: 'PRODUCTION_PAYMENT_REMINDER',
        recipientLabel: 'Customer Group',
      });
    }

    // 4. Readiness Payment Reminder (Odd-Day)
    if (
      !isPaused &&
      hasGroup &&
      p.projectStatus === 'QUALITY_CHECK' &&
      !p.readinessPaymentReminderStopped &&
      !getStageExec(p, 'QUALITY_CHECK') &&
      p.paymentStatus !== 'FULLY_PAID' &&
      p.readinessPaymentReminderNextDueAt
    ) {
      pushBucket(p, new Date(p.readinessPaymentReminderNextDueAt), {
        reminderType: 'READINESS_PAYMENT_REMINDER',
        reminderLabel: 'Readiness Payment Reminder',
        templateName: 'READINESS_PAYMENT_REMINDER',
        recipientLabel: 'Customer Group',
      });
    }

    // 5. Escalation Matrix & Customer Project Journey (2 days after Advance Payment)
    if (
      !isPaused &&
      hasGroup &&
      !p.escalationMatrixSent &&
      p.escalationMatrixScheduledAt
    ) {
      pushBucket(p, new Date(p.escalationMatrixScheduledAt), {
        reminderType: 'ESCALATION_MATRIX',
        reminderLabel: 'Escalation Matrix & Project Journey',
        templateName: 'ESCALATION_MATRIX',
        recipientLabel: 'Customer Group',
      });
    }

    // 6. Schedule Site Visit Reminder (Every 3 hours to Yourself via Bot Self-Chat)
    if (
      (p.projectStatus === 'PAYMENT_RECEIVED' || p.projectStatus === 'SITE_MEASUREMENT') &&
      Boolean(getStageExec(p, 'PAYMENT_RECEIVED')) &&
      !getStageSched(p, 'SITE_MEASUREMENT') &&
      !getStageExec(p, 'SITE_MEASUREMENT')
    ) {
      pushBucket(p, new Date(endOfTodayIST), {
        reminderType: 'SITE_VISIT_SCHEDULE_REMINDER',
        reminderLabel: 'Schedule Site Visit Reminder (3-hr Self)',
        templateName: 'SITE_VISIT_SCHEDULE_PM',
        recipientLabel: 'Self (Bot Chat)',
      });
    }
  }

  const sortByDate = (a: ScheduledWhatsAppActionItem, b: ScheduledWhatsAppActionItem) =>
    a.scheduledAt.getTime() - b.scheduledAt.getTime();
  today.sort(sortByDate);
  tomorrow.sort(sortByDate);
  next7Days.sort(sortByDate);

  return { today, tomorrow, next7Days };
}

/**
 * Single non-overlapping runner for all automated customer-group WhatsApp updates & odd-day reminders.
 */
async function runAutomatedGroupDispatchCycle(): Promise<void> {
  if (isAutoDispatchCycleRunning) {
    return;
  }
  isAutoDispatchCycleRunning = true;
  try {
    await processDueWhatsAppUpdates();
    await processDueDrawingApprovalReminders();
    await processDueProductionPaymentReminders();
    await processDueReadinessPaymentReminders();
  } catch (err: any) {
    console.error('[Scheduler] Error in runAutomatedGroupDispatchCycle:', err);
  } finally {
    isAutoDispatchCycleRunning = false;
  }
}

/**
 * Single non-overlapping runner for 15-minute heartbeat tasks (3-hr self site-visit reminders, CRM reminders, escalation matrix).
 */
async function runHeartbeatMaintenanceCycle(): Promise<void> {
  if (isHeartbeatRunning) {
    return;
  }
  isHeartbeatRunning = true;
  try {
    await checkScheduleDateReminders();
    await processDueReminders();
    await processDueEscalationMatrixUpdates();
  } catch (err: any) {
    console.error('[Scheduler] Error in runHeartbeatMaintenanceCycle:', err);
  } finally {
    isHeartbeatRunning = false;
  }
}

/**
 * Initializes server-side scheduler with non-overlapping mutex-guarded schedules
 * (single 1-minute automation loop + separate 15-minute heartbeat — never collides at 09:00 AM IST).
 */
export function initScheduler(): void {
  if (schedulerInitialized) {
    console.log('[Scheduler] Already initialized — skipping duplicate initScheduler() call.');
    return;
  }
  schedulerInitialized = true;
  console.log('[Scheduler] Initializing Alpha Elevators WhatsApp automation scheduler...');

  // Single unified 1-minute automation loop (naturally fires at 09:00 AM IST and every minute without overlap)
  cron.schedule('* * * * *', async () => {
    await runAutomatedGroupDispatchCycle();
  });

  // Separate 15-minute heartbeat for self site-visit reminders, CRM due reminders, and escalation matrix
  cron.schedule('*/15 * * * *', async () => {
    await runHeartbeatMaintenanceCycle();
  });

  // Daily End-of-Business-Day full CRM backup (8:00 PM IST by default) — runs 24/7 on VPS even when laptops are off
  if (config.backup.enabled) {
    const backupCron = config.backup.cronSchedule || '0 20 * * *';
    const tz = config.timezone || 'Asia/Kolkata';
    cron.schedule(
      backupCron,
      async () => {
        await runAndUploadDailyCrmBackup('SCHEDULER');
      },
      { timezone: tz }
    );
    console.log(
      `[Scheduler] Daily EOD CRM Backup scheduled (${backupCron} ${tz}) — Drive webhook: ${
        config.backup.driveWebhookUrl ? 'CONFIGURED' : 'LOCAL-ONLY (set GOOGLE_DRIVE_BACKUP_WEBHOOK_URL to auto-upload)'
      }`
    );
  }

  // Enroll existing CUSTOMER_APPROVAL projects (with valid WhatsApp group links) into automatic Drawing Approval Reminders
  (async () => {
    try {
      const now = new Date();
      const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
      const istNow = new Date(now.getTime() + IST_OFFSET_MS);
      // Next 09:00 AM IST (today 9 AM if before 9 AM IST, else tomorrow 9 AM IST)
      let next9AmIstUtc = new Date(
        Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 9, 0, 0) - IST_OFFSET_MS
      );
      if (next9AmIstUtc <= now) {
        next9AmIstUtc = new Date(next9AmIstUtc.getTime() + 24 * 60 * 60 * 1000);
      }

      const pendingApprovalProjects = await Project.find({
        projectStatus: 'CUSTOMER_APPROVAL',
        drawingApprovalReminderStopped: { $ne: true },
        $or: [
          { drawingApprovalReminderNextDueAt: { $exists: false } },
          { drawingApprovalReminderNextDueAt: null },
        ],
        $and: [
          {
            $or: [
              { 'whatsapp.inviteLink': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
              { whatsappGroupId: { $regex: /chat\.whatsapp\.com|@g\.us/i } },
              { 'whatsapp.groupId': { $regex: /chat\.whatsapp\.com|@g\.us/i } },
            ],
          },
          {
            $or: [
              { 'whatsapp.paused': false },
              { 'whatsapp.paused': { $exists: false } },
            ],
          },
        ],
      });

      let enrolledCount = 0;
      for (const proj of pendingApprovalProjects) {
        const sd: any = proj.stageDates;
        const designExec = sd?.get ? sd.get('DESIGN')?.executedDate : sd?.['DESIGN']?.executedDate;
        let nextDue = next9AmIstUtc;
        if (designExec) {
          const twoDaysAfterDesign = new Date(new Date(designExec).getTime() + 2 * 24 * 60 * 60 * 1000);
          if (twoDaysAfterDesign > now) {
            nextDue = twoDaysAfterDesign;
          }
        }
        proj.drawingApprovalReminderCount = proj.drawingApprovalReminderCount || 1;
        proj.drawingApprovalReminderNextDueAt = nextDue;
        proj.drawingApprovalReminderStopped = false;
        await proj.save();
        enrolledCount++;
      }
      if (enrolledCount > 0) {
        console.log(`[Scheduler] Enrolled ${enrolledCount} CUSTOMER_APPROVAL project(s) into automatic Drawing & Cabin Approval Reminders.`);
      }
    } catch (enrollErr: any) {
      console.error('[Scheduler] Drawing approval reminder enrollment notice:', enrollErr.message);
    }
  })();

  // Enroll existing Production Payment (ENGINEERING) projects (even those moved directly without the Approve Drawing & Cabin button)
  enrollPendingProductionPaymentReminders().catch((err) =>
    console.error('[Scheduler] Initial Production Payment enrollment error:', err)
  );

  // Clear stale Production Payment reminder schedules on projects NOT in ENGINEERING
  // (e.g. projects still in DESIGN or CUSTOMER_APPROVAL where Drawing & Cabin Approval is not Done yet)
  Project.updateMany(
    {
      projectStatus: { $ne: 'ENGINEERING' },
      $or: [
        { productionPaymentReminderNextDueAt: { $exists: true, $ne: null } },
        { productionPaymentReminderScheduledAt: { $exists: true, $ne: null } },
      ],
    },
    {
      $set: { productionPaymentReminderStopped: true },
      $unset: {
        productionPaymentReminderNextDueAt: '',
        productionPaymentReminderScheduledAt: '',
      },
    }
  )
    .then((res) => {
      if (res.modifiedCount > 0) {
        console.log(`[Scheduler] Cleared stale Production Payment reminder schedule on ${res.modifiedCount} non-ENGINEERING project(s).`);
      }
    })
    .catch((err) => console.error('[Scheduler] Cleanup stale production payment reminders notice:', err.message));

  // Clear any stale Production stage nextUpdateAt on projects already in Readiness Payment or later stages
  Project.updateMany(
    {
      projectStatus: { $in: READINESS_AND_LATER_STAGES },
      $or: [
        { nextUpdateAt: { $exists: true, $ne: null } },
        { 'whatsapp.nextUpdateAt': { $exists: true, $ne: null } },
      ],
    },
    { $unset: { nextUpdateAt: '', 'whatsapp.nextUpdateAt': '' } }
  )
    .then((res) => {
      if (res.modifiedCount > 0) {
        console.log(`[Scheduler] Cleared stale Production stage nextUpdateAt on ${res.modifiedCount} project(s) already at/past Readiness Payment.`);
      }
    })
    .catch((err) => console.error('[Scheduler] Cleanup stale nextUpdateAt notice:', err.message));

  // Release stale idempotency keys on previous AWAITING_PROVIDER_CAPABILITY production stage logs
  // so overdue/upcoming Production Stage 1-6 updates auto-send cleanly when the WhatsApp Bot is connected
  WhatsAppMessageLog.updateMany(
    {
      idempotencyKey: /_prod_stage_/,
      status: 'AWAITING_PROVIDER_CAPABILITY',
    },
    { $unset: { idempotencyKey: '' } }
  )
    .then((res) => {
      if (res.modifiedCount > 0) {
        console.log(`[Scheduler] Released ${res.modifiedCount} stale AWAITING_PROVIDER_CAPABILITY production stage lock(s).`);
      }
    })
    .catch((err) => console.error('[Scheduler] Release stale prod_stage locks notice:', err.message));

  // Initial check on server start (non-overlapping mutex-guarded)
  runHeartbeatMaintenanceCycle().catch((err) => console.error('[Scheduler] Initial heartbeat error:', err));
  runAutomatedGroupDispatchCycle().catch((err) => console.error('[Scheduler] Initial dispatch cycle error:', err));

  console.log('[Scheduler] Unified 1-minute automation loop & 15-minute heartbeat scheduler active (single-send mutex + atomic idempotency enabled).');
}
