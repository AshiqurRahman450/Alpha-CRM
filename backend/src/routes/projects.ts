import { Router, Response, Request, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import * as XLSX from 'xlsx';
import {
  Project,
  Customer,
  Payment,
  Quotation,
  WhatsAppChannel,
  WhatsAppMessage,
  ProjectActivity,
  ProjectStatus,
  WhatsAppMessageLog,
  WhatsAppTemplate,
  User,
  QCReport,
} from '../models';
import { authenticate, authorize, AuthRequest } from '../middleware/auth';
import { logProjectActivity } from '../services/activity/activityService';
import {
  calculateNextUpdateDate,
  triggerAdvancePaymentReminderForCRM,
  triggerAdvancePaymentReminderForCRMAndAdmin,
  dispatchSiteVisitWhatsAppReminders,
  dismissScheduleDateRemindersForProject,
  generateProjectUpdateText,
  APPROVED_MILESTONE_TEMPLATES,
  STAGE_TEMPLATE_MAP,
  POST_PRODUCTION_PAYMENT_STAGES,
  READINESS_AND_LATER_STAGES,
  collectScheduledWhatsAppActions,
  handleDrawingAndCabinApprovedWorkflow,
  handleSixStageProductionCompletedWorkflow,
  ensureProductionPaymentReminderScheduled,
} from '../services/scheduler/schedulerService';
import {
  whatsAppWebBot,
  getWhatsAppBotForUser,
  watiService,
  normalizeWhatsAppPhone,
  notifyAssignedTlForCustomerOrProject,
  notifyTlOfSiteVisitAssignment,
  notifySundaramOfInstallationAssignment,
} from '../services/whatsapp';
import { dispatchWhatsAppGroupWelcomeMessage, resolveShouldSendWelcomeMessage } from './whatsapp';
import {
  generateInitialSchedule,
  cascadeScheduleUpdates,
  countWorkingDays,
  formatDateDisplay,
  parseDateString,
  toWorkingDay,
  formatDateISO,
} from '../services/installation/workingDaysService';
import { DEFAULT_INSTALLATION_STAGES } from '../models/Project';
import { config } from '../config';
import {
  getNextProjectId,
  resolveProjectCustomerName,
  personalizeWhatsAppMessageForCustomer,
  ensureProjectCustomerPopulated,
  isPlaceholderCustomerName,
} from '../utils/idGenerators';
import { parseAndImportExcel, generateImportTemplateBuffer } from '../services/import/excelImportService';
import { buildProjectsMisWorkbookBuffer } from '../services/export/misExcelService';
import { buildFullCrmBackupWorkbookBuffer } from '../services/export/backupExcelService';
import { runAndUploadDailyCrmBackup, getDailyBackupStatus } from '../services/export/driveBackupService';
import { getTlRegexForUser, isProjectAccessibleByTl, isTlUser } from '../utils/tlAuth';
import { autoFillExecutedDatesForCompletedStages, ORDERED_STAGE_KEYS, normalizeStageKey } from '../utils/stageDates';
import { getOrSetApiCache, invalidateApiCache } from '../utils/apiCache';
import multer from 'multer';
import path from 'path';
import fs from 'fs';

// Ensure uploads directory exists reliably across local, development, and VPS environments
export function ensureUploadsDir(): string {
  const candidateDirs = [
    path.resolve(__dirname, '../../uploads'),
    path.resolve(__dirname, '../uploads'),
    path.resolve(process.cwd(), 'backend/uploads'),
    path.resolve(process.cwd(), 'uploads'),
  ];

  for (const dir of candidateDirs) {
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      return dir;
    } catch { }
  }

  const fallbackDir = path.resolve(process.cwd(), 'uploads');
  try {
    if (!fs.existsSync(fallbackDir)) {
      fs.mkdirSync(fallbackDir, { recursive: true });
    }
  } catch { }
  return fallbackDir;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      const targetDir = ensureUploadsDir();
      cb(null, targetDir);
    } catch (err: any) {
      cb(err, '');
    }
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const slotPrefix = file.fieldname === 'cabin' ? 'cabin' : 'drawing';
    const safeName = file.originalname ? path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_') : slotPrefix;
    const ext = path.extname(safeName) || '.pdf';
    cb(null, `${req.params.id}-${slotPrefix}-${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB per file
});

const handleDrawingUploadMiddleware = (req: Request, res: Response, next: NextFunction) => {
  upload.fields([
    { name: 'drawing', maxCount: 1 },
    { name: 'cabin', maxCount: 1 },
  ])(req, res, (err: any) => {
    if (err) {
      console.error('[DrawingUpload] Multer error:', err);
      const isTooLarge = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({
        success: false,
        message: isTooLarge
          ? 'File is too large (max 50MB allowed per file)'
          : err.message || 'File upload failed',
      });
    }
    next();
  });
};

const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

/**
 * Dispatches a 1-to-1 WhatsApp message to the assigned BDM
 * requesting Drawing and Cabin Design Approval.
 * Prioritizes connected WhatsApp Web Bot (zero 24-hour Meta limitation)
/**
 * Helper: Automatically dispatch 1-to-1 WhatsApp notification to assigned BDM
 * Primary: Dispatched directly via WhatsApp Web Bot (without WATI dependency).
 * Fallback: Graceful fallback to WATI if Web Bot is disconnected.
 */
async function sendBdmApprovalNotification(project: any, currentUserId?: any, currentUserName?: string, note?: string, actorUser?: any) {
  try {
    await ensureProjectCustomerPopulated(project);
    const customer = (project.customerId as any) || (await Customer.findById(project.customerId));
    let bdmPhone = project.bdmPhone || customer?.bdmPhone;
    let bdmName = 'BDM';
    const bdmId = project.bdmId || customer?.bdmId;

    if (bdmId) {
      const bdmUser = await User.findById(bdmId);
      if (bdmUser) {
        bdmName = bdmUser.name || 'BDM';
        if (!bdmPhone && bdmUser.phone) {
          bdmPhone = bdmUser.phone;
        }
      }
    }

    if (!bdmPhone) {
      console.log(`[BDMApproval] Project ${project.projectId} has no BDM phone configured. Skipping 1-to-1 WhatsApp notification.`);
      return { success: false, reason: 'No BDM phone number configured for this project or customer' };
    }

    const customerName = resolveProjectCustomerName(project, customer, 'Customer');
    let bdmMessage = `Hello ${bdmName},\n\n`;
    bdmMessage += `🚨 *Action Required: Drawing and Cabin Design Approval*\n\n`;
    bdmMessage += `• Project: *${project.projectName}* (${project.projectId})\n`;
    bdmMessage += `• Customer: ${customerName}\n`;
    bdmMessage += `• Site Address: ${project.siteAddress || 'Site Location'}\n`;
    bdmMessage += `• Lift Model: ${project.liftModel || 'Alpha Elevator'}\n`;
    bdmMessage += `• Current Stage: *Drawing and Cabin Design Approval*\n\n`;
    bdmMessage += `The drawing and cabin design has been finalized. Please follow up with the client to review and secure their formal design approval so production can begin.\n\n`;
    if (project.drawingUrl) {
      const fullDrawingUrl = project.drawingUrl.startsWith('http')
        ? project.drawingUrl
        : `${config.frontendUrl || 'http://localhost:3000'}${project.drawingUrl}`;
      bdmMessage += `📄 Drawing Link: ${fullDrawingUrl}\n\n`;
    }
    if (note) {
      bdmMessage += `Note: ${note}\n\n`;
    }
    bdmMessage += `Thank you,\nAlpha Elevators CRM`;

    let sentSuccess = false;
    let providerMessageId: string | undefined;
    let usedProvider = 'WhatsApp Bot';
    let sendError: string | undefined;

    const activeBot = getWhatsAppBotForUser(actorUser);
    const botStatus = activeBot.getStatus();

    // 1. Primary: Dispatch directly via WhatsApp Web Bot (uses Kishore's connected number when Kishore triggers)
    if (botStatus.isConnected) {
      console.log(`[BDMApproval] Dispatching 1-to-1 WhatsApp message to BDM ${bdmName} (+${bdmPhone}) via ${activeBot.getLabel()}`);
      const botRes = await activeBot.sendDirectMessage(bdmPhone, bdmMessage);
      if (botRes.success) {
        sentSuccess = true;
        providerMessageId = botRes.messageId;
        usedProvider = activeBot.getLabel();
        console.log(`[BDMApproval] 1-to-1 message sent directly to BDM (+${bdmPhone}) via ${activeBot.getLabel()}! ID: ${botRes.messageId}`);

        // If local drawing file exists (or can be restored from MongoDB drawingData), also send the actual drawing attachment directly to BDM!
        if (project.drawingUrl) {
          try {
            const filename = path.basename(project.drawingUrl);
            const candidatePath = path.join(ensureUploadsDir(), filename);
            if (!fs.existsSync(candidatePath) && project.drawingData) {
              fs.writeFileSync(candidatePath, Buffer.from(project.drawingData, 'base64'));
            }
            if (fs.existsSync(candidatePath)) {
              await activeBot.sendDirectDocument(
                bdmPhone,
                candidatePath,
                filename,
                `📄 Drawing & Cabin Design Document for ${project.projectName}`
              );
              console.log(`[BDMApproval] Drawing attachment also sent directly to BDM (+${bdmPhone}) via ${activeBot.getLabel()}!`);
            }
          } catch (fileErr: any) {
            console.warn('[BDMApproval] Notice sending drawing file to BDM via Web Bot:', fileErr.message);
          }
        }
      } else {
        sendError = botRes.error || 'Failed to dispatch via WhatsApp Web Bot';
      }
    } else if (config.wati.dryRun) {
      sentSuccess = true;
      providerMessageId = `DRY_BDM_${Date.now()}`;
      usedProvider = 'Dry-Run Bot';
      console.log(`[BDMApproval] [Dry-Run] 1-to-1 message simulated to BDM ${bdmName} (+${bdmPhone})`);
    } else {
      // Graceful fallback to WATI if Web Bot is not connected
      console.warn(`[BDMApproval] WhatsApp Web Bot not connected (${botStatus.status}). Attempting fallback to WATI...`);
      try {
        const textRes = await watiService.sendGroupText({
          groupId: `BDM_${project.projectId}`,
          customerPhone: bdmPhone,
          contactName: bdmName,
          text: bdmMessage,
          targetType: 'DIRECT',
        });
        if (textRes.success) {
          sentSuccess = true;
          providerMessageId = textRes.messageId;
          usedProvider = 'WATI (Fallback)';
        } else {
          sendError = textRes.error || 'WhatsApp Web Bot is not connected. Scan QR code in WhatsApp settings to enable 1-to-1 bot messaging.';
        }
      } catch (watiErr: any) {
        sendError = 'WhatsApp Web Bot is not connected. Scan QR code in WhatsApp settings to enable 1-to-1 bot messaging.';
      }
    }

    await WhatsAppMessageLog.create({
      projectId: project._id,
      groupId: `BDM_${bdmPhone}`,
      messageText: bdmMessage,
      messageType: 'text',
      scheduledAt: new Date(),
      attemptedAt: new Date(),
      sentAt: sentSuccess ? new Date() : undefined,
      providerMessageId,
      status: sentSuccess ? 'SENT' : 'FAILED',
      lastError: sendError,
      attemptCount: 1,
      isDryRun: !botStatus.isConnected && config.wati.dryRun,
    });

    if (sentSuccess) {
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'WHATSAPP_SENT',
        description: `1-to-1 WhatsApp approval request sent to BDM ${bdmName} (+${bdmPhone}) via ${usedProvider} for Drawing and Cabin Design Approval.`,
        userId: currentUserId,
        userName: currentUserName,
      });
    }

    return {
      success: sentSuccess,
      provider: usedProvider,
      messageId: providerMessageId,
      error: sendError,
    };
  } catch (err: any) {
    console.error('[BDMApproval] Error sending 1-to-1 message to BDM:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Automatically dispatches the "Site Visit Scheduled" message to customer's WhatsApp group
 * when site visit schedule date is set.
 */
export async function dispatchSiteVisitScheduledMessage(
  project: any,
  scheduleDateVal: string | Date,
  timeVal?: string | null,
  user?: any
): Promise<{ success: boolean; sentViaBot: boolean; formattedDate: string; formattedTime: string; error?: string }> {
  try {
    // Format Date: e.g. "16 Nov 2026"
    const d = new Date(scheduleDateVal);
    const formattedDate = !isNaN(d.getTime())
      ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : String(scheduleDateVal);

    // Format Time: e.g. "11:00 AM"
    let formattedTime = timeVal?.trim();
    if (!formattedTime) {
      if (typeof scheduleDateVal === 'string' && scheduleDateVal.includes('T')) {
        const timePart = scheduleDateVal.split('T')[1];
        if (timePart && !timePart.startsWith('00:00')) {
          const [hh, mm] = timePart.split(':');
          const hourNum = parseInt(hh, 10);
          const ampm = hourNum >= 12 ? 'PM' : 'AM';
          const hour12 = hourNum % 12 || 12;
          formattedTime = `${String(hour12).padStart(2, '0')}:${mm.slice(0, 2)} ${ampm}`;
        }
      }
    }
    if (!formattedTime) {
      formattedTime = '11:00 AM';
    }

    await ensureProjectCustomerPopulated(project);
    const customer = (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId);
    const customerName = resolveProjectCustomerName(project, customer, 'Customer');

    // Notify assigned TL (e.g. Srinivasan +91 93848 20242) with Site Visit schedule date & time
    const assignedTlName = project.assignedTl || customer?.assignedTl;
    if (assignedTlName) {
      notifyTlOfSiteVisitAssignment({
        tlName: assignedTlName,
        customer,
        project,
        scheduleDate: scheduleDateVal,
        scheduleTime: formattedTime,
        actorUser: user,
      }).catch((tlErr: any) => console.warn('[SiteVisitScheduled] TL notification notice:', tlErr.message));
    }

    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) {
      console.log(`[SiteVisitScheduled] No WhatsApp group linked for project ${project.projectId}`);
      return { success: false, sentViaBot: false, formattedDate, formattedTime, error: 'No WhatsApp group linked' };
    }

    // Idempotency check: don't dispatch duplicate message within 15 seconds
    const recentLog = await WhatsAppMessage.findOne({
      projectId: project._id,
      templateName: 'SITE_VISIT_SCHEDULE_PM',
      createdAt: { $gte: new Date(Date.now() - 15000) },
    });
    if (recentLog) {
      return { success: true, sentViaBot: recentLog.status === 'SENT', formattedDate, formattedTime };
    }

    const defaultTemplate = `Dear Sir/Madam,

Your site visit has been scheduled for [Date] at [Time]. Our technical team will visit the site for measurement and inspection.
Kindly ensure site accessibility during the scheduled time.

Regards,
Alpha Elevators Team`;

    const template = await WhatsAppTemplate.findOne({ templateName: 'SITE_VISIT_SCHEDULE_PM', templateStatus: 'APPROVED' });
    let rawText = template?.bodyText || defaultTemplate;
    if (!rawText.includes('Your site visit has been scheduled for')) {
      rawText = defaultTemplate;
    }

    const messageText = personalizeWhatsAppMessageForCustomer(
      rawText
        .replace(/\[Date\]/gi, formattedDate)
        .replace(/\[Time\]/gi, formattedTime),
      customerName
    );

    const activeBot = getWhatsAppBotForUser(user);
    const botStatus = activeBot.getStatus();
    let sentViaBot = false;
    let providerMsgId = `SV_SCHED_${Date.now()}`;

    if (botStatus.isConnected) {
      const botResult = await activeBot.sendMessageToGroup(inviteTarget, messageText);
      if (botResult.success) {
        sentViaBot = true;
        providerMsgId = botResult.messageId || providerMsgId;
      }
    }

    // Record WhatsApp message log
    await WhatsAppMessageLog.create({
      projectId: project._id,
      groupId: inviteTarget,
      messageText,
      messageType: 'text',
      scheduledAt: new Date(),
      attemptedAt: new Date(),
      sentAt: sentViaBot ? new Date() : undefined,
      providerMessageId: providerMsgId,
      status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
      attemptCount: 1,
      isDryRun: false,
    });

    // Record WhatsAppMessage for UI
    await WhatsAppMessage.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer?._id || project.customerId,
      customerName,
      groupId: inviteTarget,
      templateName: 'SITE_VISIT_SCHEDULE_PM',
      messageType: 'template',
      recipientType: 'group',
      direction: 'OUTGOING',
      messageContent: messageText,
      status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
      isAutomated: true,
      idempotencyKey: `SV_SCHEDULED_${project.projectId}_${Date.now()}`,
    });

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Site visit scheduled notification dispatched to group (${project.whatsappGroupName || inviteTarget}) for ${formattedDate} at ${formattedTime}`,
      userId: user?._id,
      userName: user?.name,
    });
    console.log(`[SiteVisitScheduled] WhatsApp message dispatched for project ${project.projectId}: ${formattedDate} at ${formattedTime}`);

    return { success: true, sentViaBot, formattedDate, formattedTime };
  } catch (err: any) {
    console.error('[SiteVisitScheduled] Failed to dispatch site visit scheduled message:', err);
    return { success: false, sentViaBot: false, formattedDate: '', formattedTime: '', error: err.message };
  }
}

/**
 * Automatically dispatches the "Site Visit Completed" message to customer's WhatsApp group
 * when site measurement is executed.
 */
export async function dispatchSiteVisitCompletedMessage(project: any, user?: any, pdfFilePath?: string) {
  try {
    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
    if (!inviteTarget) {
      console.log(`[SiteVisitCompleted] No WhatsApp group linked for project ${project.projectId}`);
      return;
    }

    const currentHour = new Date().getHours();
    const greeting = currentHour < 12 ? 'Good Morning' : currentHour < 17 ? 'Good Afternoon' : 'Good Evening';

    await ensureProjectCustomerPopulated(project);
    const customer = (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId);
    const customerName = resolveProjectCustomerName(project, customer, 'Customer');

    const defaultMessage = `Dear Sir/Madam,

We have successfully completed the site visit on the scheduled date and shared the site visit report with you in this WhatsApp group.

Kindly review the report. Our team will now initiate the drawing process based on the site measurements.

Thank you for your support and cooperation.

Regards,
Alpha Elevators Team`;

    const template = await WhatsAppTemplate.findOne({ templateName: 'SITE_VISIT_COMPLETED', templateStatus: 'APPROVED' });
    let messageText = personalizeWhatsAppMessageForCustomer(template?.bodyText || defaultMessage, customerName);

    const activeBot = getWhatsAppBotForUser(user);
    const botStatus = activeBot.getStatus();
    let sentViaBot = false;
    let providerMsgId = `SV_${Date.now()}`;

    if (botStatus.isConnected) {
      const botResult = await activeBot.sendMessageToGroup(inviteTarget, messageText);
      if (botResult.success) {
        sentViaBot = true;
        providerMsgId = botResult.messageId || providerMsgId;
      }

      // If a PDF report file is provided, send the document directly to the group
      if (pdfFilePath && fs.existsSync(pdfFilePath)) {
        const fileName = path.basename(pdfFilePath);
        const docRes = await activeBot.sendDocumentToGroup(
          inviteTarget,
          pdfFilePath,
          fileName,
          `📄 Pre-Production Site Visit Report (${project.projectId})`
        );
        if (docRes.success) {
          console.log(`[SiteVisitCompleted] Site visit PDF document successfully posted to group: ${fileName}`);
        } else {
          console.warn(`[SiteVisitCompleted] Notice sending PDF to group:`, docRes.error);
        }
      }
    }

    // Record WhatsApp message log
    await WhatsAppMessageLog.create({
      projectId: project._id,
      groupId: inviteTarget,
      messageText,
      messageType: 'text',
      scheduledAt: new Date(),
      attemptedAt: new Date(),
      sentAt: sentViaBot ? new Date() : undefined,
      providerMessageId: providerMsgId,
      status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
      attemptCount: 1,
      isDryRun: false,
    });

    // Record legacy WhatsAppMessage for UI
    await WhatsAppMessage.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer?._id || project.customerId,
      customerName,
      groupId: inviteTarget,
      templateName: 'SITE_VISIT_COMPLETED',
      messageType: 'template',
      recipientType: 'group',
      direction: 'OUTGOING',
      messageContent: messageText,
      status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
      isAutomated: true,
      idempotencyKey: `SV_COMPLETED_${project.projectId}_${Date.now()}`,
    });

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Site visit completed notification${pdfFilePath ? ' & PDF report' : ''} dispatched to group (${project.whatsappGroupName || inviteTarget})`,
      userId: user?._id,
      userName: user?.name,
    });
    console.log(`[SiteVisitCompleted] WhatsApp message dispatched for project ${project.projectId}`);
  } catch (err: any) {
    console.error('[SiteVisitCompleted] Failed to dispatch site visit completed message:', err);
  }
}

export const projectRouter = Router();

/**
 * GET /api/projects/import-template
 * Downloads sample Excel import template with guidance (Public / Pre-auth for direct download)
 */
projectRouter.get('/import-template', async (_req: Request, res: Response) => {
  try {
    const buffer = generateImportTemplateBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Alpha_CRM_Import_Template.xlsx"');
    return res.send(buffer);
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

projectRouter.use(authenticate);

/**
 * GET /api/projects/backup-excel
 * Downloads a complete date-wise full CRM disaster-recovery Excel backup workbook (.xlsx)
 * that can be directly re-uploaded via POST /api/projects/import-excel to restore all CRM data.
 */
projectRouter.get(
  '/backup-excel',
  authorize('ADMIN', 'CRM', 'TECHNICAL_MANAGER'),
  async (_req: AuthRequest, res: Response) => {
    try {
      const backup = await buildFullCrmBackupWorkbookBuffer(new Date());
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${backup.fileName}"`);
      return res.send(backup.buffer);
    } catch (err: any) {
      console.error('[backup-excel] Error generating full CRM backup:', err);
      return res.status(500).json({ success: false, message: err.message || 'Failed to generate CRM backup' });
    }
  }
);

/**
 * GET /api/projects/backup-status
 * Returns the daily EOD Google Drive backup configuration & latest run status.
 */
projectRouter.get(
  '/backup-status',
  authorize('ADMIN', 'CRM', 'TECHNICAL_MANAGER'),
  (_req: AuthRequest, res: Response) => {
    return res.status(200).json({
      success: true,
      data: getDailyBackupStatus(),
    });
  }
);

/**
 * POST /api/projects/backup-to-drive
 * Immediately generates today's full restore-ready Excel backup and uploads it to Google Drive.
 */
projectRouter.post(
  '/backup-to-drive',
  authorize('ADMIN', 'CRM', 'TECHNICAL_MANAGER'),
  async (_req: AuthRequest, res: Response) => {
    try {
      const result = await runAndUploadDailyCrmBackup('MANUAL');
      return res.status(result.success ? 200 : 500).json({
        success: result.success,
        message: result.driveUploaded
          ? `Backup ${result.fileName} uploaded to Google Drive (${result.driveAction || 'uploaded'})`
          : result.driveConfigured
          ? `Local backup saved, but Google Drive upload failed: ${result.error}`
          : `Local server backup saved (${result.fileName}). Set GOOGLE_DRIVE_BACKUP_WEBHOOK_URL to auto-upload to Google Drive.`,
        data: result,
      });
    } catch (err: any) {
      console.error('[backup-to-drive] Error running manual Drive backup:', err);
      return res.status(500).json({ success: false, message: err.message || 'Failed to run CRM backup' });
    }
  }
);

/**
 * POST /api/projects/import-excel
 * Imports customers and elevator projects from an uploaded Excel (.xlsx, .xls) spreadsheet
 */
projectRouter.post('/import-excel', excelUpload.single('file'), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'Please upload an Excel (.xlsx, .xls) file' });
    }

    const result = await parseAndImportExcel(req.file.buffer, req.user);
    invalidateApiCache();
    return res.status(200).json({
      success: true,
      message: result.message,
      data: result,
    });
  } catch (err: any) {
    console.error('[import-excel] Error importing spreadsheet:', err);
    return res.status(500).json({ success: false, message: err.message || 'Failed to process Excel file' });
  }
});

function parseProjectInputDate(raw?: any): Date | null {
  if (!raw) return null;
  if (raw instanceof Date && !isNaN(raw.getTime())) return raw;
  const s = String(raw).trim();
  if (!s) return null;
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    const d = new Date(parseInt(ymd[1], 10), parseInt(ymd[2], 10) - 1, parseInt(ymd[3], 10), 12, 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }
  const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (dmy) {
    let yr = parseInt(dmy[3], 10);
    if (yr < 100) yr += 2000;
    const d = new Date(yr, parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10), 12, 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }
  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function resolveProjectDateRange(queryParams: any): { start: Date; end: Date } | null {
  const { month, year, fromDate, toDate } = queryParams || {};
  const now = new Date();
  const parseBoundary = (raw: string, isEndOfDay: boolean): Date | null => {
    const s = String(raw || '').trim();
    const ymdMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (ymdMatch) {
      const y = parseInt(ymdMatch[1], 10);
      const m = parseInt(ymdMatch[2], 10) - 1;
      const d = parseInt(ymdMatch[3], 10);
      return isEndOfDay ? new Date(y, m, d, 23, 59, 59, 999) : new Date(y, m, d, 0, 0, 0, 0);
    }
    const parsed = new Date(s);
    if (isNaN(parsed.getTime())) return null;
    if (isEndOfDay) parsed.setHours(23, 59, 59, 999);
    else parsed.setHours(0, 0, 0, 0);
    return parsed;
  };

  if (fromDate || toDate) {
    const start = (fromDate && parseBoundary(String(fromDate), false)) || new Date(0);
    const end = (toDate && parseBoundary(String(toDate), true)) || new Date(2100, 0, 1, 23, 59, 59, 999);
    return { start, end };
  }
  if (month && month !== 'ALL') {
    const mStr = String(month).trim();
    if (mStr === 'THIS_MONTH' || mStr === 'current') {
      const y = now.getFullYear();
      const m = now.getMonth();
      return { start: new Date(y, m, 1, 0, 0, 0, 0), end: new Date(y, m + 1, 0, 23, 59, 59, 999) };
    }
    if (mStr === 'LAST_MONTH' || mStr === 'previous') {
      const y = now.getFullYear();
      const m = now.getMonth() - 1;
      return { start: new Date(y, m, 1, 0, 0, 0, 0), end: new Date(y, m + 1, 0, 23, 59, 59, 999) };
    }
    if (/^\d{4}-\d{1,2}$/.test(mStr)) {
      const [yStr, mVal] = mStr.split('-');
      const y = parseInt(yStr, 10);
      const m = parseInt(mVal, 10) - 1;
      return { start: new Date(y, m, 1, 0, 0, 0, 0), end: new Date(y, m + 1, 0, 23, 59, 59, 999) };
    }
    if (!isNaN(Number(mStr)) && Number(mStr) >= 1 && Number(mStr) <= 12) {
      const m = Number(mStr) - 1;
      const y = year ? Number(year) : now.getFullYear();
      return { start: new Date(y, m, 1, 0, 0, 0, 0), end: new Date(y, m + 1, 0, 23, 59, 59, 999) };
    }
  }
  if (year && year !== 'ALL' && !isNaN(Number(year))) {
    const y = Number(year);
    return { start: new Date(y, 0, 1, 0, 0, 0, 0), end: new Date(y, 11, 31, 23, 59, 59, 999) };
  }
  return null;
}

function buildOrderDateRangeClause(dateRange: { start: Date; end: Date }): Record<string, any> {
  return {
    $or: [
      { orderDate: { $gte: dateRange.start, $lte: dateRange.end } },
      {
        $and: [
          { $or: [{ orderDate: { $exists: false } }, { orderDate: null }] },
          { createdAt: { $gte: dateRange.start, $lte: dateRange.end } },
        ],
      },
    ],
  };
}

/**
 * GET /api/projects
 */
projectRouter.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const cacheKey = `projects:list:${req.user?._id || 'anon'}:${req.user?.role || ''}:${JSON.stringify(req.query || {})}`;
    const result = await getOrSetApiCache(cacheKey, 30 * 1000, async () => {
      const { status, paymentStatus, search, updateDue, employee, liftModel } = req.query;
      const query: any = {};
      const andConditions: any[] = [];

      if (req.user?.role === 'BDM') {
        const bdmConditions: any[] = [{ bdmId: req.user._id }];
        if (req.user.name) {
          bdmConditions.push({ assignedEmployee: new RegExp(`^${req.user.name.trim()}$`, 'i') });
        }
        if (req.user.phone) {
          const cleanPhone = req.user.phone.replace(/\D/g, '').slice(-10);
          if (cleanPhone) {
            bdmConditions.push({ bdmPhone: new RegExp(cleanPhone) });
          }
        }
        andConditions.push({ $or: bdmConditions });
      }

      if (isTlUser(req.user)) {
        const tlRegex = getTlRegexForUser(req.user);
        if (tlRegex) {
          const custConditions: any[] = [
            { assignedTl: tlRegex },
          ];
          if (req.user?._id) {
            custConditions.push({ assignedTlId: req.user._id });
          }
          const matchingCustomers = await Customer.find({ $or: custConditions }).select('_id').lean();
          const custIds = matchingCustomers.map((c) => c._id);

          const tlConditions: any[] = [
            { assignedTl: tlRegex },
            { customerId: { $in: custIds } },
          ];
          if (req.user?._id) {
            tlConditions.push({ assignedTlId: req.user._id });
          }

          andConditions.push({ $or: tlConditions });
        }
      }

      if (status && typeof status === 'string') {
        if (status.includes(',')) {
          query.projectStatus = { $in: status.split(',') };
        } else if (status === 'HANDOVER') {
          query.projectStatus = { $in: ['TESTING', 'COMPLETED'] };
        } else if (status === 'ACTIVE') {
          query.projectStatus = { $nin: ['TESTING', 'COMPLETED', 'CANCELLED'] };
        } else {
          query.projectStatus = status;
        }
      } else if (req.query.excludeHandover === 'true') {
        query.projectStatus = { $nin: ['TESTING', 'COMPLETED', 'CANCELLED'] };
      }

      if (paymentStatus && typeof paymentStatus === 'string') {
        if (paymentStatus.includes(',')) {
          query.paymentStatus = { $in: paymentStatus.split(',') };
        } else if (paymentStatus === 'AWAITING' || paymentStatus === 'PENDING_PARTIAL') {
          query.paymentStatus = { $in: ['PENDING', 'PARTIAL_PAID'] };
        } else {
          query.paymentStatus = paymentStatus;
        }
      }

      if (req.query.crmRequested === 'true') {
        query['paymentRequest.status'] = 'REQUESTED';
      }

      if (employee && typeof employee === 'string') {
        const escapedEmp = employee.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const empRegex = new RegExp(`^${escapedEmp}$`, 'i');
        andConditions.push({
          $or: [
            { assignedEmployee: empRegex },
            { projectExecutive: empRegex },
            { projectManager: empRegex },
          ],
        });
      }

      if (liftModel && typeof liftModel === 'string' && liftModel.trim()) {
        query.liftModel = liftModel.trim();
      }

      const projectDateRange = resolveProjectDateRange(req.query);
      if (projectDateRange) {
        andConditions.push(buildOrderDateRangeClause(projectDateRange));
      }

      if (updateDue === 'today') {
        query.projectStatus = { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] };
      }

      if (search && typeof search === 'string' && search.trim()) {
        const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(escapedSearch, 'i');
        const matchingSearchCustomers = await Customer.find({
          $or: [
            { fullName: searchRegex },
            { customerId: searchRegex },
            { phoneNumber: searchRegex },
            { whatsappNumber: searchRegex },
            { email: searchRegex },
          ],
        })
          .select('_id')
          .lean();
        const matchingSearchCustomerIds = matchingSearchCustomers.map((c) => c._id);

        andConditions.push({
          $or: [
            { projectName: searchRegex },
            { projectId: searchRegex },
            { liftModel: searchRegex },
            { siteAddress: searchRegex },
            ...(matchingSearchCustomerIds.length > 0 ? [{ customerId: { $in: matchingSearchCustomerIds } }] : []),
          ],
        });
      }

      if (andConditions.length > 0) {
        query.$and = andConditions;
      }

      // Run Project.find, Customer.find, and Quotation.find in parallel with batchSize(1000) to avoid sequential populate & getMore round-trips
      const [rawProjects, allCustomers, linkedQuotations] = await Promise.all([
        Project.find(query)
          .select('-drawingData -installationStages')
          .sort({ createdAt: -1 })
          .batchSize(1000)
          .lean(),
        Customer.find({})
          .select('-documents.data')
          .batchSize(1000)
          .lean(),
        Quotation.find({
          $or: [
            { status: 'CRM_APPROVED' },
            { createdProjectId: { $exists: true, $ne: null } },
            { createdProjectCode: { $exists: true, $nin: ['', null] } },
            { createdCustomerId: { $exists: true, $ne: null } },
            { createdCustomerCode: { $exists: true, $nin: ['', null] } },
          ],
        })
          .select(
            'offerNo stage status customerName customerPhone createdAt createdProjectId createdProjectCode createdCustomerId createdCustomerCode data.offerDate data.clientSignDate data.alphaSignDate data.deliveryTime data.deliveryDays data.deliveryApprovalDays data.deliveryApprovalStatus data.warranty data.motorWarranty data.manufacturingWarranty data.freeMaintenance'
          )
          .sort({ stage: -1, updatedAt: -1 })
          .batchSize(1000)
          .lean(),
      ]);

      const customerMap = new Map<string, any>();
      for (const c of allCustomers) {
        customerMap.set(String(c._id), c);
      }

      const quotationByProjectId = new Map<string, any>();
      const quotationByProjectCode = new Map<string, any>();
      const quotationByCustomerId = new Map<string, any>();
      const quotationByCustomerCode = new Map<string, any>();

      for (const q of linkedQuotations) {
        if (q.createdProjectId && !quotationByProjectId.has(String(q.createdProjectId))) {
          quotationByProjectId.set(String(q.createdProjectId), q);
        }
        if (q.createdProjectCode && !quotationByProjectCode.has(String(q.createdProjectCode).toUpperCase())) {
          quotationByProjectCode.set(String(q.createdProjectCode).toUpperCase(), q);
        }
        if (q.createdCustomerId && !quotationByCustomerId.has(String(q.createdCustomerId))) {
          quotationByCustomerId.set(String(q.createdCustomerId), q);
        }
        if (q.createdCustomerCode && !quotationByCustomerCode.has(String(q.createdCustomerCode).toUpperCase())) {
          quotationByCustomerCode.set(String(q.createdCustomerCode).toUpperCase(), q);
        }
      }

      let projects: any[] = rawProjects.map((p: any) => {
        const custObj = (p.customerId && customerMap.get(String(p.customerId))) || p.customerId || null;
        const custIdStr = String(custObj?._id || p.customerId || '');
        const custCodeStr = String(custObj?.customerId || p.customerCode || '').toUpperCase();
        const projIdStr = String(p._id || '');
        const projCodeStr = String(p.projectId || '').toUpperCase();

        const matchedQuote =
          (projIdStr && quotationByProjectId.get(projIdStr)) ||
          (projCodeStr && quotationByProjectCode.get(projCodeStr)) ||
          (custIdStr && quotationByCustomerId.get(custIdStr)) ||
          (custCodeStr && quotationByCustomerCode.get(custCodeStr)) ||
          null;

        const qData = matchedQuote?.data || {};
        const resolvedWarranty =
          p.amcWarranty ||
          (matchedQuote
            ? qData.warranty ||
              'Lifetime- MOTOR WARRANTY, 5 years - manufacturing warranty + 1 Years Free Maintenance'
            : undefined);

        const isLinkedQuotationProject = Boolean(
          p.quotationOfferNo ||
            (matchedQuote &&
              ((projIdStr && String(matchedQuote.createdProjectId || '') === projIdStr) ||
                (projCodeStr && String(matchedQuote.createdProjectCode || '').toUpperCase() === projCodeStr)))
        );
        const quotationOrderDate = matchedQuote
          ? parseProjectInputDate(qData.offerDate) ||
            parseProjectInputDate(qData.clientSignDate) ||
            parseProjectInputDate(qData.alphaSignDate) ||
            matchedQuote.createdAt
          : undefined;
        const isDefaultOrderDate =
          !p.orderDate ||
          (p.createdAt &&
            Math.abs(new Date(p.orderDate).getTime() - new Date(p.createdAt).getTime()) < 5000);
        const resolvedOrderDate =
          isLinkedQuotationProject && isDefaultOrderDate && quotationOrderDate
            ? quotationOrderDate
            : p.orderDate || quotationOrderDate || p.createdAt;

        const resolvedQuoteDeliveryDays = matchedQuote
          ? (qData.deliveryApprovalStatus === 'APPROVED' && Number(qData.deliveryApprovalDays) > 0
              ? Number(qData.deliveryApprovalDays)
              : undefined) ||
            (typeof qData.deliveryTime === 'string' && qData.deliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i)
              ? Number(qData.deliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i)[1])
              : undefined) ||
            (Number(qData.deliveryDays) > 0 ? Number(qData.deliveryDays) : undefined)
          : undefined;
        const resolvedQuoteDeliveryTime = matchedQuote
          ? (typeof qData.deliveryTime === 'string' && qData.deliveryTime.trim()
              ? qData.deliveryTime.trim()
              : resolvedQuoteDeliveryDays
              ? `${resolvedQuoteDeliveryDays} days post confirmation on drawings and finishes.`
              : undefined)
          : undefined;

        return {
          ...p,
          orderDate: resolvedOrderDate,
          materialDeliveryTime: p.materialDeliveryTime || resolvedQuoteDeliveryTime || undefined,
          quotationDeliveryTime: resolvedQuoteDeliveryTime,
          quotationDeliveryDays: resolvedQuoteDeliveryDays,
          customerId: custObj,
          amcWarranty: resolvedWarranty,
          motorWarranty: p.motorWarranty || (matchedQuote ? qData.motorWarranty || 'Lifetime' : undefined),
          manufacturingWarranty:
            p.manufacturingWarranty || (matchedQuote ? qData.manufacturingWarranty || '5 years' : undefined),
          freeMaintenance: p.freeMaintenance || (matchedQuote ? qData.freeMaintenance || '1 Years' : undefined),
          amcSource: p.amcSource || (matchedQuote ? 'QUOTATION' : undefined),
          quotationOfferNo: p.quotationOfferNo || matchedQuote?.offerNo || undefined,
        };
      });

      if (isTlUser(req.user)) {
        projects = projects.filter((p: any) => isProjectAccessibleByTl(p, req.user));
      }

      for (const p of projects) {
        autoFillExecutedDatesForCompletedStages(p);
      }

      if (updateDue === 'today') {
        const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
        const now = new Date();
        const istNow = new Date(now.getTime() + IST_OFFSET_MS);
        const startOfTodayIST = new Date(
          Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) - IST_OFFSET_MS
        );
        const endOfTodayIST = new Date(startOfTodayIST.getTime() + 24 * 60 * 60 * 1000 - 1);
        const startOfTomorrowIST = new Date(startOfTodayIST.getTime() + 24 * 60 * 60 * 1000);
        const endOfTomorrowIST = new Date(startOfTomorrowIST.getTime() + 24 * 60 * 60 * 1000 - 1);
        const in7DaysIST = new Date(endOfTodayIST.getTime() + 7 * 24 * 60 * 60 * 1000);
        const scheduled = collectScheduledWhatsAppActions(projects, {
          startOfTodayIST,
          endOfTodayIST,
          startOfTomorrowIST,
          endOfTomorrowIST,
          in7DaysIST,
        });
        const dueIdSet = new Set(scheduled.today.map((item) => String(item.project._id)));
        projects = projects.filter((p: any) => dueIdSet.has(String(p._id)));
      }

      return projects;
    });

    return res.json({ success: true, count: result.length, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/projects
 */
projectRouter.post('/', authorize('ADMIN', 'CRM', 'MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    const {
      customerId,
      projectName,
      siteAddress,
      googleMapsLink,
      liftModel,
      liftType,
      numberOfFloors,
      shaftModel,
      liftAmount = 0,
      liftBaseAmount,
      liftDiscountAmount,
      shaftAmount = 0,
      shaftBaseAmount,
      shaftDiscountAmount,
      orderValue,
      advancePercentage,
      advanceAmount: manualAdvanceAmount,
      productionPaymentPercent = 40,
      readinessNotificationPercent = 20,
      dispatchMaterialsPercent = 5,
      afterInstallationPercent = 5,
      orderDate,
      expectedDeliveryDate,
      assignedEmployee,
      projectManager,
      updateFrequencyDays = 20,
      whatsappGroupId,
      notes,
    } = req.body;

    const customer = await Customer.findById(customerId);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const effectiveAddress = (siteAddress || googleMapsLink || customer.address || '').trim();

    if (!customerId || !projectName || !effectiveAddress || !orderValue) {
      return res.status(400).json({
        success: false,
        message: 'Customer, project name, site address or map link, and order value are required',
      });
    }

    const resolvedGoogleMapsLink = (
      googleMapsLink ||
      customer.googleMapsLink ||
      (effectiveAddress.startsWith('http') || effectiveAddress.includes('maps') ? effectiveAddress : undefined)
    )?.trim();

    const projectId = await getNextProjectId();

    const numOrderValue = Number(orderValue);
    let advanceAmount = 0;
    let numAdvPct = 0;

    if (manualAdvanceAmount !== undefined && manualAdvanceAmount !== '' && manualAdvanceAmount !== null) {
      advanceAmount = Number(manualAdvanceAmount);
      numAdvPct = numOrderValue > 0 ? Math.round((advanceAmount / numOrderValue) * 100) : 0;
    } else if (advancePercentage !== undefined && advancePercentage !== '' && advancePercentage !== null) {
      numAdvPct = Number(advancePercentage);
      advanceAmount = Math.round((numOrderValue * numAdvPct) / 100);
    }

    // Next update date defaulted to frequency days from now
    const nextUpdate = calculateNextUpdateDate(Number(updateFrequencyDays), new Date());
    const resolvedOrderDate = parseProjectInputDate(orderDate) || new Date();

    const newProject = await Project.create({
      projectId,
      customerId: customer._id,
      customerCode: customer.customerId,
      projectName: projectName.trim(),
      siteAddress: effectiveAddress,
      googleMapsLink: resolvedGoogleMapsLink,
      liftModel: liftModel || 'Hydraulic Home Series',
      liftType: liftType || 'Home Lift',
      numberOfFloors,
      shaftModel: shaftModel?.trim(),
      liftAmount: Number(liftAmount),
      liftBaseAmount: liftBaseAmount !== undefined && liftBaseAmount !== '' ? Number(liftBaseAmount) : undefined,
      liftDiscountAmount: liftDiscountAmount !== undefined && liftDiscountAmount !== '' ? Number(liftDiscountAmount) : undefined,
      shaftAmount: Number(shaftAmount),
      shaftBaseAmount: shaftBaseAmount !== undefined && shaftBaseAmount !== '' ? Number(shaftBaseAmount) : undefined,
      shaftDiscountAmount: shaftDiscountAmount !== undefined && shaftDiscountAmount !== '' ? Number(shaftDiscountAmount) : undefined,
      orderValue: numOrderValue,
      advancePercentage: numAdvPct,
      productionPaymentPercent: Number(productionPaymentPercent),
      readinessNotificationPercent: Number(readinessNotificationPercent),
      dispatchMaterialsPercent: Number(dispatchMaterialsPercent),
      afterInstallationPercent: Number(afterInstallationPercent),
      advanceAmount,
      totalPaid: 0,
      balanceAmount: numOrderValue,
      paymentStatus: 'PENDING',
      orderDate: resolvedOrderDate,
      expectedDeliveryDate: expectedDeliveryDate ? (parseProjectInputDate(expectedDeliveryDate) || new Date(expectedDeliveryDate)) : (() => {
        const d = new Date(resolvedOrderDate);
        d.setDate(d.getDate() + 120);
        return d;
      })(),
      projectStatus: 'PAYMENT_RECEIVED',
      assignedEmployee: assignedEmployee || req.user?.name,
      projectManager,
      bdmId: customer.bdmId,
      bdmPhone: customer.bdmPhone,
      assignedTl: customer.assignedTl,
      assignedTlId: customer.assignedTlId,
      notes,
      whatsappGroupId: whatsappGroupId ? whatsappGroupId.trim() : undefined,
      whatsappGroupName: whatsappGroupId ? `${projectName.trim()} — Alpha Updates` : undefined,
      automationEnabled: true,
      updateFrequencyDays: Number(updateFrequencyDays),
      nextUpdateAt: nextUpdate,
    });

    // Link WhatsApp Channel if provided
    if (whatsappGroupId && String(whatsappGroupId).trim()) {
      const cleanWaTarget = String(whatsappGroupId).trim();
      const isInviteUrl = /chat\.whatsapp\.com/i.test(cleanWaTarget);
      const shouldSendWelcome = await resolveShouldSendWelcomeMessage(
        req.body.sendWelcomeMessage !== undefined ? req.body.sendWelcomeMessage : req.body.autoWelcomeEnabled
      );

      if (isInviteUrl) {
        if (!newProject.whatsapp) {
          newProject.whatsapp = {
            provider: 'WATI',
            groupId: cleanWaTarget,
            groupName: `${projectName.trim()} — Alpha Updates`,
            inviteLink: cleanWaTarget,
            botPhoneNumber: '+91 93848 20316',
            invitationStatus: 'ACCEPTED',
            groupStatus: 'ACTIVE',
            updatesEnabled: true,
            autoWelcomeEnabled: shouldSendWelcome,
            welcomeMessageSent: false,
            paused: false,
            intervalDays: Number(updateFrequencyDays) || 15,
            nextUpdateAt: nextUpdate,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        } else {
          newProject.whatsapp.inviteLink = cleanWaTarget;
          newProject.whatsapp.autoWelcomeEnabled = shouldSendWelcome;
        }
        await newProject.save();
      }

      await WhatsAppChannel.create({
        whatsappGroupId: cleanWaTarget,
        groupName: `${projectName.trim()} — Alpha Updates`,
        ...(isInviteUrl ? { groupInviteLink: cleanWaTarget } : {}),
        projectId: newProject._id,
        projectCode: projectId,
        customerId: customer._id,
        customerName: customer.fullName,
        groupStatus: 'ACTIVE',
        automationEnabled: true,
        updateFrequencyDays: Number(updateFrequencyDays),
        nextUpdateDate: nextUpdate,
        participants: [
          { phoneNumber: customer.phoneNumber, name: customer.fullName, role: 'MEMBER' },
        ],
      });

      if (shouldSendWelcome && (isInviteUrl || cleanWaTarget.endsWith('@g.us'))) {
        const welcomeRes = await dispatchWhatsAppGroupWelcomeMessage(newProject, customer, cleanWaTarget, req.user).catch((err) => {
          console.warn('[ProjectCreate] Welcome message notice:', err.message);
          return null;
        });
        if (welcomeRes?.success && newProject.whatsapp) {
          newProject.whatsapp.welcomeMessageSent = true;
          newProject.whatsapp.welcomeMessageSentAt = new Date();
          await newProject.save();
        }
      }
    }

    // Log Activity
    await logProjectActivity({
      projectId: newProject._id,
      projectCode: projectId,
      type: 'STATUS_CHANGE',
      description: `Project ${projectId} created. 30% advance received. Initial status set to PAYMENT_RECEIVED.`,
      userId: req.user?._id,
      userName: req.user?.name,
    });

    invalidateApiCache('projects:');
    return res.status(201).json({ success: true, data: newProject });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET / POST /api/projects/export-excel
 * Exports filter-wise or full raw data in Excel (.xlsx) format:
 * All Stages (Raw Data), Current Stage Summary, Installation Programme Stages, and optional Filter Summary
 */
const handleExportProjectsExcel = async (req: AuthRequest, res: Response) => {
  try {
    const rawParams: any = { ...(req.query || {}), ...(req.body && typeof req.body === 'object' ? req.body : {}) };
    const { status, paymentStatus, search, employee, tl, liftModel, filterSummary } = rawParams;
    const excludeHandoverFlag = rawParams.excludeHandover === true || rawParams.excludeHandover === 'true';
    const rawProjectIds = rawParams.projectIds;
    const hasExplicitProjectIds =
      rawProjectIds !== undefined &&
      rawProjectIds !== null &&
      (Array.isArray(rawProjectIds) || (typeof rawProjectIds === 'string' && rawProjectIds.trim() !== ''));

    const parsedProjectObjectIds: Types.ObjectId[] = [];
    if (hasExplicitProjectIds) {
      const idItems = Array.isArray(rawProjectIds)
        ? rawProjectIds
        : String(rawProjectIds)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
      for (const idStr of idItems) {
        if (Types.ObjectId.isValid(String(idStr))) {
          parsedProjectObjectIds.push(new Types.ObjectId(String(idStr)));
        }
      }
    }

    const query: any = {};
    const andConditions: any[] = [];

    if (req.user?.role === 'BDM') {
      const bdmConditions: any[] = [{ bdmId: req.user._id }];
      if (req.user.name) {
        bdmConditions.push({ assignedEmployee: new RegExp(`^${req.user.name.trim()}$`, 'i') });
      }
      if (req.user.phone) {
        const cleanPhone = req.user.phone.replace(/\D/g, '').slice(-10);
        if (cleanPhone) {
          bdmConditions.push({ bdmPhone: new RegExp(cleanPhone) });
        }
      }
      andConditions.push({ $or: bdmConditions });
    }

    if (isTlUser(req.user)) {
      const tlRegex = getTlRegexForUser(req.user);
      if (tlRegex) {
        const custConditions: any[] = [
          { assignedTl: tlRegex },
        ];
        if (req.user?._id) {
          custConditions.push({ assignedTlId: req.user._id });
        }
        const matchingCustomers = await Customer.find({ $or: custConditions }).select('_id').lean();
        const custIds = matchingCustomers.map((c) => c._id);

        const tlConditions: any[] = [
          { assignedTl: tlRegex },
          { customerId: { $in: custIds } },
        ];
        if (req.user?._id) {
          tlConditions.push({ assignedTlId: req.user._id });
        }

        andConditions.push({ $or: tlConditions });
      }
    }

    if (hasExplicitProjectIds) {
      andConditions.push({ _id: { $in: parsedProjectObjectIds } });
    } else {
      if (status && typeof status === 'string') {
        if (status.includes(',')) {
          const statuses = status.split(',');
          const expandedStatuses = new Set<string>();
          statuses.forEach((st) => {
            const trimmed = st.trim();
            expandedStatuses.add(trimmed);
            if (trimmed === 'DISPATCH' || trimmed === 'MATERIAL_DISPATCHED') {
              expandedStatuses.add('DISPATCH');
              expandedStatuses.add('MATERIAL_DISPATCHED');
            }
            if (trimmed === 'MANUFACTURING' || trimmed === 'PRODUCTION_IN_PROGRESS') {
              expandedStatuses.add('MANUFACTURING');
              expandedStatuses.add('PRODUCTION_IN_PROGRESS');
            }
            if (trimmed === 'MATERIAL_DELIVERY') {
              expandedStatuses.add('MATERIAL_DELIVERY');
            }
          });
          query.projectStatus = { $in: Array.from(expandedStatuses) };
        } else if (status === 'HANDOVER') {
          query.projectStatus = { $in: ['TESTING', 'COMPLETED'] };
        } else if (status === 'ACTIVE') {
          query.projectStatus = { $nin: ['TESTING', 'COMPLETED', 'CANCELLED'] };
        } else if (status === 'DISPATCH' || status === 'MATERIAL_DISPATCHED') {
          query.projectStatus = { $in: ['DISPATCH', 'MATERIAL_DISPATCHED'] };
        } else if (status === 'MANUFACTURING' || status === 'PRODUCTION_IN_PROGRESS') {
          query.projectStatus = { $in: ['MANUFACTURING', 'PRODUCTION_IN_PROGRESS'] };
        } else {
          query.projectStatus = status;
        }
      } else if (excludeHandoverFlag) {
        query.projectStatus = { $nin: ['TESTING', 'COMPLETED', 'CANCELLED'] };
      }

      if (paymentStatus && typeof paymentStatus === 'string') {
        if (paymentStatus.includes(',')) {
          query.paymentStatus = { $in: paymentStatus.split(',') };
        } else if (paymentStatus === 'AWAITING' || paymentStatus === 'PENDING_PARTIAL') {
          query.paymentStatus = { $in: ['PENDING', 'PARTIAL_PAID'] };
        } else {
          query.paymentStatus = paymentStatus;
        }
      }

      if (employee && typeof employee === 'string') {
        const escapedEmp = employee.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const empRegex = new RegExp(`^${escapedEmp}$`, 'i');
        andConditions.push({
          $or: [
            { assignedEmployee: empRegex },
            { projectExecutive: empRegex },
            { projectManager: empRegex },
          ],
        });
      }

      if (liftModel && typeof liftModel === 'string' && liftModel.trim()) {
        query.liftModel = liftModel.trim();
      }

      if (search && typeof search === 'string' && search.trim()) {
        const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(escapedSearch, 'i');
        const matchingSearchCustomers = await Customer.find({
          $or: [
            { fullName: searchRegex },
            { customerId: searchRegex },
            { phoneNumber: searchRegex },
            { whatsappNumber: searchRegex },
            { email: searchRegex },
            { address: searchRegex },
            { city: searchRegex },
          ],
        })
          .select('_id')
          .lean();
        const matchingSearchCustomerIds = matchingSearchCustomers.map((c) => c._id);

        andConditions.push({
          $or: [
            { projectName: searchRegex },
            { projectId: searchRegex },
            { customerCode: searchRegex },
            { liftModel: searchRegex },
            { siteAddress: searchRegex },
            { vrlLrNumber: searchRegex },
            { trackingNumber: searchRegex },
            { vehicleNumber: searchRegex },
            { transporterName: searchRegex },
            { whatsappGroupId: searchRegex },
            { whatsappGroupName: searchRegex },
            ...(matchingSearchCustomerIds.length > 0 ? [{ customerId: { $in: matchingSearchCustomerIds } }] : []),
          ],
        });
      }
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    const [rawExportProjects, linkedExportQuotations, allExportUsers] = await Promise.all([
      Project.find(query).select('-drawingData').populate('customerId').sort({ createdAt: -1 }),
      Quotation.find({
        $or: [
          { status: 'CRM_APPROVED' },
          { createdProjectId: { $exists: true, $ne: null } },
          { createdProjectCode: { $exists: true, $nin: ['', null] } },
        ],
      })
        .select('offerNo createdAt createdProjectId createdProjectCode bdmId bdmName data.offerDate data.clientSignDate data.alphaSignDate')
        .sort({ stage: -1, updatedAt: -1 })
        .lean(),
      User.find({}).select('_id name role').lean(),
    ]);

    const userNameById = new Map<string, string>();
    for (const u of allExportUsers) {
      if (u?._id && u?.name) {
        userNameById.set(String(u._id), String(u.name).trim());
      }
    }

    const resolveUserName = (ref: any): string => {
      if (!ref) return '';
      if (typeof ref === 'object' && ref.name) return String(ref.name).trim();
      const idKey = typeof ref === 'object' && ref._id ? String(ref._id) : String(ref);
      return userNameById.get(idKey) || '';
    };

    const exportQuoteByProjId = new Map<string, any>();
    const exportQuoteByProjCode = new Map<string, any>();
    for (const q of linkedExportQuotations) {
      if (q.createdProjectId && !exportQuoteByProjId.has(String(q.createdProjectId))) {
        exportQuoteByProjId.set(String(q.createdProjectId), q);
      }
      if (q.createdProjectCode && !exportQuoteByProjCode.has(String(q.createdProjectCode).toUpperCase())) {
        exportQuoteByProjCode.set(String(q.createdProjectCode).toUpperCase(), q);
      }
    }

    // Resolve effective Order Date & Customer's actual BDM consistently
    let projects: any[] = rawExportProjects.map((projDoc: any) => {
      const projObj = projDoc.toObject ? projDoc.toObject() : { ...projDoc };
      const projIdStr = String(projObj._id || '');
      const projCodeStr = String(projObj.projectId || '').toUpperCase();
      const matchedQuote =
        (projIdStr && exportQuoteByProjId.get(projIdStr)) ||
        (projCodeStr && exportQuoteByProjCode.get(projCodeStr)) ||
        null;
      const qData = matchedQuote?.data || {};
      const quotationOrderDate = matchedQuote
        ? parseProjectInputDate(qData.offerDate) ||
          parseProjectInputDate(qData.clientSignDate) ||
          parseProjectInputDate(qData.alphaSignDate) ||
          matchedQuote.createdAt
        : undefined;
      const isLinkedQuoteProject = Boolean(projObj.quotationOfferNo || matchedQuote);
      const isDefaultOrderDate =
        !projObj.orderDate ||
        (projObj.createdAt &&
          Math.abs(new Date(projObj.orderDate).getTime() - new Date(projObj.createdAt).getTime()) < 5000);
      projObj.orderDate =
        isLinkedQuoteProject && isDefaultOrderDate && quotationOrderDate
          ? quotationOrderDate
          : projObj.orderDate || quotationOrderDate || projObj.createdAt;

      // Always prioritize the customer's assigned BDM (customer.bdmId -> project.bdmId -> linked quotation BDM)
      const custObj = (projObj.customerId && typeof projObj.customerId === 'object' ? projObj.customerId : {}) as any;
      const resolvedBdmName =
        resolveUserName(custObj.bdmId) ||
        (custObj.bdmName ? String(custObj.bdmName).trim() : '') ||
        resolveUserName(projObj.bdmId) ||
        (projObj.bdmName ? String(projObj.bdmName).trim() : '') ||
        resolveUserName(matchedQuote?.bdmId) ||
        (matchedQuote?.bdmName ? String(matchedQuote.bdmName).trim() : '') ||
        (custObj.assignedEmployee ? String(custObj.assignedEmployee).trim() : '') ||
        (projObj.assignedEmployee ? String(projObj.assignedEmployee).trim() : '') ||
        'Unassigned';
      projObj.resolvedBdmName = resolvedBdmName;

      return projObj;
    });

    if (isTlUser(req.user)) {
      projects = projects.filter((p) => isProjectAccessibleByTl(p, req.user));
    }

    // Apply Assigned TL filter if provided (when not exporting by explicit projectIds)
    if (!hasExplicitProjectIds && tl && typeof tl === 'string' && tl.trim()) {
      const tlVal = tl.trim().toLowerCase();
      projects = projects.filter((p) => {
        const cust = (p.customerId && typeof p.customerId === 'object' ? p.customerId : {}) as any;
        const projTl = String(p.assignedTl || cust.assignedTl || '').trim();
        if (tlVal === 'unassigned') return !projTl || ['unassigned', 'none', 'null'].includes(projTl.toLowerCase());
        return projTl.toLowerCase() === tlVal;
      });
    }

    // Apply Order Date range filter when not exporting by explicit projectIds
    const exportDateRange = !hasExplicitProjectIds ? resolveProjectDateRange(rawParams) : null;
    if (exportDateRange) {
      projects = projects.filter((p) => {
        const dt = p.orderDate ? new Date(p.orderDate) : p.createdAt ? new Date(p.createdAt) : null;
        if (!dt || isNaN(dt.getTime())) return false;
        return dt.getTime() >= exportDateRange.start.getTime() && dt.getTime() <= exportDateRange.end.getTime();
      });
    }

    const MILESTONE_STAGES = [
      {
        key: 'PAYMENT_RECEIVED',
        label: 'Advance Payment Received',
        aliases: ['PAYMENT_RECEIVED', 'ADVANCE_PAID'],
      },
      {
        key: 'SITE_MEASUREMENT',
        label: 'Site Visit',
        aliases: ['SITE_MEASUREMENT', 'SITE_VISIT'],
      },
      {
        key: 'DESIGN',
        label: 'Drawing and Cabin',
        aliases: ['DESIGN', 'DRAWING_AND_CABIN', 'DRAWING'],
      },
      {
        key: 'CUSTOMER_APPROVAL',
        label: 'Drawing and Cabin Design Approval',
        aliases: ['CUSTOMER_APPROVAL', 'DRAWING_AND_CABIN_DESIGN_APPROVAL'],
      },
      {
        key: 'ENGINEERING',
        label: 'Production Payment',
        aliases: ['ENGINEERING', 'PRODUCTION_PAYMENT'],
      },
      {
        key: 'MANUFACTURING',
        label: 'Production in progress',
        aliases: ['MANUFACTURING', 'PRODUCTION_IN_PROGRESS', 'PRODUCTION'],
      },
      {
        key: 'QUALITY_CHECK',
        label: 'Readiness Payment',
        aliases: ['QUALITY_CHECK', 'READINESS_PAYMENT', 'QC'],
      },
      {
        key: 'DISPATCH',
        label: 'Material ready to Dispatch',
        aliases: ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_READY_TO_DISPATCH', 'READY_TO_DISPATCH'],
      },
      {
        key: 'MATERIAL_IN_TRANSIT',
        label: 'Material in transit',
        aliases: ['MATERIAL_IN_TRANSIT', 'IN_TRANSIT', 'TRANSIT'],
      },
      {
        key: 'DELIVERY',
        label: 'Pre Site Visit',
        aliases: ['DELIVERY', 'PRE_SITE_VISIT', 'PRE_SITEVISIT'],
      },
      {
        key: 'MATERIAL_DELIVERY',
        label: 'Material Delivered',
        aliases: ['MATERIAL_DELIVERY', 'MATERIAL_DELIVERED'],
      },
      {
        key: 'INSTALLATION',
        label: 'Installation in Progress',
        aliases: ['INSTALLATION', 'INSTALLATION_IN_PROGRESS'],
      },
      {
        key: 'INSTALLATION_DONE_PAYMENT_PENDING',
        label: 'Installation Done Payment Pending',
        aliases: ['INSTALLATION_DONE_PAYMENT_PENDING', 'INSTALLATION_DONE'],
      },
      {
        key: 'TESTING',
        label: 'Handover',
        aliases: ['TESTING', 'HANDOVER', 'HANDOVER_PAYMENT_PENDING'],
      },
      {
        key: 'COMPLETED',
        label: 'Project Completed',
        aliases: ['COMPLETED', 'PROJECT_COMPLETED'],
      },
    ];

    const formatStageLabel = (status: string | undefined): string => {
      if (!status) return 'N/A';
      if (status === 'PRODUCTION_IN_PROGRESS') return 'Production in progress';
      if (status === 'MATERIAL_DISPATCHED' || status === 'DISPATCH') return 'Material ready to Dispatch';
      if (status === 'MATERIAL_DELIVERY') return 'Material Delivered';
      if (status === 'DELIVERY') return 'Pre Site Visit';
      if (status === 'MATERIAL_IN_TRANSIT') return 'Material in transit';
      if (status === 'INSTALLATION_DONE_PAYMENT_PENDING') return 'Installation Done Payment Pending';
      if (status === 'TESTING') return 'Handover';
      if (status === 'COMPLETED') return 'Project Completed';
      const meta = MILESTONE_STAGES.find((s) => s.key === status || s.aliases.includes(status));
      if (meta) return meta.label;
      return status.replace(/_/g, ' ');
    };

    const formatDate = (val: any): string => {
      if (!val) return '';
      const d = new Date(val);
      if (isNaN(d.getTime())) return '';
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${day}/${month}/${year}`;
    };

    const getStageDates = (p: any, stageKey: string, aliases: string[] = []) => {
      if (!p.stageDates) return null;
      const keysToCheck = [stageKey, ...aliases];
      for (const k of keysToCheck) {
        let val = null;
        if (typeof p.stageDates.get === 'function') {
          val = p.stageDates.get(k);
        } else {
          val = p.stageDates[k];
        }
        if (val && (val.scheduleDate || val.executedDate)) {
          return val;
        }
      }
      for (const k of keysToCheck) {
        const val = typeof p.stageDates.get === 'function' ? p.stageDates.get(k) : p.stageDates[k];
        if (val) return val;
      }
      return null;
    };

    // Sheet 1: All Stages Raw Data
    const rawRows: any[] = [];
    // Sheet 2: Current Stage Summary
    const summaryRows: any[] = [];
    // Sheet 3: Installation Programme Stages
    const installationRows: any[] = [];

    const getAutoColumnWidths = (rows: any[]) => {
      if (!rows || rows.length === 0) return [];
      const colNames = Object.keys(rows[0]);
      return colNames.map((key) => {
        let maxLen = key.length;
        const sampleCount = Math.min(rows.length, 100);
        for (let i = 0; i < sampleCount; i++) {
          const val = rows[i][key];
          const strVal = val !== undefined && val !== null ? String(val) : '';
          if (strVal.length > maxLen) {
            maxLen = strVal.length;
          }
        }
        return { wch: Math.min(Math.max(maxLen + 3, 14), 60) };
      });
    };

    const getEmptyRecord = (withStageCols = false) => {
      const base: Record<string, any> = {
        'Customer Code': '',
        'Customer Name': '',
        'Project Code': '',
        'Project Name': '',
        'Current Stage': '',
      };

      if (withStageCols) {
        base['Stage'] = '';
        base['Schedule Date'] = '';
        base['Executed Date'] = '';
        base['Schedule Time'] = '';
      } else {
        base['Schedule Date'] = '';
        base['Executed Date'] = '';
        base['Schedule Time'] = '';
      }

      base['VRL Tracking Number'] = '';
      base['Phone Number'] = '';
      base['WhatsApp Number'] = '';
      base['Email'] = '';
      base['Door No'] = '';
      base['Street Name'] = '';
      base['Landmark'] = '';
      base['City'] = '';
      base['State'] = '';
      base['Pincode'] = '';
      base['Customer Address'] = '';
      base['Customer Google Maps Link'] = '';
      base['Site Address'] = '';
      base['Site Google Maps Link'] = '';
      base['Lift Model'] = '';
      base['Lift Type'] = '';
      base['Number of Floors'] = '';
      base['Shaft Model'] = '';
      base['Drawing URL'] = '';
      base['Order Value'] = 0;
      base['Discount Amount'] = 0;
      base['Lift Amount'] = 0;
      base['Lift Base Amount'] = 0;
      base['Lift Discount Amount'] = 0;
      base['Shaft Amount'] = 0;
      base['Shaft Base Amount'] = 0;
      base['Shaft Discount Amount'] = 0;
      base['Advance Percentage (%)'] = 0;
      base['Advance Amount'] = 0;
      base['Total Paid'] = 0;
      base['Balance Amount'] = 0;
      base['Payment Status'] = '';
      base['Production Payment (%)'] = 0;
      base['Readiness Notification (%)'] = 0;
      base['Dispatch Materials (%)'] = 0;
      base['After Installation (%)'] = 0;
      base['Payment Request Status'] = '';
      base['Payment Requested Amount'] = 0;
      base['Payment Request Type'] = '';
      base['Payment Requested By'] = '';
      base['Order Date'] = '';
      base['Expected Delivery Date'] = '';
      base['Actual Delivery Date'] = '';
      base['Installation Date'] = '';
      base['Project Created Date'] = '';
      base['Customer Created Date'] = '';
      base['BDM / Sales Staff'] = '';
      base['Assigned Executive'] = '';
      base['Project Manager'] = '';
      base['Project Executive'] = '';
      base['Customer Assigned Employee'] = '';
      base['BDM Phone'] = '';
      base['WhatsApp Opt-In'] = '';
      base['WhatsApp Opt-In Date'] = '';
      base['WhatsApp Opt-In Source'] = '';
      base['WhatsApp Group ID'] = '';
      base['WhatsApp Group Name'] = '';
      base['WhatsApp Automation Enabled'] = '';
      base['Update Frequency (Days)'] = '';
      base['Last Update Date'] = '';
      base['Next Update Date'] = '';
      base['Production Stage'] = '';
      base['Production Timeline Days'] = '';
      base['Escalation Matrix Sent'] = '';
      base['Escalation Matrix Sent Date'] = '';
      base['Pause Reason'] = '';
      base['Postponed Until'] = '';
      base['Customer Type'] = '';
      base['Lead Source'] = '';
      base['Assigned TL'] = '';
      base['AMC / Warranty'] = '';
      base['Old Customer'] = '';
      base['Customer Notes'] = '';
      base['Project Notes'] = '';

      return base;
    };

    for (const p of projects) {
      const rawCust = p.customerId as any;
      if (!rawCust || !rawCust._id || isPlaceholderCustomerName(rawCust.fullName)) {
        await ensureProjectCustomerPopulated(p);
      }
      const customer = (p.customerId as any) || {};
      const customerCode = customer.customerId || p.customerCode || 'N/A';
      const customerName = resolveProjectCustomerName(p, customer, 'N/A');
      const phoneNumber = customer.phoneNumber || '';
      const whatsappNumber = customer.whatsappNumber || customer.phoneNumber || '';
      const email = customer.email || '';
      const customerType = customer.customerType || 'Residential';
      const leadSource = customer.leadSource || '';
      const doorNo = customer.doorNo || '';
      const streetName = customer.streetName || '';
      const landmark = customer.landmark || '';
      const city = customer.city || '';
      const state = customer.state || '';
      const pincode = customer.pincode || '';
      const customerAddress = customer.address || '';
      const customerGoogleMapsLink = customer.googleMapsLink || '';
      const whatsappOptIn = customer.whatsappOptIn !== undefined ? (customer.whatsappOptIn ? 'Yes' : 'No') : '';
      const whatsappOptInDate = customer.optInDate ? formatDate(customer.optInDate) : '';
      const whatsappOptInSource = customer.optInSource || '';
      const isOldCustomer = customer.isOldCustomer ? 'Yes' : 'No';
      const customerNotes = customer.notes || '';
      const customerCreatedAt = customer.createdAt ? formatDate(customer.createdAt) : '';

      const projectCode = p.projectId || 'N/A';
      const projectName = p.projectName || 'Elevator Project';
      const siteAddress = p.siteAddress || customer.address || '';
      const siteGoogleMapsLink = p.googleMapsLink || '';
      const liftModel = p.liftModel || 'Elevator';
      const liftType = p.liftType || '';
      const numberOfFloors = p.numberOfFloors || '';
      const shaftModel = p.shaftModel || '';
      const trackingNumber = p.vrlLrNumber || p.trackingNumber || '';
      const curStageLabel = formatStageLabel(p.projectStatus);
      const drawingUrl = p.drawingUrl
        ? (p.drawingUrl.startsWith('http') ? p.drawingUrl : `${config.frontendUrl || 'http://localhost:3000'}${p.drawingUrl}`)
        : '';

      const orderValue = p.orderValue !== undefined && p.orderValue !== null ? p.orderValue : 0;
      const advancePercentage = p.advancePercentage !== undefined && p.advancePercentage !== null ? p.advancePercentage : 0;
      const advanceAmount = p.advanceAmount !== undefined && p.advanceAmount !== null ? p.advanceAmount : 0;
      const totalPaid = p.totalPaid !== undefined && p.totalPaid !== null ? p.totalPaid : 0;
      const balanceAmount = p.balanceAmount !== undefined && p.balanceAmount !== null ? p.balanceAmount : Math.max(0, orderValue - totalPaid);
      const paymentStatus = p.paymentStatus || 'PENDING';
      const liftAmount = p.liftAmount !== undefined && p.liftAmount !== null ? p.liftAmount : 0;
      const liftBaseAmount = p.liftBaseAmount !== undefined && p.liftBaseAmount !== null ? p.liftBaseAmount : 0;
      const liftDiscountAmount = p.liftDiscountAmount !== undefined && p.liftDiscountAmount !== null ? p.liftDiscountAmount : 0;
      const shaftAmount = p.shaftAmount !== undefined && p.shaftAmount !== null ? p.shaftAmount : 0;
      const shaftBaseAmount = p.shaftBaseAmount !== undefined && p.shaftBaseAmount !== null ? p.shaftBaseAmount : 0;
      const shaftDiscountAmount = p.shaftDiscountAmount !== undefined && p.shaftDiscountAmount !== null ? p.shaftDiscountAmount : 0;
      const discountAmount = Math.max(0, Number(liftDiscountAmount || 0) + Number(shaftDiscountAmount || 0));
      const productionPaymentPercent = p.productionPaymentPercent !== undefined && p.productionPaymentPercent !== null ? p.productionPaymentPercent : 0;
      const readinessNotificationPercent = p.readinessNotificationPercent !== undefined && p.readinessNotificationPercent !== null ? p.readinessNotificationPercent : 0;
      const dispatchMaterialsPercent = p.dispatchMaterialsPercent !== undefined && p.dispatchMaterialsPercent !== null ? p.dispatchMaterialsPercent : 0;
      const afterInstallationPercent = p.afterInstallationPercent !== undefined && p.afterInstallationPercent !== null ? p.afterInstallationPercent : 0;

      const paymentRequestStatus = p.paymentRequest?.status || 'NONE';
      const paymentRequestedAmount = p.paymentRequest?.requestedAmount !== undefined && p.paymentRequest?.requestedAmount !== null ? p.paymentRequest.requestedAmount : 0;
      const paymentRequestType = p.paymentRequest?.paymentType || '';
      const paymentRequestedBy = p.paymentRequest?.requestedBy || '';

      const orderDate = p.orderDate ? formatDate(p.orderDate) : '';
      const expectedDeliveryDate = p.expectedDeliveryDate ? formatDate(p.expectedDeliveryDate) : '';
      const actualDeliveryDate = p.actualDeliveryDate ? formatDate(p.actualDeliveryDate) : '';
      const installationDate = p.installationDate ? formatDate(p.installationDate) : '';
      const projectCreatedAt = p.createdAt ? formatDate(p.createdAt) : '';

      const resolvedBdmName =
        p.resolvedBdmName ||
        resolveUserName(customer.bdmId) ||
        resolveUserName(p.bdmId) ||
        customer.assignedEmployee ||
        p.assignedEmployee ||
        '';
      const assignedExec = p.assignedEmployee || customer.assignedEmployee || p.projectExecutive || '';
      const projectManager = p.projectManager || '';
      const projectExecutive = p.projectExecutive || '';
      const customerAssignedEmp = customer.assignedEmployee || '';
      const bdmPhone = p.bdmPhone || customer.bdmPhone || '';

      const whatsappGroupId = p.whatsappGroupId || p.whatsapp?.groupId || '';
      const whatsappGroupName = p.whatsappGroupName || p.whatsapp?.groupName || '';
      const automationEnabled = p.automationEnabled !== undefined ? (p.automationEnabled ? 'Yes' : 'No') : 'No';
      const updateFrequencyDays = p.updateFrequencyDays || 20;
      const lastUpdateAt = p.lastUpdateAt ? formatDate(p.lastUpdateAt) : '';
      const nextUpdateAt = p.nextUpdateAt ? formatDate(p.nextUpdateAt) : '';
      const productionStage = p.productionStage !== undefined && p.productionStage !== null ? p.productionStage : '';
      const productionTimelineDays = p.productionTimelineDays !== undefined && p.productionTimelineDays !== null ? p.productionTimelineDays : '';
      const escalationMatrixSent = p.escalationMatrixSent !== undefined ? (p.escalationMatrixSent ? 'Yes' : 'No') : 'No';
      const escalationMatrixSentDate = p.escalationMatrixSentAt ? formatDate(p.escalationMatrixSentAt) : '';
      const pauseReason = p.pauseReason || '';
      const postponedUntil = p.postponedUntil ? formatDate(p.postponedUntil) : '';
      const projectNotes = p.notes || '';

      // 1. All Stages Raw Data
      for (const st of MILESTONE_STAGES) {
        const datesObj = getStageDates(p, st.key, st.aliases);
        rawRows.push({
          'Customer Code': customerCode,
          'Customer Name': customerName,
          'Project Code': projectCode,
          'Project Name': projectName,
          'Current Stage': curStageLabel,
          'Stage': st.label,
          'Schedule Date': datesObj?.scheduleDate ? formatDate(datesObj.scheduleDate) : '',
          'Executed Date': datesObj?.executedDate ? formatDate(datesObj.executedDate) : '',
          'Schedule Time': datesObj?.scheduleTime || '',
          'VRL Tracking Number': trackingNumber,
          'Phone Number': phoneNumber,
          'WhatsApp Number': whatsappNumber,
          'Email': email,
          'Door No': doorNo,
          'Street Name': streetName,
          'Landmark': landmark,
          'City': city,
          'State': state,
          'Pincode': pincode,
          'Customer Address': customerAddress,
          'Customer Google Maps Link': customerGoogleMapsLink,
          'Site Address': siteAddress,
          'Site Google Maps Link': siteGoogleMapsLink,
          'Lift Model': liftModel,
          'Lift Type': liftType,
          'Number of Floors': numberOfFloors,
          'Shaft Model': shaftModel,
          'Drawing URL': drawingUrl,
          'Order Value': orderValue,
          'Discount Amount': discountAmount,
          'Lift Amount': liftAmount,
          'Lift Base Amount': liftBaseAmount,
          'Lift Discount Amount': liftDiscountAmount,
          'Shaft Amount': shaftAmount,
          'Shaft Base Amount': shaftBaseAmount,
          'Shaft Discount Amount': shaftDiscountAmount,
          'Advance Percentage (%)': advancePercentage,
          'Advance Amount': advanceAmount,
          'Total Paid': totalPaid,
          'Balance Amount': balanceAmount,
          'Payment Status': paymentStatus,
          'Production Payment (%)': productionPaymentPercent,
          'Readiness Notification (%)': readinessNotificationPercent,
          'Dispatch Materials (%)': dispatchMaterialsPercent,
          'After Installation (%)': afterInstallationPercent,
          'Payment Request Status': paymentRequestStatus,
          'Payment Requested Amount': paymentRequestedAmount,
          'Payment Request Type': paymentRequestType,
          'Payment Requested By': paymentRequestedBy,
          'Order Date': orderDate,
          'Expected Delivery Date': expectedDeliveryDate,
          'Actual Delivery Date': actualDeliveryDate,
          'Installation Date': installationDate,
          'Project Created Date': projectCreatedAt,
          'Customer Created Date': customerCreatedAt,
          'BDM / Sales Staff': resolvedBdmName,
          'Assigned Executive': assignedExec,
          'Project Manager': projectManager,
          'Project Executive': projectExecutive,
          'Customer Assigned Employee': customerAssignedEmp,
          'BDM Phone': bdmPhone,
          'WhatsApp Opt-In': whatsappOptIn,
          'WhatsApp Opt-In Date': whatsappOptInDate,
          'WhatsApp Opt-In Source': whatsappOptInSource,
          'WhatsApp Group ID': whatsappGroupId,
          'WhatsApp Group Name': whatsappGroupName,
          'WhatsApp Automation Enabled': automationEnabled,
          'Update Frequency (Days)': updateFrequencyDays,
          'Last Update Date': lastUpdateAt,
          'Next Update Date': nextUpdateAt,
          'Production Stage': productionStage,
          'Production Timeline Days': productionTimelineDays,
          'Escalation Matrix Sent': escalationMatrixSent,
          'Escalation Matrix Sent Date': escalationMatrixSentDate,
          'Pause Reason': pauseReason,
          'Postponed Until': postponedUntil,
          'Customer Type': customerType,
          'Lead Source': leadSource,
          'Assigned TL': p.assignedTl || customer.assignedTl || '',
          'AMC / Warranty': p.amcWarranty || '',
          'AMC Start Date': p.amcStartDate ? formatDate(p.amcStartDate) : '',
          'AMC Complete Date': p.amcCompleteDate ? formatDate(p.amcCompleteDate) : '',
          'Old Customer': isOldCustomer,
          'Customer Notes': customerNotes,
          'Project Notes': projectNotes,
        });
      }

      // 2. Current Stage Summary
      const curDates = p.projectStatus ? getStageDates(p, p.projectStatus, [
        ...(p.projectStatus === 'MATERIAL_DISPATCHED' ? ['DISPATCH'] : []),
        ...(p.projectStatus === 'DISPATCH' ? ['MATERIAL_DISPATCHED'] : []),
        ...(p.projectStatus === 'PRODUCTION_IN_PROGRESS' ? ['MANUFACTURING'] : []),
        ...(p.projectStatus === 'MANUFACTURING' ? ['PRODUCTION_IN_PROGRESS'] : []),
        ...(p.projectStatus === 'MATERIAL_DELIVERY' ? ['DELIVERY'] : []),
        ...(p.projectStatus === 'DELIVERY' ? ['MATERIAL_DELIVERY'] : []),
      ]) : null;

      summaryRows.push({
        'Customer Code': customerCode,
        'Customer Name': customerName,
        'Project Code': projectCode,
        'Project Name': projectName,
        'Current Stage': curStageLabel,
        'Schedule Date': curDates?.scheduleDate ? formatDate(curDates.scheduleDate) : '',
        'Executed Date': curDates?.executedDate ? formatDate(curDates.executedDate) : '',
        'Schedule Time': curDates?.scheduleTime || '',
        'VRL Tracking Number': trackingNumber,
        'Phone Number': phoneNumber,
        'WhatsApp Number': whatsappNumber,
        'Email': email,
        'Door No': doorNo,
        'Street Name': streetName,
        'Landmark': landmark,
        'City': city,
        'State': state,
        'Pincode': pincode,
        'Customer Address': customerAddress,
        'Customer Google Maps Link': customerGoogleMapsLink,
        'Site Address': siteAddress,
        'Site Google Maps Link': siteGoogleMapsLink,
        'Lift Model': liftModel,
        'Lift Type': liftType,
        'Number of Floors': numberOfFloors,
        'Shaft Model': shaftModel,
        'Drawing URL': drawingUrl,
        'Order Value': orderValue,
        'Discount Amount': discountAmount,
        'Lift Amount': liftAmount,
        'Lift Base Amount': liftBaseAmount,
        'Lift Discount Amount': liftDiscountAmount,
        'Shaft Amount': shaftAmount,
        'Shaft Base Amount': shaftBaseAmount,
        'Shaft Discount Amount': shaftDiscountAmount,
        'Advance Percentage (%)': advancePercentage,
        'Advance Amount': advanceAmount,
        'Total Paid': totalPaid,
        'Balance Amount': balanceAmount,
        'Payment Status': paymentStatus,
        'Production Payment (%)': productionPaymentPercent,
        'Readiness Notification (%)': readinessNotificationPercent,
        'Dispatch Materials (%)': dispatchMaterialsPercent,
        'After Installation (%)': afterInstallationPercent,
        'Payment Request Status': paymentRequestStatus,
        'Payment Requested Amount': paymentRequestedAmount,
        'Payment Request Type': paymentRequestType,
        'Payment Requested By': paymentRequestedBy,
        'Order Date': orderDate,
        'Expected Delivery Date': expectedDeliveryDate,
        'Actual Delivery Date': actualDeliveryDate,
        'Installation Date': installationDate,
        'Project Created Date': projectCreatedAt,
        'Customer Created Date': customerCreatedAt,
        'BDM / Sales Staff': resolvedBdmName,
        'Assigned Executive': assignedExec,
        'Project Manager': projectManager,
        'Project Executive': projectExecutive,
        'Customer Assigned Employee': customerAssignedEmp,
        'BDM Phone': bdmPhone,
        'WhatsApp Opt-In': whatsappOptIn,
        'WhatsApp Opt-In Date': whatsappOptInDate,
        'WhatsApp Opt-In Source': whatsappOptInSource,
        'WhatsApp Group ID': whatsappGroupId,
        'WhatsApp Group Name': whatsappGroupName,
        'WhatsApp Automation Enabled': automationEnabled,
        'Update Frequency (Days)': updateFrequencyDays,
        'Last Update Date': lastUpdateAt,
        'Next Update Date': nextUpdateAt,
        'Production Stage': productionStage,
        'Production Timeline Days': productionTimelineDays,
        'Escalation Matrix Sent': escalationMatrixSent,
        'Escalation Matrix Sent Date': escalationMatrixSentDate,
        'Pause Reason': pauseReason,
        'Postponed Until': postponedUntil,
        'Customer Type': customerType,
        'Lead Source': leadSource,
        'Assigned TL': p.assignedTl || customer.assignedTl || '',
        'AMC / Warranty': p.amcWarranty || '',
        'AMC Start Date': p.amcStartDate ? formatDate(p.amcStartDate) : '',
        'AMC Complete Date': p.amcCompleteDate ? formatDate(p.amcCompleteDate) : '',
        'Old Customer': isOldCustomer,
        'Customer Notes': customerNotes,
        'Project Notes': projectNotes,
      });

      // 3. Installation Programme Stages
      if (p.installationStages && p.installationStages.length > 0) {
        for (const inst of p.installationStages) {
          installationRows.push({
            'Customer Code': customerCode,
            'Customer Name': customerName,
            'Project Code': projectCode,
            'Project Name': projectName,
            'Phone Number': phoneNumber,
            'WhatsApp Number': whatsappNumber,
            'Email': email,
            'Site Address': siteAddress,
            'Lift Model': liftModel,
            'Lift Type': liftType,
            'Number of Floors': numberOfFloors,
            'Shaft Model': shaftModel,
            'Current Stage': curStageLabel,
            'Sl No': inst.slNo,
            'Installation Stage': inst.stageName,
            'Start Date': inst.startDate ? formatDate(inst.startDate) : '',
            'Complete Date': inst.completeDate ? formatDate(inst.completeDate) : '',
            'Status': inst.status || 'PENDING',
            'Duration (Working Days)': inst.durationWorkingDays || '',
            'Delay Reason': inst.delayReason || '',
            'Delay Notes': inst.delayNotes || '',
            'Assigned Executive': assignedExec,
            'Project Manager': projectManager,
            'Project Executive': projectExecutive,
          });
        }
      }
    }

    const appliedFiltersText =
      (typeof filterSummary === 'string' && filterSummary.trim()) ||
      [
        excludeHandoverFlag ? 'Scope: Active Projects (Pre-Handover)' : 'Scope: Active & Handover Projects',
        status ? `Stage: ${formatStageLabel(String(status))}` : null,
        paymentStatus ? `Payment: ${String(paymentStatus)}` : null,
        tl ? `Assigned TL: ${String(tl)}` : null,
        employee ? `Staff / BDM: ${String(employee)}` : null,
        liftModel ? `Lift Model: ${String(liftModel)}` : null,
        rawParams.fromDate || rawParams.toDate
          ? `Order Date: ${rawParams.fromDate || '...'} to ${rawParams.toDate || '...'}`
          : rawParams.month && rawParams.month !== 'ALL'
          ? `Order Month: ${rawParams.month}`
          : null,
        search ? `Search: ${String(search).trim()}` : null,
      ]
        .filter(Boolean)
        .join(' | ');

    const buffer = await buildProjectsMisWorkbookBuffer({
      projects,
      rawRows,
      installationRows,
      milestoneStages: MILESTONE_STAGES,
      appliedFiltersText,
      exportedByName: req.user?.name || req.user?.email || 'Alpha Elevators CRM',
      formatStageLabel,
      formatDate,
      getStageDates,
    });
    const filename = `Alpha_Elevators_MIS_Report_${new Date().toISOString().slice(0, 10)}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buffer);
  } catch (err: any) {
    console.error('[ExportExcel] Error exporting projects:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

projectRouter.get('/export-excel', handleExportProjectsExcel);
projectRouter.post('/export-excel', handleExportProjectsExcel);

/**
 * GET /api/projects/:id
 */
projectRouter.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    if (req.params.id === 'import-template') {
      const buffer = generateImportTemplateBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="Alpha_CRM_Import_Template.xlsx"');
      return res.send(buffer);
    }

    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id).populate('customerId');
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() }).populate('customerId');
    }

    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    if (isProjectAccessibleByTl(project, req.user) === false) {
      return res.status(403).json({ success: false, message: 'Access denied. This project is assigned to another TL.' });
    }

    await ensureProjectCustomerPopulated(project);

    const isDefaultProjectOrderDate =
      !project.orderDate ||
      (project.createdAt &&
        Math.abs(new Date(project.orderDate).getTime() - new Date(project.createdAt).getTime()) < 5000);

    const populatedCust: any =
      project.customerId && typeof project.customerId === 'object' ? project.customerId : null;
    const custIdObj = populatedCust?._id || (Types.ObjectId.isValid(String(project.customerId || '')) ? project.customerId : null);
    const custCodeStr = String(populatedCust?.customerId || project.customerCode || '').trim();
    const custPhoneDigits = String(populatedCust?.phoneNumber || populatedCust?.whatsappNumber || '')
      .replace(/\D/g, '')
      .slice(-10);

    // Extract quotation offerNo from project.quotationOfferNo or notes fallback (e.g. "Quotation AE/QTN/...-4")
    const notesOfferMatch = String(project.notes || '').match(/Quotation\s+([A-Za-z0-9\/_-]+)/i);
    const candidateOfferNo = String(project.quotationOfferNo || notesOfferMatch?.[1] || '').trim();
    const candidateBaseOfferNo = candidateOfferNo ? candidateOfferNo.replace(/-[1234]$/, '').trim() : '';

    const quoteLookupOr: any[] = [{ createdProjectId: project._id }];
    if (candidateOfferNo) quoteLookupOr.push({ offerNo: candidateOfferNo });
    if (candidateBaseOfferNo) quoteLookupOr.push({ baseOfferNo: candidateBaseOfferNo });
    if (project.projectId) quoteLookupOr.push({ createdProjectCode: project.projectId });
    if (custIdObj) quoteLookupOr.push({ createdCustomerId: custIdObj });
    if (custCodeStr) quoteLookupOr.push({ createdCustomerCode: custCodeStr });
    if (custPhoneDigits.length === 10) {
      const flexPhonePattern = custPhoneDigits.split('').join('\\D*') + '\\D*$';
      const phoneRegex = new RegExp(flexPhonePattern);
      quoteLookupOr.push({ customerPhone: phoneRegex });
      quoteLookupOr.push({ 'data.clientPhone': phoneRegex });
    }

    const [candidateQuotes, channel, payments, messages, activities] = await Promise.all([
      Quotation.find({ $or: quoteLookupOr })
        .select(
          'offerNo baseOfferNo stage status createdAt createdProjectId createdProjectCode createdCustomerId createdCustomerCode customerPhone data.offerDate data.clientSignDate data.alphaSignDate data.deliveryDays data.deliveryApprovalDays data.deliveryApprovalStatus data.deliveryTime data.noOfStops data.manualPdfEdits'
        )
        .sort({ stage: -1, updatedAt: -1 })
        .lean(),
      WhatsAppChannel.findOne({ projectId: project._id }).lean(),
      Payment.find({ projectId: project._id }).sort({ paymentDate: -1 }).lean(),
      WhatsAppMessage.find({ projectId: project._id }).sort({ createdAt: -1 }).limit(100).lean(),
      ProjectActivity.find({ projectId: project._id }).sort({ createdAt: -1 }).limit(100).lean(),
    ]);

    // Rank candidate quotations: Direct project/offer match > Customer ID/Code match > Phone match; prefer CRM_APPROVED & highest stage
    const projIdStr = String(project._id);
    const projCodeUpper = String(project.projectId || '').toUpperCase();
    const custIdStr = custIdObj ? String(custIdObj) : '';
    const custCodeUpper = custCodeStr.toUpperCase();
    const offerUpper = candidateOfferNo.toUpperCase();
    const baseOfferUpper = candidateBaseOfferNo.toUpperCase();

    const scoreCandidateQuote = (q: any): number => {
      let score = 0;
      if (q.createdProjectId && String(q.createdProjectId) === projIdStr) score += 1000;
      if (offerUpper && String(q.offerNo || '').toUpperCase() === offerUpper) score += 900;
      if (projCodeUpper && String(q.createdProjectCode || '').toUpperCase() === projCodeUpper) score += 850;
      if (baseOfferUpper && String(q.baseOfferNo || '').toUpperCase() === baseOfferUpper) score += 700;
      if (custIdStr && q.createdCustomerId && String(q.createdCustomerId) === custIdStr) score += 500;
      if (custCodeUpper && String(q.createdCustomerCode || '').toUpperCase() === custCodeUpper) score += 450;
      if (q.status === 'CRM_APPROVED') score += 200;
      score += (Number(q.stage) || 0) * 10;
      return score;
    };

    const linkedQuote: any =
      candidateQuotes && candidateQuotes.length > 0
        ? [...candidateQuotes].sort((a, b) => scoreCandidateQuote(b) - scoreCandidateQuote(a))[0]
        : null;

    const linkedQData: any = linkedQuote?.data || {};
    if (isDefaultProjectOrderDate) {
      const resolvedFallbackOrderDate =
        parseProjectInputDate(linkedQData.offerDate) ||
        parseProjectInputDate(linkedQData.clientSignDate) ||
        parseProjectInputDate(linkedQData.alphaSignDate) ||
        linkedQuote?.createdAt ||
        project.orderDate ||
        project.createdAt;
      if (resolvedFallbackOrderDate) {
        project.orderDate = resolvedFallbackOrderDate;
      }
    }

    if (autoFillExecutedDatesForCompletedStages(project)) {
      project.save().catch(() => { });
    }

    const parseDeliveryDaysText = (raw?: any): number | undefined => {
      if (raw === undefined || raw === null || raw === '') return undefined;
      const directNum = Number(raw);
      if (!isNaN(directNum) && directNum > 0) return Math.round(directNum);
      const match = String(raw).match(/(\d+)\s*(?:working\s*)?days?/i);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (!isNaN(parsed) && parsed > 0) return parsed;
      }
      return undefined;
    };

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

    // Resolve "Time of Material Delivery":
    // 1) If explicitly saved on Project (from CRM auto-approve or Edit Elevator Project), honor project.materialDeliveryTime first!
    // 2) Otherwise pull directly from Quotation Page 5 (manual PDF edits -> data.deliveryTime -> approved fast-track -> data.deliveryDays)
    const savedProjectDeliveryTime =
      typeof project.materialDeliveryTime === 'string' && project.materialDeliveryTime.trim()
        ? project.materialDeliveryTime.trim()
        : undefined;

    const page5ManualText = linkedQuote ? extractPage5ManualDeliveryText(linkedQData.manualPdfEdits) : undefined;
    const rawPage5DeliveryTime =
      page5ManualText ||
      (typeof linkedQData.deliveryTime === 'string' && linkedQData.deliveryTime.trim()
        ? linkedQData.deliveryTime.trim()
        : undefined);

    const quotationDeliveryDays = linkedQuote
      ? (page5ManualText ? parseDeliveryDaysText(page5ManualText) : undefined) ||
        (linkedQData.deliveryApprovalStatus === 'APPROVED'
          ? parseDeliveryDaysText(linkedQData.deliveryApprovalDays)
          : undefined) ||
        parseDeliveryDaysText(rawPage5DeliveryTime) ||
        parseDeliveryDaysText(linkedQData.deliveryDays)
      : undefined;

    const quotationDeliveryTimeText =
      rawPage5DeliveryTime ||
      (quotationDeliveryDays
        ? `${quotationDeliveryDays} days post confirmation on drawings and finishes.`
        : undefined);

    const effectiveMaterialDeliveryTime = savedProjectDeliveryTime || quotationDeliveryTimeText;
    const parsedSavedDays = parseDeliveryDaysText(savedProjectDeliveryTime);

    let expectedDateDiffDays: number | undefined;
    if (project.expectedDeliveryDate && (project.orderDate || project.createdAt)) {
      const diff = Math.round(
        (new Date(project.expectedDeliveryDate).getTime() - new Date(project.orderDate || project.createdAt).getTime()) /
          (1000 * 60 * 60 * 24)
      );
      if (diff > 0 && diff <= 730) expectedDateDiffDays = diff;
    }

    const materialDeliveryDays =
      parsedSavedDays ||
      quotationDeliveryDays ||
      (typeof project.productionTimelineDays === 'number' && project.productionTimelineDays > 0
        ? project.productionTimelineDays
        : undefined) ||
      expectedDateDiffDays ||
      120;

    const projectPayload = project.toObject ? project.toObject() : { ...project };
    projectPayload.orderDate = project.orderDate;
    if (!projectPayload.numberOfFloors && linkedQData.noOfStops) {
      projectPayload.numberOfFloors = linkedQData.noOfStops;
    }
    if (!projectPayload.quotationOfferNo && linkedQuote?.offerNo) {
      projectPayload.quotationOfferNo = linkedQuote.offerNo;
    }
    projectPayload.quotationDeliveryDays = quotationDeliveryDays;
    projectPayload.quotationDeliveryTime = quotationDeliveryTimeText;
    projectPayload.materialDeliveryTime = effectiveMaterialDeliveryTime;
    projectPayload.materialDeliveryDays = materialDeliveryDays;

    return res.json({
      success: true,
      data: {
        project: projectPayload,
        channel,
        payments,
        messages,
        activities,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/projects/:id
 */
projectRouter.put('/:id', authorize('ADMIN', 'CRM', 'MANAGER', 'ACCOUNTANT', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER', 'LOGISTICS', 'LOGISTICS_TL', 'SITE_INSPECTOR'), async (req: AuthRequest, res: Response) => {
  try {
    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    if (req.user?.role === 'LOGISTICS' || req.user?.role === 'LOGISTICS_TL' || req.user?.role === 'SITE_INSPECTOR') {
      const LOGISTICS_ALLOWED_STAGES = ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY', 'INSTALLATION'];
      if (req.body.projectStatus && !LOGISTICS_ALLOWED_STAGES.includes(req.body.projectStatus)) {
        return res.status(403).json({
          success: false,
          message: 'Logistics team can only set status to: Material ready to Dispatch, Material in transit, Pre sitevisit, or Material Delivered',
        });
      }
      if (req.body.projectExecutive !== undefined) project.projectExecutive = req.body.projectExecutive;
      if (req.body.transportMode === 'VRL' || req.body.transportMode === 'INDIVIDUAL_VEHICLE') {
        project.transportMode = req.body.transportMode;
      }
      if (req.body.vrlLrNumber !== undefined) project.vrlLrNumber = req.body.vrlLrNumber;
      if (req.body.trackingNumber !== undefined) project.trackingNumber = req.body.trackingNumber;
      if (req.body.vehicleNumber !== undefined) project.vehicleNumber = req.body.vehicleNumber;
      if (req.body.transporterName !== undefined) project.transporterName = req.body.transporterName;
      if (req.body.transporterGstNumber !== undefined) project.transporterGstNumber = req.body.transporterGstNumber;
      if (req.body.transporterPanNumber !== undefined) project.transporterPanNumber = req.body.transporterPanNumber;
      if (req.body.notes !== undefined) project.notes = req.body.notes;
      if (req.body.projectStatus && LOGISTICS_ALLOWED_STAGES.includes(req.body.projectStatus)) {
        project.projectStatus = req.body.projectStatus;
      }
      autoFillExecutedDatesForCompletedStages(project);
      await project.save();
      await ensureProjectCustomerPopulated(project);
      return res.json({ success: true, data: project });
    }

    const prevWaInviteTarget = (project.whatsapp?.inviteLink || project.whatsappGroupId || '').trim();
    const prevProjectStatusBeforePut = project.projectStatus;
    const prevAssignedTlBeforePut = String(project.assignedTl || '').trim();
    const {
      customerId: incomingCustomerId,
      sendWelcomeMessage,
      autoWelcomeEnabled,
      liftDiscountAmount: incomingLiftDiscount,
      shaftDiscountAmount: incomingShaftDiscount,
      orderDate: incomingOrderDate,
      materialDeliveryTime: incomingMaterialDeliveryTime,
      amcStartDate: incomingAmcStartDate,
      amcCompleteDate: incomingAmcCompleteDate,
      ...restBody
    } = req.body;
    const rawIncomingCustId =
      typeof incomingCustomerId === 'object' && incomingCustomerId !== null
        ? incomingCustomerId._id || incomingCustomerId.id
        : incomingCustomerId;

    if (rawIncomingCustId && Types.ObjectId.isValid(String(rawIncomingCustId))) {
      const cust = await Customer.findById(rawIncomingCustId);
      if (cust) {
        project.customerId = cust._id;
        project.customerCode = cust.customerId;
      }
    }

    Object.assign(project, restBody);

    if (incomingLiftDiscount !== undefined && incomingLiftDiscount !== null && incomingLiftDiscount !== '') {
      const parsedLiftDisc = Number(incomingLiftDiscount);
      if (!isNaN(parsedLiftDisc)) {
        project.liftDiscountAmount = Math.max(0, parsedLiftDisc);
      }
    } else if (incomingLiftDiscount === '') {
      project.liftDiscountAmount = 0;
    }

    if (incomingShaftDiscount !== undefined && incomingShaftDiscount !== null && incomingShaftDiscount !== '') {
      const parsedShaftDisc = Number(incomingShaftDiscount);
      if (!isNaN(parsedShaftDisc)) {
        project.shaftDiscountAmount = Math.max(0, parsedShaftDisc);
      }
    } else if (incomingShaftDiscount === '') {
      project.shaftDiscountAmount = 0;
    }

    if (incomingOrderDate !== undefined && incomingOrderDate !== null && String(incomingOrderDate).trim() !== '') {
      const parsedOrderDate = parseProjectInputDate(incomingOrderDate);
      if (parsedOrderDate) {
        project.orderDate = parsedOrderDate;
      }
    }

    if (incomingMaterialDeliveryTime !== undefined) {
      const cleanedDeliveryTime = String(incomingMaterialDeliveryTime || '').trim();
      project.materialDeliveryTime = cleanedDeliveryTime || undefined;
      if (cleanedDeliveryTime) {
        const dMatch = cleanedDeliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i);
        const parsedDays = dMatch
          ? parseInt(dMatch[1], 10)
          : /^\d+$/.test(cleanedDeliveryTime)
          ? parseInt(cleanedDeliveryTime, 10)
          : NaN;
        if (!isNaN(parsedDays) && parsedDays > 0) {
          project.productionTimelineDays = parsedDays;
        }
      }
    }

    if (incomingAmcStartDate !== undefined) {
      if (!incomingAmcStartDate || String(incomingAmcStartDate).trim() === '') {
        project.amcStartDate = undefined;
      } else {
        const parsed = parseProjectInputDate(incomingAmcStartDate) || new Date(incomingAmcStartDate);
        if (!isNaN(parsed.getTime())) {
          project.amcStartDate = parsed;
        }
      }
    }

    if (incomingAmcCompleteDate !== undefined) {
      if (!incomingAmcCompleteDate || String(incomingAmcCompleteDate).trim() === '') {
        project.amcCompleteDate = undefined;
      } else {
        const parsed = parseProjectInputDate(incomingAmcCompleteDate) || new Date(incomingAmcCompleteDate);
        if (!isNaN(parsed.getTime())) {
          project.amcCompleteDate = parsed;
        }
      }
    }

    if (typeof req.body.whatsappGroupId === 'string' && /chat\.whatsapp\.com/i.test(req.body.whatsappGroupId.trim())) {
      const cleanInvite = req.body.whatsappGroupId.trim();
      if (!project.whatsapp) {
        project.whatsapp = {
          provider: 'WATI',
          groupId: cleanInvite,
          groupName: project.whatsappGroupName || `${project.projectName} — Alpha Updates`,
          inviteLink: cleanInvite,
          botPhoneNumber: '+91 93848 20316',
          invitationStatus: 'ACCEPTED',
          groupStatus: 'ACTIVE',
          updatesEnabled: project.automationEnabled ?? true,
          paused: !(project.automationEnabled ?? true),
          intervalDays: project.updateFrequencyDays || 15,
          nextUpdateAt: project.nextUpdateAt,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      } else {
        project.whatsapp.inviteLink = cleanInvite;
      }
    }

    if (req.body.googleMapsLink) {
      project.googleMapsLink = req.body.googleMapsLink.trim();
      if (!req.body.siteAddress && project.googleMapsLink) {
        project.siteAddress = project.googleMapsLink;
      }
    } else if (req.body.siteAddress && (req.body.siteAddress.startsWith('http') || req.body.siteAddress.includes('maps'))) {
      project.googleMapsLink = req.body.siteAddress.trim();
    }

    // If orderValue, advanceAmount, or schedule percentages are modified, recalculate financials
    const orderVal = Number(project.orderValue) || 0;
    if (req.body.advanceAmount !== undefined && req.body.advanceAmount !== null && req.body.advanceAmount !== '') {
      project.advanceAmount = Number(req.body.advanceAmount);
      if (orderVal > 0) {
        project.advancePercentage = Math.round((project.advanceAmount / orderVal) * 100);
      }
    } else if (req.body.advancePercentage !== undefined) {
      const advPct = Number(project.advancePercentage) || 0;
      project.advanceAmount = Math.round((orderVal * advPct) / 100);
    }
    project.balanceAmount = Math.max(0, orderVal - (project.totalPaid || 0));

    if (project.totalPaid >= orderVal && orderVal > 0) {
      project.paymentStatus = 'FULLY_PAID';
    } else if (project.totalPaid >= project.advanceAmount && project.advanceAmount > 0) {
      project.paymentStatus = 'ADVANCE_PAID';
    } else if (project.totalPaid > 0) {
      project.paymentStatus = 'PARTIAL_PAID';
    } else {
      project.paymentStatus = 'PENDING';
    }

    if (project.projectStatus !== 'CUSTOMER_APPROVAL') {
      project.drawingApprovalReminderStopped = true;
      project.drawingApprovalReminderNextDueAt = undefined;
    }

    autoFillExecutedDatesForCompletedStages(project);

    // Production Payment reminders ONLY run while in ENGINEERING (auto-enroll even when moved directly without Approve Drawing button)
    if (project.projectStatus !== 'ENGINEERING') {
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    } else {
      ensureProductionPaymentReminderScheduled(project);
    }

    // Readiness Payment (QUALITY_CHECK) and all later stages must never send or keep Production stage interval updates scheduled
    if (READINESS_AND_LATER_STAGES.includes(project.projectStatus)) {
      project.nextUpdateAt = undefined;
      if (project.whatsapp) {
        project.whatsapp.nextUpdateAt = undefined;
      }
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    }

    await project.save();
    invalidateApiCache('projects:');
    await ensureProjectCustomerPopulated(project);

    // Notify TL via WhatsApp if TL was newly assigned OR project moved into Installation in Progress (Sundaram)
    const updatedCustomerObj: any =
      (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId).lean();
    const currentAssignedTl = String(project.assignedTl || updatedCustomerObj?.assignedTl || '').trim();
    if (currentAssignedTl && currentAssignedTl.toLowerCase() !== prevAssignedTlBeforePut.toLowerCase()) {
      notifyAssignedTlForCustomerOrProject({
        tlName: currentAssignedTl,
        customer: updatedCustomerObj,
        project,
        actorUser: req.user,
      }).catch((tlErr: any) => console.warn('[ProjectPut] TL notification notice:', tlErr.message));
    } else if (
      project.projectStatus === 'INSTALLATION' &&
      prevProjectStatusBeforePut !== 'INSTALLATION' &&
      /sundaram|sundar/i.test(currentAssignedTl)
    ) {
      notifySundaramOfInstallationAssignment({
        customer: updatedCustomerObj,
        project,
        actorUser: req.user,
      }).catch((tlErr: any) => console.warn('[ProjectPut] Sundaram installation notice:', tlErr.message));
    }

    const nextWaInviteTarget = (project.whatsapp?.inviteLink || project.whatsappGroupId || '').trim();
    if (
      nextWaInviteTarget &&
      nextWaInviteTarget !== prevWaInviteTarget &&
      (/chat\.whatsapp\.com/i.test(nextWaInviteTarget) || nextWaInviteTarget.endsWith('@g.us'))
    ) {
      const shouldSendWelcome = await resolveShouldSendWelcomeMessage(
        sendWelcomeMessage !== undefined ? sendWelcomeMessage : autoWelcomeEnabled
      );
      if (project.whatsapp) {
        project.whatsapp.autoWelcomeEnabled = shouldSendWelcome;
        await project.save();
      }
      if (shouldSendWelcome) {
        const welcomeRes = await dispatchWhatsAppGroupWelcomeMessage(
          project,
          project.customerId,
          nextWaInviteTarget,
          req.user
        ).catch((err) => {
          console.warn('[ProjectUpdate] Welcome message notice:', err.message);
          return null;
        });
        if (welcomeRes?.success && project.whatsapp) {
          project.whatsapp.welcomeMessageSent = true;
          project.whatsapp.welcomeMessageSentAt = new Date();
          await project.save();
        }
      }
    }

    return res.json({ success: true, data: project });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/projects/:id/amc
 * Add or update AMC (Warranty) details on a project (for manual handover customers or warranty adjustments)
 */
projectRouter.patch('/:id/amc', authorize('ADMIN', 'CRM', 'MANAGER', 'ACCOUNTANT', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const {
      amcWarranty,
      motorWarranty,
      manufacturingWarranty,
      freeMaintenance,
      amcStartDate,
      amcCompleteDate,
      amcSource,
    } = req.body;
    if (amcWarranty !== undefined) project.amcWarranty = String(amcWarranty).trim();
    if (motorWarranty !== undefined) project.motorWarranty = String(motorWarranty).trim();
    if (manufacturingWarranty !== undefined) project.manufacturingWarranty = String(manufacturingWarranty).trim();
    if (freeMaintenance !== undefined) project.freeMaintenance = String(freeMaintenance).trim();

    if (amcStartDate !== undefined) {
      if (!amcStartDate || String(amcStartDate).trim() === '') {
        project.amcStartDate = undefined;
      } else {
        const parsed = parseProjectInputDate(amcStartDate) || new Date(amcStartDate);
        if (!isNaN(parsed.getTime())) {
          project.amcStartDate = parsed;
        }
      }
    }

    if (amcCompleteDate !== undefined) {
      if (!amcCompleteDate || String(amcCompleteDate).trim() === '') {
        project.amcCompleteDate = undefined;
      } else {
        const parsed = parseProjectInputDate(amcCompleteDate) || new Date(amcCompleteDate);
        if (!isNaN(parsed.getTime())) {
          project.amcCompleteDate = parsed;
        }
      }
    }

    project.amcSource = amcSource === 'QUOTATION' ? 'QUOTATION' : 'MANUAL';

    await project.save();
    invalidateApiCache('projects:');
    await ensureProjectCustomerPopulated(project);

    return res.json({
      success: true,
      message: 'AMC / Warranty updated successfully',
      data: project,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/projects/:id/status
 */
projectRouter.patch('/:id/status', authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'LOGISTICS', 'LOGISTICS_TL', 'SITE_INSPECTOR'), async (req: AuthRequest, res: Response) => {
  try {
    const {
      status,
      notes,
      vrlLrNumber,
      trackingNumber,
      transportMode,
      vehicleNumber,
      transporterName,
      transporterGstNumber,
      transporterPanNumber,
      productionTimelineDays,
    } = req.body;
    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }
    if (req.user?.role === 'BDM') {
      if (status !== 'CUSTOMER_APPROVAL') {
        if (status !== 'ENGINEERING' || project.projectStatus !== 'CUSTOMER_APPROVAL') {
          return res.status(403).json({ success: false, message: 'BDMs can only update the Drawing and Cabin Design Approval stage' });
        }
      }
      if (project.bdmId?.toString() !== req.user._id.toString()) {
        return res.status(403).json({ success: false, message: 'Not authorized to update this project' });
      }
    }

    if (req.user?.role === 'LOGISTICS' || req.user?.role === 'LOGISTICS_TL' || req.user?.role === 'SITE_INSPECTOR') {
      const LOGISTICS_ALLOWED_STAGES = ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY', 'INSTALLATION'];
      if (!LOGISTICS_ALLOWED_STAGES.includes(status)) {
        return res.status(403).json({
          success: false,
          message: 'Logistics team can only update stages: Material ready to Dispatch, Material in transit, Pre sitevisit, and Material Delivered'
        });
      }
    }

    const NEXT_STAGE_MAP: Record<string, ProjectStatus> = {
      PAYMENT_RECEIVED: 'SITE_MEASUREMENT',
      SITE_MEASUREMENT: 'DESIGN',
      DESIGN: 'CUSTOMER_APPROVAL',
      CUSTOMER_APPROVAL: 'ENGINEERING',
      ENGINEERING: 'MANUFACTURING',
      MANUFACTURING: 'QUALITY_CHECK',
      PRODUCTION_IN_PROGRESS: 'QUALITY_CHECK',
      QUALITY_CHECK: 'DISPATCH',
      DISPATCH: 'MATERIAL_IN_TRANSIT',
      MATERIAL_DISPATCHED: 'MATERIAL_IN_TRANSIT',
      MATERIAL_IN_TRANSIT: 'DELIVERY',
      DELIVERY: 'MATERIAL_DELIVERY',
      MATERIAL_DELIVERY: 'INSTALLATION',
      INSTALLATION: 'INSTALLATION_DONE_PAYMENT_PENDING',
      INSTALLATION_DONE_PAYMENT_PENDING: 'TESTING',
      TESTING: 'TESTING',
      COMPLETED: 'COMPLETED',
    };

    const prevStatus = project.projectStatus;
    const completedStage = status as ProjectStatus;

    // Gate Site Visit (SITE_MEASUREMENT) completion strictly on Kishore (Technical Manager) QC Report approval
    if (completedStage === 'SITE_MEASUREMENT') {
      const approvedQc = await QCReport.findOne({
        approvalStatus: 'APPROVED',
        $or: [
          { projectId: project._id },
          ...(project.projectId ? [{ jobNo: new RegExp(`^${project.projectId.trim()}$`, 'i') }] : []),
          ...(project.customerId ? [{ customerId: project.customerId }] : []),
        ],
      }).lean();

      if (!approvedQc) {
        return res.status(400).json({
          success: false,
          message: 'Site Visit cannot be marked Done yet. It will automatically be marked Done once Technical Manager (Kishore) approves the QC Site Inspection Report.',
        });
      }
    }

    const shouldAdvance = req.body.advanceToNext !== false;
    const isDrawingApprovalCompletion = completedStage === 'CUSTOMER_APPROVAL';
    const effectiveStatus: ProjectStatus = (
      shouldAdvance ? (NEXT_STAGE_MAP[completedStage] || completedStage) : completedStage
    ) as ProjectStatus;
    project.projectStatus = effectiveStatus;
    if (notes) {
      project.notes = notes;
    }
    if (transportMode === 'INDIVIDUAL_VEHICLE') {
      project.transportMode = 'INDIVIDUAL_VEHICLE';
      project.vehicleNumber = vehicleNumber ? String(vehicleNumber).trim().toUpperCase() : '';
      project.transporterName = transporterName ? String(transporterName).trim() : '';
      project.transporterGstNumber = transporterGstNumber ? String(transporterGstNumber).trim().toUpperCase() : '';
      project.transporterPanNumber = transporterPanNumber ? String(transporterPanNumber).trim().toUpperCase() : '';
      project.vrlLrNumber = '';
      project.trackingNumber = '';
    } else if (transportMode === 'VRL' || vrlLrNumber || trackingNumber) {
      if (transportMode === 'VRL') {
        project.transportMode = 'VRL';
      }
      if (vrlLrNumber || trackingNumber) {
        const tracking = String(vrlLrNumber || trackingNumber).trim();
        project.vrlLrNumber = tracking;
        project.trackingNumber = tracking;
      }
    }

    // Mark the clicked/completed stage as Done with executedDate
    if (!project.stageDates) {
      project.stageDates = new Map();
    }
    const completedDates = project.stageDates.get(completedStage) || {};
    completedDates.executedDate = new Date();
    if (!completedDates.scheduleDate) {
      completedDates.scheduleDate = new Date();
    }
    project.stageDates.set(completedStage, completedDates);

    // Clear executedDate for all stages after completedStage so tapping an earlier stage (e.g. INSTALLATION)
    // never leaves INSTALLATION_DONE_PAYMENT_PENDING, TESTING (Handover) or COMPLETED (Project Completed) marked as Done
    const normalizedClickedKey = normalizeStageKey(completedStage);
    const clickedOrderIdx = normalizedClickedKey ? ORDERED_STAGE_KEYS.indexOf(normalizedClickedKey as any) : -1;
    if (clickedOrderIdx !== -1) {
      for (let i = clickedOrderIdx + 1; i < ORDERED_STAGE_KEYS.length; i++) {
        const futureKey = ORDERED_STAGE_KEYS[i];
        const futureDates = project.stageDates.get(futureKey);
        if (futureDates && futureDates.executedDate) {
          futureDates.executedDate = null;
          project.stageDates.set(futureKey, futureDates);
        }
      }
    }

    if (isDrawingApprovalCompletion) {
      const days = Number(productionTimelineDays) > 0 ? Number(productionTimelineDays) : (project.productionTimelineDays || 60);
      project.productionTimelineDays = days;
    }

    // Reset nextUpdateAt: Production Stage 1-6 interval updates ONLY apply while in Production in Progress
    // (MANUFACTURING / PRODUCTION_IN_PROGRESS). Once moved to Readiness Payment or any later stage, clear nextUpdateAt.
    const intervalDays = project.whatsapp?.intervalDays || project.updateFrequencyDays || 10;
    const isAfterProductionPayment =
      POST_PRODUCTION_PAYMENT_STAGES.includes(effectiveStatus) ||
      READINESS_AND_LATER_STAGES.includes(effectiveStatus);
    const isEligibleForProductionStageMessages =
      POST_PRODUCTION_PAYMENT_STAGES.includes(effectiveStatus) &&
      !READINESS_AND_LATER_STAGES.includes(effectiveStatus);

    if (effectiveStatus === 'CUSTOMER_APPROVAL') {
      if (!project.drawingApprovalReminderNextDueAt) {
        const nowTs = new Date();
        project.drawingApprovalReminderCount = project.drawingApprovalReminderCount || 1;
        project.drawingApprovalReminderLastSentAt = nowTs;
        project.drawingApprovalReminderNextDueAt = new Date(nowTs.getTime() + 2 * 24 * 60 * 60 * 1000);
        project.drawingApprovalReminderStopped = false;
      }
    } else {
      project.drawingApprovalReminderStopped = true;
      project.drawingApprovalReminderNextDueAt = undefined;
    }

    if (effectiveStatus !== 'ENGINEERING') {
      // Production payment reminders ONLY apply while in ENGINEERING (after Drawing & Cabin Approval is Done)
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    } else if (!isDrawingApprovalCompletion) {
      // Moved directly into Production Payment (ENGINEERING) without Approve Drawing & Cabin workflow — auto-enroll odd-day reminders
      ensureProductionPaymentReminderScheduled(project);
    }

    if (isEligibleForProductionStageMessages) {
      if (!project.productionStage || project.productionStage < 1) {
        project.productionStage = 1;
      }
      // If the 6 production updates are still in progress, ensure nextUpdateAt is scheduled
      if (project.productionStage <= 6) {
        if (!project.nextUpdateAt) {
          project.lastUpdateAt = project.lastUpdateAt || new Date();
          project.nextUpdateAt = calculateNextUpdateDate(intervalDays, new Date());
        }
        if (project.whatsapp) {
          project.whatsapp.lastUpdateAt = project.lastUpdateAt || new Date();
          project.whatsapp.nextUpdateAt = project.nextUpdateAt;
        }
      }
    } else {
      // Pre-production stages and Readiness Payment (QUALITY_CHECK) do not run production stage interval updates
      project.nextUpdateAt = undefined;
      if (project.whatsapp) {
        project.whatsapp.nextUpdateAt = undefined;
      }
    }

    if (['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY', 'INSTALLATION', 'INSTALLATION_DONE_PAYMENT_PENDING', 'TESTING', 'COMPLETED'].includes(effectiveStatus)) {
      project.readinessPaymentReminderStopped = true;
      project.readinessPaymentReminderNextDueAt = undefined;
    }

    autoFillExecutedDatesForCompletedStages(project);
    await project.save();

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'STATUS_CHANGE',
      description: isDrawingApprovalCompletion
        ? `Drawing and Cabin Design Approval completed (Done) and project moved to Production Payment. Production timeline set to ${project.productionTimelineDays || 60} days. ${notes ? `Note: ${notes}` : ''}`
        : (completedStage === 'MANUFACTURING' || completedStage === 'PRODUCTION_IN_PROGRESS')
          ? `Production in progress completed (Done) and project moved to Readiness Payment.`
          : completedStage === 'ENGINEERING'
            ? `Production Payment completed (Done) and project moved to Production in progress. Stage 1 Production Update scheduled in ${intervalDays <= 0.003 ? '2 minutes' : intervalDays <= 0.025 ? '30 minutes' : intervalDays < 0.1 ? '1 hour' : intervalDays >= 1.24 && intervalDays <= 1.26 ? '30 hours' : `${intervalDays} days`}.`
            : completedStage === 'MATERIAL_IN_TRANSIT' && project.transportMode === 'INDIVIDUAL_VEHICLE' && project.vehicleNumber
              ? `Material in transit completed (Done) and moved to Pre Site Visit. Individual Vehicle: ${project.vehicleNumber}${project.transporterName ? ` (${project.transporterName})` : ''}${project.transporterGstNumber ? `, GST: ${project.transporterGstNumber}` : ''}${project.transporterPanNumber ? `, PAN: ${project.transporterPanNumber}` : ''}. ${notes ? `Note: ${notes}` : ''}`
            : completedStage === 'MATERIAL_IN_TRANSIT' && project.vrlLrNumber
              ? `Material in transit completed (Done) and moved to Pre Site Visit. VRL Tracking No: ${project.vrlLrNumber}. ${notes ? `Note: ${notes}` : ''}`
              : (completedStage === 'DISPATCH' || completedStage === 'MATERIAL_DISPATCHED') && project.transportMode === 'INDIVIDUAL_VEHICLE' && project.vehicleNumber
                ? `Material ready to Dispatch completed (Done) and moved to Material in transit. Individual Vehicle: ${project.vehicleNumber}${project.transporterName ? ` (${project.transporterName})` : ''}. ${notes ? `Note: ${notes}` : ''}`
              : (completedStage === 'DISPATCH' || completedStage === 'MATERIAL_DISPATCHED') && project.vrlLrNumber
                ? `Material ready to Dispatch completed (Done) and moved to Material in transit. VRL Tracking No: ${project.vrlLrNumber}. ${notes ? `Note: ${notes}` : ''}`
                : `Stage ${completedStage} marked Done and project moved from ${prevStatus} to ${effectiveStatus}. ${notes ? `Note: ${notes}` : ''}`,
      userId: req.user?._id,
      userName: req.user?.name,
      metadata: {
        previousStatus: prevStatus,
        completedStage,
        newStatus: effectiveStatus,
        intervalDays,
        transportMode: project.transportMode,
        vrlLrNumber: project.vrlLrNumber,
        vehicleNumber: project.vehicleNumber,
        transporterName: project.transporterName,
        transporterGstNumber: project.transporterGstNumber,
        transporterPanNumber: project.transporterPanNumber,
        productionTimelineDays: project.productionTimelineDays,
      },
    });

    // Milestone update messages directly inside WhatsApp group via Web Bot!
    let groupMessageDispatched = false;
    let groupMessageError: string | null = null;
    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;

    if (inviteTarget) {
      try {
        if (isDrawingApprovalCompletion) {
          // Drawing and Cabin Approved special workflow:
          // Dispatches 2 sequential WhatsApp messages immediately + schedules 2-day payment follow-up
          const days = Number(productionTimelineDays) > 0 ? Number(productionTimelineDays) : (project.productionTimelineDays || 60);
          const drawWorkflowRes = await handleDrawingAndCabinApprovedWorkflow(project, days, req.user?._id, req.user?.name, req.user);
          groupMessageDispatched = drawWorkflowRes.success;
          if (!drawWorkflowRes.success) {
            groupMessageError = drawWorkflowRes.error || 'Failed to dispatch drawing approval messages';
          }
        } else if (completedStage === 'MANUFACTURING' || completedStage === 'PRODUCTION_IN_PROGRESS') {
          // Completing Production in progress advances to Readiness Payment (QUALITY_CHECK) and sends Day 1 Readiness Payment reminder
          const sixStageRes = await handleSixStageProductionCompletedWorkflow(project, req.user?._id, req.user?.name, req.user);
          groupMessageDispatched = sixStageRes.success;
          if (!sixStageRes.success && sixStageRes.error) {
            groupMessageError = sixStageRes.error;
          }
        } else {
          await ensureProjectCustomerPopulated(project);
          const customer = (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId);
          const resolvedCustomerName = resolveProjectCustomerName(project, customer, 'Customer');
          const completedTemplateKey =
            completedStage === 'QUALITY_CHECK'
              ? 'READINESS_PAYMENT_RECEIVED'
              : completedStage === 'ENGINEERING'
                ? 'PRODUCTION_PAYMENT_RECEIVED'
                : STAGE_TEMPLATE_MAP[completedStage] || 'SITE_VISIT_COMPLETED';
          const messageText = generateProjectUpdateText(
            project,
            customer,
            notes ? `Stage updated: ${notes}` : undefined,
            completedTemplateKey
          );
          const activeBot = getWhatsAppBotForUser(req.user);
          const botStatus = activeBot.getStatus();

          if (config.wati.dryRun) {
            groupMessageDispatched = true;
            await WhatsAppMessageLog.create({
              projectId: project._id,
              groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
              messageText,
              messageType: 'text',
              scheduledAt: new Date(),
              attemptedAt: new Date(),
              sentAt: new Date(),
              providerMessageId: `DRY_STAGE_${Date.now()}`,
              status: 'SENT',
              attemptCount: 1,
              isDryRun: true,
            });

            await WhatsAppMessage.create({
              projectId: project._id,
              projectCode: project.projectId,
              customerId: customer?._id,
              customerName: resolvedCustomerName,
              groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
              templateName: STAGE_TEMPLATE_MAP[status] || 'SITE_VISIT_COMPLETED',
              messageType: 'template',
              recipientType: 'group',
              direction: 'OUTGOING',
              messageContent: messageText,
              status: 'SENT',
              sentAt: new Date(),
              isAutomated: true,
              idempotencyKey: `AUTO_STAGE_${project.projectId}_${status}_${Date.now()}`,
            });

            await logProjectActivity({
              projectId: project._id,
              projectCode: project.projectId,
              type: 'WHATSAPP_SENT',
              description: `[Dry Run] Milestone update for stage ${status} simulated for WhatsApp group`,
              userId: req.user?._id,
              userName: req.user?.name,
            });
          } else if (botStatus.isConnected) {
            const botResult = await activeBot.sendMessageToGroup(inviteTarget, messageText);
            if (botResult.success) {
              groupMessageDispatched = true;
              await WhatsAppMessageLog.create({
                projectId: project._id,
                groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
                messageText,
                messageType: 'text',
                scheduledAt: new Date(),
                attemptedAt: new Date(),
                sentAt: new Date(),
                providerMessageId: botResult.messageId,
                status: 'SENT',
                attemptCount: 1,
                isDryRun: false,
              });

              await WhatsAppMessage.create({
                projectId: project._id,
                projectCode: project.projectId,
                customerId: customer?._id,
                customerName: resolvedCustomerName,
                groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
                templateName: STAGE_TEMPLATE_MAP[status] || 'SITE_VISIT_COMPLETED',
                messageType: 'template',
                recipientType: 'group',
                direction: 'OUTGOING',
                messageContent: messageText,
                status: 'SENT',
                sentAt: new Date(),
                isAutomated: true,
                idempotencyKey: `AUTO_STAGE_${project.projectId}_${status}_${Date.now()}`,
              });

              await logProjectActivity({
                projectId: project._id,
                projectCode: project.projectId,
                type: 'WHATSAPP_SENT',
                description: `Automated milestone update for stage ${status} dispatched directly inside WhatsApp group via ${activeBot.getLabel()} (+${botStatus.botPhoneNumber || 'Bot'})`,
                userId: req.user?._id,
                userName: req.user?.name,
              });
              console.log(`[AutoStageUpdate] Milestone update for stage ${status} posted directly inside WhatsApp group for ${project.projectId} via ${activeBot.getLabel()}`);
            } else {
              groupMessageError = botResult.error || 'Failed to dispatch to group';
            }
          } else {
            // Record message log indicating bot needs connection
            await WhatsAppMessageLog.create({
              projectId: project._id,
              groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
              messageText,
              messageType: 'text',
              scheduledAt: new Date(),
              attemptedAt: new Date(),
              status: 'AWAITING_PROVIDER_CAPABILITY',
              lastError: 'WhatsApp Web Bot not connected. Scan QR code to enable automatic group dispatch.',
              attemptCount: 1,
              isDryRun: false,
            });
          }
        }
      } catch (waErr: any) {
        console.error('[AutoStageUpdate] Error dispatching WhatsApp milestone message:', waErr.message);
        groupMessageError = waErr.message;
      }
    }

    // If status is 'CUSTOMER_APPROVAL' (Drawing and Cabin Design Approval),
    // automatically send a 1-to-1 WhatsApp notification message to the assigned BDM for Approval!
    let bdmNotified = false;
    let bdmNotificationResult: any = null;
    if (status === 'CUSTOMER_APPROVAL') {
      const bdmNotifyRes = await sendBdmApprovalNotification(project, req.user?._id, req.user?.name, notes, req.user);
      bdmNotified = !!bdmNotifyRes.success;
      bdmNotificationResult = bdmNotifyRes;
    }

    // If stage moved into Installation in Progress (INSTALLATION) and customer/project is assigned to Sundaram,
    // alert Sundaram (+91 93848 20228) to update the 11-stage tracker with photos
    if (effectiveStatus === 'INSTALLATION') {
      const custForInstall: any =
        (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId).lean();
      const tlAssigned = String(project.assignedTl || custForInstall?.assignedTl || '').trim();
      if (/sundaram|sundar/i.test(tlAssigned)) {
        notifySundaramOfInstallationAssignment({
          customer: custForInstall,
          project,
          actorUser: req.user,
        }).catch((tlErr: any) => console.warn('[AutoStageUpdate] Sundaram installation alert notice:', tlErr.message));
      }
    }

    let resultMsg = `Stage updated to ${effectiveStatus}.`;
    if (isDrawingApprovalCompletion) {
      const days = project.productionTimelineDays || 60;
      resultMsg = `Drawing & Cabin Approved (Done)! Stage moved to Production Payment, 2 WhatsApp messages sent to group (${days} days delivery timeline), and follow-up scheduled for 2 days later.`;
    } else if (status === 'MANUFACTURING' || status === 'PRODUCTION_IN_PROGRESS') {
      resultMsg = `Stage updated to Production in progress. Automated Stage 1 Production Update scheduled in ${intervalDays <= 0.003 ? '2 minutes' : intervalDays <= 0.025 ? '30 minutes' : intervalDays < 0.1 ? '1 hour' : intervalDays >= 1.24 && intervalDays <= 1.26 ? '30 hours' : `${intervalDays} days`}.`;
    } else if (status === 'MATERIAL_IN_TRANSIT' && project.transportMode === 'INDIVIDUAL_VEHICLE' && project.vehicleNumber && groupMessageDispatched) {
      resultMsg = `Stage updated to Material in transit! Individual Vehicle (${project.vehicleNumber}${project.transporterName ? ` - ${project.transporterName}` : ''}) attached and template message posted directly inside WhatsApp group!`;
    } else if (status === 'MATERIAL_IN_TRANSIT' && project.transportMode === 'INDIVIDUAL_VEHICLE' && project.vehicleNumber) {
      resultMsg = `Stage updated to Material in transit with Individual Vehicle: ${project.vehicleNumber}${project.transporterName ? ` (${project.transporterName})` : ''}.`;
    } else if (status === 'MATERIAL_IN_TRANSIT' && project.vrlLrNumber && groupMessageDispatched) {
      resultMsg = `Stage updated to Material in transit! VRL Tracking No (${project.vrlLrNumber}) attached and template message posted directly inside WhatsApp group!`;
    } else if (status === 'MATERIAL_IN_TRANSIT' && project.vrlLrNumber) {
      resultMsg = `Stage updated to Material in transit with VRL Tracking No: ${project.vrlLrNumber}.`;
    } else if ((status === 'DISPATCH' || status === 'MATERIAL_DISPATCHED') && project.vrlLrNumber && groupMessageDispatched) {
      resultMsg = `Stage updated to Material ready to Dispatch! VRL Tracking No (${project.vrlLrNumber}) attached and template message posted directly inside WhatsApp group!`;
    } else if ((status === 'DISPATCH' || status === 'MATERIAL_DISPATCHED') && project.vrlLrNumber) {
      resultMsg = `Stage updated to Material ready to Dispatch with VRL Tracking No: ${project.vrlLrNumber}.`;
    } else if (groupMessageDispatched && bdmNotified) {
      resultMsg = `Stage updated to ${status}! Update posted in WhatsApp group & 1-to-1 alert sent to BDM via ${bdmNotificationResult?.provider || 'WhatsApp'}.`;
    } else if (groupMessageDispatched) {
      resultMsg = `Stage updated to ${status} and update posted directly inside WhatsApp group!`;
    } else if (bdmNotified) {
      resultMsg = `Stage updated to ${status} and 1-to-1 approval alert sent to BDM via ${bdmNotificationResult?.provider || 'WhatsApp'}!`;
    }

    await ensureProjectCustomerPopulated(project);
    return res.json({
      success: true,
      data: project,
      groupMessageDispatched,
      groupMessageError,
      bdmNotified,
      bdmNotificationResult,
      message: resultMsg,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/projects/:id/drawing-approved
 * Direct endpoint triggered when user confirms the Drawing and Cabin Approved modal with delivery days
 */
projectRouter.post('/:id/drawing-approved', authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD'), async (req: AuthRequest, res: Response) => {
  try {
    const { productionTimelineDays, notes } = req.body;
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    if (req.user?.role === 'BDM' && project.bdmId?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this project' });
    }

    const prevStatus = project.projectStatus;
    project.projectStatus = 'ENGINEERING';
    if (notes) project.notes = notes;
    const days = Number(productionTimelineDays) > 0 ? Number(productionTimelineDays) : 60;
    project.productionTimelineDays = days;

    // Record executedDate in stageDates for CUSTOMER_APPROVAL
    if (!project.stageDates) project.stageDates = new Map();
    const currentDates = project.stageDates.get('CUSTOMER_APPROVAL') || {};
    if (!currentDates.executedDate) currentDates.executedDate = new Date();
    if (!currentDates.scheduleDate) currentDates.scheduleDate = new Date();
    project.stageDates.set('CUSTOMER_APPROVAL', currentDates);

    autoFillExecutedDatesForCompletedStages(project);
    await project.save();

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'STATUS_CHANGE',
      description: `Drawing and Cabin Approved confirmed (Done) and moved to Production Payment with ${days} days production timeline.`,
      userId: req.user?._id,
      userName: req.user?.name,
      metadata: { previousStatus: prevStatus, newStatus: 'ENGINEERING', productionTimelineDays: days },
    });

    const workflowRes = await handleDrawingAndCabinApprovedWorkflow(project, days, req.user?._id, req.user?.name, req.user);
    const bdmNotifyRes = await sendBdmApprovalNotification(project, req.user?._id, req.user?.name, notes, req.user);
    await ensureProjectCustomerPopulated(project);

    return res.json({
      success: true,
      data: project,
      workflow: workflowRes,
      bdmNotification: bdmNotifyRes,
      message: `Drawing and Cabin Approved (Done)! Stage moved to Production Payment, 2 WhatsApp messages dispatched to group (${days} days delivery timeline), and follow-up scheduled for 2 days later.`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/projects/:id/stage-dates
 */
projectRouter.patch('/:id/stage-dates', authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER', 'LOGISTICS', 'LOGISTICS_TL', 'SITE_INSPECTOR'), async (req: AuthRequest, res: Response) => {
  try {
    const { stageKey, scheduleDate, executedDate, time } = req.body;
    if (!stageKey) {
      return res.status(400).json({ success: false, message: 'stageKey is required' });
    }

    if (req.user?.role === 'BDM' && stageKey !== 'CUSTOMER_APPROVAL') {
      return res.status(403).json({ success: false, message: 'BDMs can only update dates for the Drawing and Cabin Design Approval stage' });
    }

    if (req.user?.role === 'LOGISTICS' || req.user?.role === 'LOGISTICS_TL' || req.user?.role === 'SITE_INSPECTOR') {
      const LOGISTICS_ALLOWED_STAGES = ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'];
      if (!LOGISTICS_ALLOWED_STAGES.includes(stageKey)) {
        return res.status(403).json({
          success: false,
          message: 'Logistics team can only update dates for Material ready to Dispatch, Material in transit, Pre sitevisit, and Material Delivered stages'
        });
      }
    }

    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }
    if (req.user?.role === 'BDM' && project.bdmId?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this project' });
    }

    if (!project.stageDates) {
      project.stageDates = new Map();
    }

    const currentDates = project.stageDates.get(stageKey) || {};

    if (scheduleDate !== undefined) {
      currentDates.scheduleDate = scheduleDate ? new Date(scheduleDate) : null;
    }

    if (executedDate !== undefined) {
      if (stageKey === 'SITE_MEASUREMENT' && executedDate) {
        // Only allow setting SITE_MEASUREMENT executedDate if Technical Manager (Kishore) has approved the QC Report
        const approvedQc = await QCReport.findOne({
          approvalStatus: 'APPROVED',
          $or: [
            { projectId: project._id },
            ...(project.projectId ? [{ jobNo: new RegExp(`^${project.projectId.trim()}$`, 'i') }] : []),
            ...(project.customerId ? [{ customerId: project.customerId }] : []),
          ],
        }).lean();
        if (approvedQc) {
          currentDates.executedDate = new Date(executedDate);
        }
      } else {
        currentDates.executedDate = executedDate ? new Date(executedDate) : null;
      }
    }

    if (time !== undefined) {
      currentDates.scheduleTime = time ? String(time).trim() : null;
    }

    project.stageDates.set(stageKey, currentDates);

    // Scheduling Site Visit (from popup or date input) activates SITE_MEASUREMENT (Active, NOT Done).
    // SITE_MEASUREMENT is ONLY marked Done and advanced to DESIGN when Technical Manager (Kishore) approves the QC Report.
    let autoMovedToSiteVisit = false;
    if (stageKey === 'SITE_MEASUREMENT' && scheduleDate) {
      if (!project.projectStatus || project.projectStatus === 'PAYMENT_RECEIVED') {
        project.projectStatus = 'SITE_MEASUREMENT';
        autoMovedToSiteVisit = true;
      }
    }

    if (project.projectStatus !== 'CUSTOMER_APPROVAL') {
      project.drawingApprovalReminderStopped = true;
      project.drawingApprovalReminderNextDueAt = undefined;
    }

    autoFillExecutedDatesForCompletedStages(project);

    // Production Payment reminders ONLY run while in ENGINEERING (auto-enroll even when moved directly without Approve Drawing button)
    if (project.projectStatus !== 'ENGINEERING') {
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    } else {
      ensureProductionPaymentReminderScheduled(project);
    }

    // Readiness Payment (QUALITY_CHECK) and all later stages must never send or keep Production stage interval updates scheduled
    if (READINESS_AND_LATER_STAGES.includes(project.projectStatus)) {
      project.nextUpdateAt = undefined;
      if (project.whatsapp) {
        project.whatsapp.nextUpdateAt = undefined;
      }
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    }

    await project.save();
    invalidateApiCache('projects:');

    if (autoMovedToSiteVisit) {
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'STATUS_CHANGE',
        description: `Site visit schedule date set (${new Date(scheduleDate).toLocaleDateString('en-IN')}${currentDates.scheduleTime ? ' at ' + currentDates.scheduleTime : ''}). Project stage automatically changed to Site Visit (SITE_MEASUREMENT).`,
        userId: req.user?._id,
        userName: req.user?.name,
        metadata: { previousStatus: 'PAYMENT_RECEIVED', newStatus: 'SITE_MEASUREMENT' },
      });
    }

    let groupMessageDispatched = false;
    let groupMessageError: string | null = null;
    let resultMessage = autoMovedToSiteVisit
      ? 'Site visit scheduled and project stage automatically updated to Site Visit!'
      : 'Stage dates updated successfully';

    if (stageKey === 'PAYMENT_RECEIVED' && executedDate) {
      await triggerAdvancePaymentReminderForCRM(project._id);
    } else if (stageKey === 'SITE_MEASUREMENT' && scheduleDate) {
      await dismissScheduleDateRemindersForProject(project._id);
      const schedRes = await dispatchSiteVisitScheduledMessage(project, scheduleDate, time || currentDates.scheduleTime, req.user);
      if (schedRes?.success) {
        groupMessageDispatched = schedRes.sentViaBot;
        resultMessage = `Site visit scheduled for ${schedRes.formattedDate} at ${schedRes.formattedTime}, stage updated to Site Visit, and WhatsApp notification sent to group!`;
      } else if (schedRes?.error) {
        groupMessageError = schedRes.error;
      }
    } else if (stageKey === 'ENGINEERING' && executedDate) {
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
      await project.save();
    } else if (stageKey === 'QUALITY_CHECK' && executedDate) {
      project.readinessPaymentReminderStopped = true;
      project.readinessPaymentReminderNextDueAt = undefined;
      await project.save();
    }

    if (stageKey === 'SITE_MEASUREMENT' && executedDate && currentDates.executedDate) {
      await dispatchSiteVisitCompletedMessage(project, req.user);
    }

    await ensureProjectCustomerPopulated(project);
    return res.json({
      success: true,
      data: project,
      groupMessageDispatched,
      groupMessageError,
      message: resultMessage,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/projects/:id/stage-dates-bulk
 */
projectRouter.patch('/:id/stage-dates-bulk', authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER', 'LOGISTICS', 'LOGISTICS_TL', 'SITE_INSPECTOR'), async (req: AuthRequest, res: Response) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates)) {
      return res.status(400).json({ success: false, message: 'updates must be an array' });
    }

    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }
    if (req.user?.role === 'BDM' && project.bdmId?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Not authorized to update this project' });
    }

    if (!project.stageDates) {
      project.stageDates = new Map();
    }

    const LOGISTICS_ALLOWED_STAGES = ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'];

    for (const update of updates) {
      const { stageKey, scheduleDate, executedDate } = update;

      if (req.user?.role === 'BDM' && stageKey !== 'CUSTOMER_APPROVAL') {
        continue;
      }

      if ((req.user?.role === 'LOGISTICS' || req.user?.role === 'LOGISTICS_TL' || req.user?.role === 'SITE_INSPECTOR') && !LOGISTICS_ALLOWED_STAGES.includes(stageKey)) {
        continue;
      }

      const currentDates = project.stageDates.get(stageKey) || {};

      if (scheduleDate !== undefined) {
        currentDates.scheduleDate = scheduleDate ? new Date(scheduleDate) : null;
      }

      if (executedDate !== undefined) {
        if (stageKey === 'SITE_MEASUREMENT' && executedDate) {
          const approvedQc = await QCReport.findOne({
            approvalStatus: 'APPROVED',
            $or: [
              { projectId: project._id },
              ...(project.projectId ? [{ jobNo: new RegExp(`^${project.projectId.trim()}$`, 'i') }] : []),
              ...(project.customerId ? [{ customerId: project.customerId }] : []),
            ],
          }).lean();
          if (approvedQc) {
            currentDates.executedDate = new Date(executedDate);
          }
        } else {
          currentDates.executedDate = executedDate ? new Date(executedDate) : null;
        }
      }

      project.stageDates.set(stageKey, currentDates);
    }

    const hasPaymentExecuted = updates.some((u: any) => u.stageKey === 'PAYMENT_RECEIVED' && u.executedDate);
    const hasSiteVisitScheduled = updates.some((u: any) => u.stageKey === 'SITE_MEASUREMENT' && u.scheduleDate);
    const hasSiteVisitExecuted =
      updates.some((u: any) => u.stageKey === 'SITE_MEASUREMENT' && u.executedDate) &&
      Boolean(project.stageDates.get('SITE_MEASUREMENT')?.executedDate);

    if (
      hasSiteVisitScheduled &&
      (!project.projectStatus || project.projectStatus === 'PAYMENT_RECEIVED')
    ) {
      project.projectStatus = 'SITE_MEASUREMENT';
    }

    if (project.projectStatus !== 'CUSTOMER_APPROVAL') {
      project.drawingApprovalReminderStopped = true;
      project.drawingApprovalReminderNextDueAt = undefined;
    }

    autoFillExecutedDatesForCompletedStages(project);

    // Production Payment reminders ONLY run while in ENGINEERING (auto-enroll even when moved directly without Approve Drawing button)
    if (project.projectStatus !== 'ENGINEERING') {
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    } else {
      ensureProductionPaymentReminderScheduled(project);
    }

    // Readiness Payment (QUALITY_CHECK) and all later stages must never send or keep Production stage interval updates scheduled
    if (READINESS_AND_LATER_STAGES.includes(project.projectStatus)) {
      project.nextUpdateAt = undefined;
      if (project.whatsapp) {
        project.whatsapp.nextUpdateAt = undefined;
      }
      project.productionPaymentReminderStopped = true;
      project.productionPaymentReminderNextDueAt = undefined;
      project.productionPaymentReminderScheduledAt = undefined;
    }

    await project.save();
    invalidateApiCache('projects:');

    if (hasPaymentExecuted) {
      await triggerAdvancePaymentReminderForCRM(project._id);
    }
    if (hasSiteVisitScheduled) {
      await dismissScheduleDateRemindersForProject(project._id);
      const siteMeasurementUpdate = updates.find((u: any) => u.stageKey === 'SITE_MEASUREMENT' && u.scheduleDate);
      if (siteMeasurementUpdate) {
        await dispatchSiteVisitScheduledMessage(
          project,
          siteMeasurementUpdate.scheduleDate,
          (siteMeasurementUpdate as any).time,
          req.user
        );
      }
    }
    if (hasSiteVisitExecuted) {
      await dispatchSiteVisitCompletedMessage(project, req.user);
    }

    await ensureProjectCustomerPopulated(project);
    return res.json({ success: true, data: project });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/projects/:id/notes
 */
projectRouter.post('/:id/notes', async (req: AuthRequest, res: Response) => {
  try {
    const { note } = req.body;
    if (!note) {
      return res.status(400).json({ success: false, message: 'Note text is required' });
    }

    let project: any = null;
    if (Types.ObjectId.isValid(req.params.id)) {
      project = await Project.findById(req.params.id);
    } else {
      project = await Project.findOne({ projectId: req.params.id.toUpperCase() });
    }
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'NOTE',
      description: note,
      userId: req.user?._id,
      userName: req.user?.name,
    });

    return res.json({ success: true, message: 'Note added successfully' });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

interface UploadedDrawingSlotFile {
  slot: 'drawing' | 'cabin';
  filename: string;
  filePath: string;
  originalName: string;
  mimeType: string;
}

const MAX_MONGO_BACKUP_BYTES = 10 * 1024 * 1024; // Keep well under MongoDB 16MB BSON doc limit

async function finalizeProjectDrawingAndCabinUpload(
  project: any,
  uploadedFiles: UploadedDrawingSlotFile[],
  req: AuthRequest,
  options?: { isRevised?: boolean }
) {
  const isRevised = Boolean(options?.isRevised);
  const drawingFile = uploadedFiles.find((f) => f.slot === 'drawing');
  const cabinFile = uploadedFiles.find((f) => f.slot === 'cabin');

  for (const uf of uploadedFiles) {
    const fileUrl = `/uploads/${uf.filename}`;
    if (uf.slot === 'drawing') {
      project.drawingUrl = fileUrl;
      project.drawingMimeType = uf.mimeType || 'application/pdf';
      project.drawingOriginalName = uf.originalName || uf.filename;
    } else {
      project.cabinDesignUrl = fileUrl;
      project.cabinDesignMimeType = uf.mimeType || 'application/pdf';
      project.cabinDesignOriginalName = uf.originalName || uf.filename;
    }

    try {
      if (fs.existsSync(uf.filePath)) {
        const stat = fs.statSync(uf.filePath);
        if (stat.size <= MAX_MONGO_BACKUP_BYTES) {
          const b64 = fs.readFileSync(uf.filePath).toString('base64');
          await mongoose.connection.collection('project_drawings').updateOne(
            { projectId: project._id, slot: uf.slot },
            {
              $set: {
                projectId: project._id,
                projectCode: project.projectId,
                slot: uf.slot,
                fileUrl,
                fileData: b64,
                mimeType: uf.mimeType || 'application/pdf',
                originalName: uf.originalName || uf.filename,
                ...(uf.slot === 'drawing'
                  ? {
                      drawingUrl: fileUrl,
                      drawingData: b64,
                      drawingMimeType: uf.mimeType || 'application/pdf',
                      drawingOriginalName: uf.originalName || uf.filename,
                    }
                  : {
                      cabinDesignUrl: fileUrl,
                      cabinDesignData: b64,
                      cabinDesignMimeType: uf.mimeType || 'application/pdf',
                      cabinDesignOriginalName: uf.originalName || uf.filename,
                    }),
                updatedAt: new Date(),
              },
            },
            { upsert: true }
          );
        }
      }
    } catch (encodeErr: any) {
      console.warn(`[DrawingUpload] Unable to store ${uf.slot} base64 backup in MongoDB:`, encodeErr.message);
    }
  }

  const prevStatus = project.projectStatus;
  if (!isRevised) {
    // Standard upload: Automatically set DESIGN schedule & executed dates to today
    if (!project.stageDates) project.stageDates = new Map();
    const currentDates = project.stageDates.get('DESIGN') || {};
    currentDates.scheduleDate = new Date();
    currentDates.executedDate = new Date();
    project.stageDates.set('DESIGN', currentDates);

    // Advance to next stage (CUSTOMER_APPROVAL) and schedule automatic Drawing & Cabin Approval odd-day reminders
    project.projectStatus = 'CUSTOMER_APPROVAL';
    const drawingNow = new Date();
    project.drawingApprovalReminderCount = 1;
    project.drawingApprovalReminderLastSentAt = drawingNow;
    project.drawingApprovalReminderNextDueAt = new Date(drawingNow.getTime() + 2 * 24 * 60 * 60 * 1000);
    project.drawingApprovalReminderStopped = false;

    autoFillExecutedDatesForCompletedStages(project);
  }
  await project.save();

  const uploadedLabels = [
    drawingFile ? `Drawing (${drawingFile.originalName})` : null,
    cabinFile ? `Cabin Design (${cabinFile.originalName})` : null,
  ]
    .filter(Boolean)
    .join(' & ');

  await logProjectActivity({
    projectId: project._id,
    projectCode: project.projectId,
    type: 'DOCUMENT_UPLOAD',
    description: isRevised
      ? `Revised ${uploadedLabels} uploaded (Timeline stage unchanged: ${project.projectStatus}).`
      : `${uploadedLabels} uploaded. DESIGN stage auto-completed. Status advanced from ${prevStatus} to CUSTOMER_APPROVAL.`,
    userId: req.user?._id,
    userName: req.user?.name,
  });

  // Automatically send uploaded Drawing & Cabin Design document(s) + full message content to WhatsApp Group
  let documentSentToGroup = false;
  let documentsSentCount = 0;
  const sentFiles: string[] = [];
  let documentSendError: string | null = null;
  const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;

  await ensureProjectCustomerPopulated(project);
  if (inviteTarget) {
    try {
      const customer = (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId);
      const customerName = resolveProjectCustomerName(project, customer);

      const revisedDocPhrase =
        drawingFile && cabinFile
          ? 'revised elevator drawing and cabin design'
          : drawingFile
          ? 'revised elevator drawing'
          : 'revised cabin design';

      const fullContentMessage = personalizeWhatsAppMessageForCustomer(
        isRevised
          ? `Dear Sir/Madam,\n\nPlease find attached the ${revisedDocPhrase} for your review and confirmation.\n\n*Project:* ${project.projectName} (${project.liftModel || 'Elevator'})\n*Customer:* ${customerName || project.projectName}\n\nKindly review the updated ${drawingFile && cabinFile ? 'documents' : 'document'} and share your confirmation in this group.\n\nRegards,\nAlpha Elevators Team`
          : `Dear Sir/Madam,\n\nThe elevator drawing and cabin design are ready for your review and approval.\n\n*Project:* ${project.projectName} (${project.liftModel || 'Elevator'})\n*Customer:* ${customerName || project.projectName}\n*Stage:* Drawing and Cabin Design Approval\n\nKindly review and confirm your approval to proceed to the next stage.\n\nPlease note that once the cabin design is approved and the 40% production payment is received, we will proceed with production, and material delivery will take 120 days from that date.\n\nRegards,\nAlpha Elevators Team`,
        customerName
      );

      const activeBot = getWhatsAppBotForUser(req.user);
      const botStatus = activeBot.getStatus();
      if (botStatus.isConnected) {
        // Order: Drawing first, Cabin Design second; attach full message on the final document
        // so both files appear neatly stacked right above the full message content in WhatsApp.
        const orderedDispatch: UploadedDrawingSlotFile[] = [
          ...(drawingFile ? [drawingFile] : []),
          ...(cabinFile ? [cabinFile] : []),
        ];

        const errors: string[] = [];
        for (let i = 0; i < orderedDispatch.length; i++) {
          const item = orderedDispatch[i];
          const isLastDoc = i === orderedDispatch.length - 1;
          const docLabel =
            item.slot === 'drawing'
              ? isRevised
                ? 'Revised Elevator Drawing'
                : 'Elevator Drawing'
              : isRevised
              ? 'Revised Cabin Design'
              : 'Cabin Design';
          const docCaption = isLastDoc
            ? fullContentMessage
            : `📄 *${docLabel}* — ${project.projectName} (${project.projectId})`;

          if (i > 0) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }

          const docRes = await activeBot.sendDocumentToGroup(
            inviteTarget,
            item.filePath,
            item.originalName || item.filename,
            docCaption
          );

          if (docRes.success) {
            documentsSentCount++;
            documentSentToGroup = true;
            sentFiles.push(item.originalName || item.filename);

            const sentAt = new Date();
            await WhatsAppMessageLog.create({
              projectId: project._id,
              groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
              messageText: `[${isRevised ? 'REVISED ' : ''}DOCUMENT DISPATCHED (${item.slot === 'drawing' ? 'DRAWING' : 'CABIN DESIGN'})]: ${item.originalName || item.filename}\n${docCaption}`,
              messageType: 'document',
              scheduledAt: sentAt,
              attemptedAt: sentAt,
              sentAt,
              providerMessageId: docRes.messageId,
              status: 'SENT',
              attemptCount: 1,
              isDryRun: false,
            });

            if (isLastDoc) {
              await WhatsAppMessage.create({
                projectId: project._id,
                projectCode: project.projectId,
                customerId: customer?._id || project.customerId,
                customerName: customerName || project.projectName || 'Customer',
                groupId: project.whatsapp?.groupId || project.whatsappGroupId || inviteTarget,
                templateName: isRevised ? 'REVISED_DRAWING_CABIN_UPLOAD' : 'DRAWING_CABIN_APPROVAL',
                messageType: 'document',
                recipientType: 'group',
                direction: 'OUTGOING',
                messageContent: `[${sentFiles.join(' + ')}]\n\n${fullContentMessage}`,
                status: 'SENT',
                metaMessageId: docRes.messageId,
                sentAt,
                isAutomated: true,
              }).catch(() => {});
            }

            console.log(`[DrawingDispatch] ${isRevised ? 'Revised ' : ''}${item.slot} document "${item.originalName}" sent to WhatsApp group for ${project.projectId}`);
          } else {
            errors.push(`${item.slot === 'drawing' ? 'Drawing' : 'Cabin Design'}: ${docRes.error || 'Failed to dispatch'}`);
          }
        }

        if (documentsSentCount > 0) {
          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: isRevised
              ? `${documentsSentCount} revised document(s) (${sentFiles.join(', ')}) sent directly to WhatsApp group via Web Bot (+${botStatus.botPhoneNumber || 'Bot'}) — timeline unchanged`
              : `${documentsSentCount} document(s) (${sentFiles.join(', ')}) + approval message sent directly to WhatsApp group via Web Bot (+${botStatus.botPhoneNumber || 'Bot'})`,
            userId: req.user?._id,
            userName: req.user?.name,
          });
        }
        if (errors.length > 0) {
          documentSendError = errors.join(' | ');
        }
      } else {
        documentSendError = 'WhatsApp Web Bot is not connected. Files saved in CRM.';
      }
    } catch (err: any) {
      console.error('[DrawingDispatch] Error sending document(s) to group:', err.message);
      documentSendError = err.message;
    }
  }

  // Standard upload only: automatically send 1-to-1 WhatsApp notification to assigned BDM
  if (!isRevised) {
    await sendBdmApprovalNotification(
      project,
      req.user?._id,
      req.user?.name,
      `${uploadedLabels} uploaded and ready for customer sign-off.`,
      req.user
    );
  }

  invalidateApiCache('projects:');
  invalidateApiCache('dashboard:');

  const responseObj = project.toObject();
  delete responseObj.drawingData;

  return {
    success: true,
    isRevised,
    data: responseObj,
    documentSentToGroup,
    documentsSentCount,
    sentFiles,
    documentSendError,
    message: documentSentToGroup
      ? isRevised
        ? documentsSentCount === 2
          ? 'Revised Drawing & Cabin Design (2 files) sent to WhatsApp group — timeline stages unchanged!'
          : `Revised ${uploadedLabels} sent to WhatsApp group — timeline stages unchanged!`
        : documentsSentCount === 2
        ? 'Drawing & Cabin Design (2 files) uploaded and automatically sent to WhatsApp group with message!'
        : `${uploadedLabels} uploaded and automatically sent to WhatsApp group!`
      : isRevised
      ? `Revised ${uploadedLabels} saved successfully (timeline stages unchanged).`
      : `${uploadedLabels} uploaded successfully.`,
  };
}

/**
 * POST /api/projects/:id/drawing-chunk
 * Chunked upload receiver (~450KB per chunk) so large Drawing & Cabin Design PDFs/images
 * never fail with HTTP 413 even behind Nginx's default 1MB client_max_body_size limit.
 */
projectRouter.post(
  '/:id/drawing-chunk',
  authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER'),
  async (req: AuthRequest, res: Response) => {
    try {
      const { uploadId, slot, chunkIndex, totalChunks, data } = req.body || {};
      if (!uploadId || typeof uploadId !== 'string') {
        return res.status(400).json({ success: false, message: 'uploadId is required' });
      }
      if (slot !== 'drawing' && slot !== 'cabin') {
        return res.status(400).json({ success: false, message: 'slot must be "drawing" or "cabin"' });
      }
      if (typeof data !== 'string' || !data) {
        return res.status(400).json({ success: false, message: 'chunk data is required' });
      }
      const idx = Number(chunkIndex);
      const total = Number(totalChunks);
      if (!Number.isInteger(idx) || idx < 0 || !Number.isInteger(total) || total < 1 || idx >= total) {
        return res.status(400).json({ success: false, message: 'Invalid chunkIndex or totalChunks' });
      }

      const safeUploadId = uploadId.replace(/[^a-zA-Z0-9_-]/g, '');
      const safeProjectId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const chunksDir = path.join(ensureUploadsDir(), 'tmp-chunks', `${safeProjectId}_${safeUploadId}_${slot}`);
      if (!fs.existsSync(chunksDir)) {
        fs.mkdirSync(chunksDir, { recursive: true });
      }

      const chunkBuf = Buffer.from(data, 'base64');
      fs.writeFileSync(path.join(chunksDir, `${String(idx).padStart(6, '0')}.part`), chunkBuf);

      return res.json({
        success: true,
        receivedChunk: idx,
        totalChunks: total,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/drawing-complete
 * Reassembles chunked Drawing and/or Cabin Design files, saves them, and auto-dispatches both to WhatsApp group.
 */
projectRouter.post(
  '/:id/drawing-complete',
  authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER'),
  async (req: AuthRequest, res: Response) => {
    try {
      const project = await Project.findById(req.params.id);
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      const { uploadId, files, isRevised } = req.body || {};
      if (!uploadId || !Array.isArray(files) || files.length === 0) {
        return res.status(400).json({ success: false, message: 'uploadId and files metadata are required' });
      }
      const isRevisedUpload = isRevised === true || isRevised === 'true';

      const safeUploadId = String(uploadId).replace(/[^a-zA-Z0-9_-]/g, '');
      const safeProjectId = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const activeDir = ensureUploadsDir();
      const assembledFiles: UploadedDrawingSlotFile[] = [];

      for (const fMeta of files) {
        const slot: 'drawing' | 'cabin' = fMeta?.slot === 'cabin' ? 'cabin' : 'drawing';
        const totalChunks = Number(fMeta?.totalChunks || 0);
        const origName = path.basename(String(fMeta?.originalName || `${slot}.pdf`));
        const mimeType = String(fMeta?.mimeType || 'application/pdf');
        const chunksDir = path.join(activeDir, 'tmp-chunks', `${safeProjectId}_${safeUploadId}_${slot}`);

        if (!fs.existsSync(chunksDir) || totalChunks < 1) {
          return res.status(400).json({ success: false, message: `Missing uploaded chunks for ${slot}` });
        }

        const safeCleanName = origName.replace(/[^a-zA-Z0-9._-]/g, '_');
        const ext = path.extname(safeCleanName) || '.pdf';
        const finalFilename = `${project._id}-${slot}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        const finalFilePath = path.join(activeDir, finalFilename);

        const writeStream = fs.createWriteStream(finalFilePath);
        try {
          for (let i = 0; i < totalChunks; i++) {
            const partPath = path.join(chunksDir, `${String(i).padStart(6, '0')}.part`);
            if (!fs.existsSync(partPath)) {
              writeStream.close();
              throw new Error(`Missing chunk ${i + 1}/${totalChunks} for ${origName}`);
            }
            const partBuf = fs.readFileSync(partPath);
            if (!writeStream.write(partBuf)) {
              await new Promise<void>((resolve) => writeStream.once('drain', () => resolve()));
            }
          }
          await new Promise<void>((resolve, reject) => {
            writeStream.on('finish', () => resolve());
            writeStream.on('error', reject);
            writeStream.end();
          });
        } finally {
          try {
            fs.rmSync(chunksDir, { recursive: true, force: true });
          } catch {}
        }

        assembledFiles.push({
          slot,
          filename: finalFilename,
          filePath: finalFilePath,
          originalName: origName,
          mimeType,
        });
      }

      const result = await finalizeProjectDrawingAndCabinUpload(project, assembledFiles, req, {
        isRevised: isRevisedUpload,
      });
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/drawing
 * Direct multipart upload supporting 1 or 2 files: 'drawing' and/or 'cabin'
 */
projectRouter.post(
  '/:id/drawing',
  authorize('ADMIN', 'CRM', 'MANAGER', 'BDM', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER'),
  handleDrawingUploadMiddleware,
  async (req: AuthRequest, res: Response) => {
    try {
      const project = await Project.findById(req.params.id);
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      const filesObj = (req.files || {}) as { [fieldname: string]: Express.Multer.File[] };
      const drawingMulter = filesObj.drawing?.[0] || req.file;
      const cabinMulter = filesObj.cabin?.[0];

      if (!drawingMulter && !cabinMulter) {
        return res.status(400).json({ success: false, message: 'Please attach at least one Drawing or Cabin Design file.' });
      }

      const activeDir = ensureUploadsDir();
      const uploadedFiles: UploadedDrawingSlotFile[] = [];
      if (drawingMulter) {
        uploadedFiles.push({
          slot: 'drawing',
          filename: drawingMulter.filename,
          filePath: drawingMulter.path ? path.resolve(drawingMulter.path) : path.resolve(activeDir, drawingMulter.filename),
          originalName: drawingMulter.originalname || drawingMulter.filename,
          mimeType: drawingMulter.mimetype || 'application/pdf',
        });
      }
      if (cabinMulter) {
        uploadedFiles.push({
          slot: 'cabin',
          filename: cabinMulter.filename,
          filePath: cabinMulter.path ? path.resolve(cabinMulter.path) : path.resolve(activeDir, cabinMulter.filename),
          originalName: cabinMulter.originalname || cabinMulter.filename,
          mimeType: cabinMulter.mimetype || 'application/pdf',
        });
      }

      const isRevisedUpload = req.body?.isRevised === true || req.body?.isRevised === 'true';
      const result = await finalizeProjectDrawingAndCabinUpload(project, uploadedFiles, req, {
        isRevised: isRevisedUpload,
      });
      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/notify-bdm
 * Sends a 1-to-1 WhatsApp approval request to the assigned BDM via WATI
 */
projectRouter.post('/:id/notify-bdm', authorize('ADMIN', 'CRM', 'MANAGER', 'BDM'), async (req: AuthRequest, res: Response) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    const { note } = req.body;
    const result = await sendBdmApprovalNotification(project, req.user?._id, req.user?.name, note, req.user);

    if (!result.success) {
      return res.status(400).json({
        success: false,
        message: result.reason || result.error || 'Failed to dispatch 1-to-1 WATI message to BDM',
      });
    }

    return res.json({
      success: true,
      message: `1-to-1 WhatsApp approval request sent to BDM successfully via ${result.provider || 'WhatsApp'}!`,
      data: result,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/projects/:id/request-payment
 * Allows CRM / Admin / Manager to request payment collection from the Accountant
 */
projectRouter.post('/:id/request-payment', authorize('ADMIN', 'CRM', 'MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    const { requestedAmount, paymentType, notes, accountantPhone, accountantName } = req.body;

    // Resolve Accountant contact details
    let targetAccountantPhone = accountantPhone ? String(accountantPhone).trim() : '';
    let targetAccountantName = accountantName ? String(accountantName).trim() : '';
    if (!targetAccountantPhone) {
      const accountantUser =
        (await User.findOne({ role: 'ACCOUNTANT', isActive: { $ne: false }, phone: { $exists: true, $ne: '' } })) ||
        (await User.findOne({ role: 'ACCOUNTANT' }));
      if (accountantUser) {
        targetAccountantPhone = accountantUser.phone || '';
        targetAccountantName = targetAccountantName || accountantUser.name || '';
      }
    }
    if (!targetAccountantPhone) {
      targetAccountantPhone = '+91 98400 99881';
    }
    if (!targetAccountantName) {
      targetAccountantName = 'Vincy (Accountant)';
    }

    // Resolve CRM contact phone
    let crmPhone = req.user?.phone;
    if (!crmPhone) {
      const crmUser = await User.findOne({ role: 'CRM', phone: { $exists: true, $ne: '' } });
      crmPhone = crmUser?.phone || '+91 93848 20316';
    }

    project.paymentRequest = {
      status: 'REQUESTED',
      requestedAmount: requestedAmount !== undefined && requestedAmount !== null ? Number(requestedAmount) : undefined,
      paymentType: paymentType || 'Milestone Payment',
      requestedBy: req.user?.name || req.user?.email || 'CRM',
      requestedByPhone: crmPhone,
      accountantPhone: targetAccountantPhone,
      accountantName: targetAccountantName,
      requestedAt: new Date(),
      notes: notes ? String(notes).trim() : '',
    };

    await project.save();

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'PAYMENT',
      description: `CRM requested payment collection: ₹${(project.paymentRequest.requestedAmount || 0).toLocaleString('en-IN')} (${project.paymentRequest.paymentType}). Requester: ${project.paymentRequest.requestedBy}`,
      userId: req.user?._id,
      userName: req.user?.name,
    });

    // Send 1-to-1 WhatsApp alert to the Accountant strictly through WhatsApp Web Bot
    let accountantNotified = false;
    let accountantDispatchError: string | null = null;
    const usedProvider = 'WhatsApp Bot';
    const cleanTargetPhone = normalizeWhatsAppPhone(targetAccountantPhone);

    try {
      await ensureProjectCustomerPopulated(project);
      const customer: any = (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId);
      const customerName = resolveProjectCustomerName(project, customer, 'Customer');
      const customerPhone = customer?.phoneNumber || 'N/A';
      const reqAmt = (project.paymentRequest.requestedAmount || 0).toLocaleString('en-IN');
      const orderVal = (project.orderValue || 0).toLocaleString('en-IN');
      const totPaid = (project.totalPaid || 0).toLocaleString('en-IN');
      const balAmt = (project.balanceAmount || 0).toLocaleString('en-IN');

      const accountantMsg = `🔔 *Payment Collection Request* 🔔\n\nDear ${targetAccountantName},\nA payment collection request has been submitted by CRM (*${project.paymentRequest.requestedBy}*).\n\n*Project Details:*\n• *Project:* ${project.projectName} (${project.projectId})\n• *Customer Name:* ${customerName}\n• *Customer Phone:* ${customerPhone}\n• *Total Order Value:* ₹${orderVal}\n• *Total Collected:* ₹${totPaid}\n• *Current Balance:* ₹${balAmt}\n\n*Collection Details:*\n• *Amount to Collect:* ₹${reqAmt}\n• *Payment Stage:* ${project.paymentRequest.paymentType}\n• *Requested By:* ${project.paymentRequest.requestedBy}${crmPhone ? ` (+${crmPhone.replace(/\D/g, '')})` : ''}\n${notes ? `• *CRM Notes:* ${notes}\n` : ''}\nPlease follow up with the customer, collect/verify the payment, and record the payment receipt on the Alpha Elevators CRM dashboard.\n\nThank you,\nAlpha Elevators CRM`;

      const activePayBot = getWhatsAppBotForUser(req.user);
      console.log(`[PaymentRequest] Sending 1-to-1 WhatsApp alert to Accountant ${targetAccountantName} (+${cleanTargetPhone || targetAccountantPhone}) strictly via ${activePayBot.getLabel()}`);
      const botRes = await activePayBot.sendDirectMessage(targetAccountantPhone, accountantMsg);
      const nowTs = new Date();
      const logGroupId = `DIRECT_${cleanTargetPhone || targetAccountantPhone}`;

      if (botRes.success) {
        accountantNotified = true;
        await WhatsAppMessageLog.create({
          projectId: project._id,
          groupId: logGroupId,
          recipientPhone: cleanTargetPhone || targetAccountantPhone,
          recipientName: targetAccountantName,
          messageText: accountantMsg,
          messageType: 'text',
          scheduledAt: nowTs,
          attemptedAt: nowTs,
          sentAt: nowTs,
          providerMessageId: botRes.messageId,
          status: 'SENT',
          attemptCount: 1,
          isDryRun: false,
          metadata: { provider: 'WHATSAPP_BOT', type: 'ACCOUNTANT_PAYMENT_REQUEST', directJid: botRes.directJid },
        });

        if (customer?._id) {
          await WhatsAppMessage.create({
            projectId: project._id,
            projectCode: project.projectId,
            customerId: customer._id,
            customerName,
            groupId: logGroupId,
            templateName: 'ACCOUNTANT_PAYMENT_REQUEST',
            metaMessageId: botRes.messageId,
            messageType: 'text',
            recipientType: 'individual',
            direction: 'OUTGOING',
            senderName: req.user?.name || 'CRM',
            senderPhone: cleanTargetPhone || targetAccountantPhone,
            messageContent: accountantMsg,
            status: 'SENT',
            sentAt: nowTs,
            isAutomated: true,
          }).catch(() => {});
        }

        console.log(`[PaymentRequest] 1-to-1 message sent directly to Accountant (+${cleanTargetPhone || targetAccountantPhone}) via WhatsApp Web Bot! ID: ${botRes.messageId}`);

        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'WHATSAPP_SENT',
          description: `1-to-1 WhatsApp payment request alert sent to Accountant ${targetAccountantName} (+${cleanTargetPhone || targetAccountantPhone}) via ${usedProvider}`,
          userId: req.user?._id,
          userName: req.user?.name,
        });
      } else {
        accountantDispatchError = botRes.error || 'WhatsApp Web Bot failed to dispatch 1-to-1 message';
        console.warn(`[PaymentRequest] WhatsApp Web Bot dispatch failed for Accountant (+${cleanTargetPhone || targetAccountantPhone}): ${accountantDispatchError}`);
        await WhatsAppMessageLog.create({
          projectId: project._id,
          groupId: logGroupId,
          recipientPhone: cleanTargetPhone || targetAccountantPhone,
          recipientName: targetAccountantName,
          messageText: accountantMsg,
          messageType: 'text',
          scheduledAt: nowTs,
          attemptedAt: nowTs,
          status: 'FAILED',
          attemptCount: 1,
          lastError: accountantDispatchError,
          isDryRun: false,
          metadata: { provider: 'WHATSAPP_BOT', type: 'ACCOUNTANT_PAYMENT_REQUEST' },
        }).catch(() => {});
      }
    } catch (msgErr: any) {
      console.error('[PaymentRequest] Failed to dispatch WhatsApp Bot message to accountant:', msgErr.message);
      accountantDispatchError = msgErr.message;
    }

    const latestBotStatus = whatsAppWebBot.getStatus();
    return res.json({
      success: true,
      message: accountantNotified
        ? `Payment collection request sent to Accountant (${targetAccountantName}) and 1-to-1 WhatsApp alert dispatched via WhatsApp Bot!`
        : `Payment collection request saved for Accountant (${targetAccountantName}), but WhatsApp Bot alert failed: ${accountantDispatchError || 'WhatsApp Bot is disconnected'}`,
      data: project,
      accountantNotified,
      accountantDispatchError,
      usedProvider,
      botConnected: latestBotStatus.isConnected,
      botPhoneNumber: latestBotStatus.botPhoneNumber,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/projects/:id/request-payment
 * Cancels a pending payment collection request
 */
projectRouter.delete('/:id/request-payment', authorize('ADMIN', 'CRM', 'MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    project.paymentRequest = {
      status: 'NONE',
    };

    await project.save();

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'PAYMENT',
      description: `CRM payment collection request cancelled by ${req.user?.name || 'CRM'}`,
      userId: req.user?._id,
      userName: req.user?.name,
    });

    return res.json({
      success: true,
      message: 'Payment collection request cancelled successfully',
      data: project,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * Helper: Saves a base64 image dataUrl to disk in the uploads directory
 */
function saveBase64StageImageToDisk(
  projectCodeOrId: string,
  stageKey: string,
  dataUrlOrBase64: string,
  idx = 0
): string | null {
  try {
    if (!dataUrlOrBase64 || typeof dataUrlOrBase64 !== 'string') return null;
    // If already an uploaded URL path, return as-is
    if (dataUrlOrBase64.startsWith('/uploads/') || dataUrlOrBase64.startsWith('/api/uploads/') || dataUrlOrBase64.startsWith('http')) {
      return dataUrlOrBase64;
    }

    let ext = '.jpg';
    let base64Data = dataUrlOrBase64;
    const match = dataUrlOrBase64.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (match) {
      const subtype = match[1].toLowerCase();
      if (subtype.includes('png')) ext = '.png';
      else if (subtype.includes('webp')) ext = '.webp';
      else ext = '.jpg';
      base64Data = match[2];
    } else if (dataUrlOrBase64.includes(',')) {
      base64Data = dataUrlOrBase64.split(',')[1];
    }

    const buffer = Buffer.from(base64Data, 'base64');
    if (!buffer || buffer.length === 0) return null;

    const safeProj = String(projectCodeOrId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeStage = String(stageKey).replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `stage-${safeProj}-${safeStage}-${Date.now()}-${idx}${ext}`;
    const targetDir = ensureUploadsDir();
    const fullPath = path.join(targetDir, filename);
    fs.writeFileSync(fullPath, buffer);

    return `/api/uploads/${filename}`;
  } catch (err: any) {
    console.error('[StageImageSave] Error saving stage image:', err.message);
    return null;
  }
}

/**
 * Helper: Resolves an uploaded stage image URL (/api/uploads/... or /uploads/... or data:image/...) to an existing file path on disk
 */
function resolveStageImageDiskPath(imageUrl: string, projectCodeOrId: string, stageKey: string): string | null {
  try {
    if (!imageUrl) return null;
    if (imageUrl.startsWith('data:image/')) {
      const savedUrl = saveBase64StageImageToDisk(projectCodeOrId, stageKey, imageUrl, 0);
      if (!savedUrl) return null;
      imageUrl = savedUrl;
    }

    const fileName = path.basename(imageUrl.split('?')[0]);
    const candidateDirs = [
      ensureUploadsDir(),
      path.resolve(__dirname, '../../uploads'),
      path.resolve(__dirname, '../uploads'),
      path.resolve(process.cwd(), 'backend/uploads'),
      path.resolve(process.cwd(), 'uploads'),
    ];

    for (const dir of candidateDirs) {
      const candidatePath = path.join(dir, fileName);
      if (fs.existsSync(candidatePath)) {
        return candidatePath;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Helper: Converts a local /uploads/... or /api/uploads/... image URL into a data:image/...;base64,... URL
 * so the browser renders it inline without cross-origin or static-path issues.
 */
function imageUrlToDataUrl(imageUrl: string, projectCodeOrId: string, stageKey: string): string {
  try {
    if (!imageUrl || typeof imageUrl !== 'string') return '';
    if (imageUrl.startsWith('data:image/')) return imageUrl;

    const diskPath = resolveStageImageDiskPath(imageUrl, projectCodeOrId, stageKey);
    if (diskPath && fs.existsSync(diskPath)) {
      const ext = path.extname(diskPath).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const b64 = fs.readFileSync(diskPath).toString('base64');
      if (b64) {
        return `data:${mime};base64,${b64}`;
      }
    }
    return imageUrl;
  } catch {
    return imageUrl;
  }
}

/**
 * Migrates any multi-megabyte inline data:image/... strings stored inside Project.installationStages
 * and any multi-megabyte inline drawingData PDFs out of the main projects collection (to disk + project_drawings collection)
 * so the projects collection in MongoDB stays compact (~150KB instead of 18.7MB) and fast to query.
 */
export async function slimProjectInstallationStageImages(): Promise<void> {
  try {
    // 1. Offload inline drawingData from projects collection to disk + project_drawings collection
    const projectsWithDrawingData = await Project.find({
      drawingData: { $exists: true, $nin: [null, ''] },
    })
      .select('+drawingData projectId drawingUrl drawingMimeType drawingOriginalName')
      .lean();

    if (projectsWithDrawingData.length > 0) {
      const targetDir = ensureUploadsDir();
      const drawingsCol = mongoose.connection.collection('project_drawings');
      for (const p of projectsWithDrawingData) {
        if (p.drawingData) {
          if (p.drawingUrl) {
            try {
              const safeFilename = path.basename(p.drawingUrl);
              const diskPath = path.join(targetDir, safeFilename);
              if (!fs.existsSync(diskPath)) {
                fs.writeFileSync(diskPath, Buffer.from(p.drawingData, 'base64'));
              }
            } catch { }
          }
          await drawingsCol.updateOne(
            { projectId: p._id },
            {
              $set: {
                projectId: p._id,
                projectCode: p.projectId,
                drawingUrl: p.drawingUrl,
                drawingData: p.drawingData,
                drawingMimeType: p.drawingMimeType || 'application/pdf',
                drawingOriginalName: p.drawingOriginalName,
                updatedAt: new Date(),
              },
            },
            { upsert: true }
          );
          await Project.updateOne({ _id: p._id }, { $unset: { drawingData: 1 } });
        }
      }
      console.log(`[ProjectSlim] Offloaded inline drawingData to project_drawings & disk for ${projectsWithDrawingData.length} project(s).`);
    }

    // 2. Offload inline base64 stage images from projects.installationStages to disk
    const projectsWithInlineImages = await Project.find({
      $or: [
        { 'installationStages.imageUrl': /^data:image\// },
        { 'installationStages.images': /^data:image\// },
      ],
    }).select('projectId installationStages');

    let slimmedCount = 0;
    for (const proj of projectsWithInlineImages) {
      if (!Array.isArray(proj.installationStages)) continue;
      let changed = false;
      const stages = proj.installationStages.map((s: any) => {
        const plain = typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s };
        if (Array.isArray(plain.images) && plain.images.length > 0) {
          plain.images = plain.images.map((img: string, idx: number) => {
            if (typeof img === 'string' && img.startsWith('data:image/')) {
              const saved = saveBase64StageImageToDisk(proj.projectId || String(proj._id), plain.stageKey || 'STAGE', img, idx);
              if (saved) {
                changed = true;
                return saved;
              }
            }
            return img;
          });
        }
        if (typeof plain.imageUrl === 'string' && plain.imageUrl.startsWith('data:image/')) {
          const firstSaved =
            Array.isArray(plain.images) && plain.images[0] && !plain.images[0].startsWith('data:image/')
              ? plain.images[0]
              : saveBase64StageImageToDisk(proj.projectId || String(proj._id), plain.stageKey || 'STAGE', plain.imageUrl, 0);
          if (firstSaved) {
            plain.imageUrl = firstSaved;
            changed = true;
          }
        }
        return plain;
      });

      if (changed) {
        await Project.updateOne({ _id: proj._id }, { $set: { installationStages: stages } });
        slimmedCount++;
      }
    }

    if (slimmedCount > 0) {
      console.log(`[StageImageSlim] Offloaded inline base64 stage photos to disk for ${slimmedCount} project(s).`);
    }
  } catch (err: any) {
    console.warn('[StageImageSlim] Warning offloading inline stage images:', err.message);
  }
}

/**
 * Helper: Hydrates stage images so every stage has inline data:image/... URLs for instant rendering
 */
function hydrateStagesWithInlineImages(stages: any[], projectCodeOrId: string): any[] {
  if (!Array.isArray(stages)) return [];
  return stages.map((s: any) => {
    const plain = typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s };
    const rawList: string[] =
      Array.isArray(plain.images) && plain.images.length > 0
        ? plain.images
        : plain.imageUrl
          ? [plain.imageUrl]
          : [];
    if (rawList.length > 0) {
      const hydrated = rawList
        .map((u) => imageUrlToDataUrl(u, projectCodeOrId, plain.stageKey || 'STAGE'))
        .filter(Boolean);
      plain.images = hydrated;
      plain.imageUrl = hydrated[0] || plain.imageUrl || '';
    }
    return plain;
  });
}

/**
 * GET /api/projects/installation-stages/pending-approvals
 * Returns all projects that have installation stages awaiting Technical Manager (Kishore) approval
 */
projectRouter.get(
  '/installation-stages/pending-approvals',
  authorize('TECHNICAL_MANAGER', 'ADMIN', 'CRM', 'MANAGER', 'TECHNICAL_LEAD', 'LOGISTICS_TL', 'SITE_INSPECTOR'),
  async (_req: AuthRequest, res: Response) => {
    try {
      const projects = await Project.find({
        'installationStages.approvalStatus': 'PENDING_APPROVAL',
      })
        .populate('customerId', 'fullName phoneNumber whatsappNumber city customerId')
        .sort({ updatedAt: -1 })
        .lean();

      const pendingItems: any[] = [];
      for (const proj of projects) {
        const cust: any = proj.customerId || {};
        const resolvedCustName = resolveProjectCustomerName(proj, cust, 'Customer');
        const hydratedStages = hydrateStagesWithInlineImages(
          proj.installationStages || [],
          proj.projectId || String(proj._id)
        );
        for (const st of hydratedStages) {
          if (st.approvalStatus === 'PENDING_APPROVAL') {
            pendingItems.push({
              projectId: proj._id,
              projectCode: proj.projectId,
              projectName: proj.projectName,
              siteAddress: proj.siteAddress,
              liftModel: proj.liftModel,
              assignedTl: proj.assignedTl || cust.assignedTl || '',
              customerName: resolvedCustName,
              customerCity: cust.city || '',
              customerCode: cust.customerId || proj.customerCode || '',
              whatsappGroupName: proj.whatsappGroupName || proj.whatsapp?.groupName || '',
              hasWhatsAppGroup: Boolean(proj.whatsapp?.inviteLink || proj.whatsapp?.groupId || proj.whatsappGroupId),
              stage: st,
            });
          }
        }
      }

      return res.json({
        success: true,
        count: pendingItems.length,
        data: pendingItems,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * GET /api/projects/:id/installation-stages
 * Returns the 11-stage installation programme for a project (auto-initialized if empty)
 */
projectRouter.get('/:id/installation-stages', async (req: AuthRequest, res: Response) => {
  try {
    const project = await Project.findById(req.params.id);
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    let stages = project.installationStages;
    if (!stages || stages.length === 0 || !stages[0]?.stageName) {
      const installDate =
        project.installationDate ||
        project.stageDates?.get('INSTALLATION')?.scheduleDate ||
        new Date();
      stages = generateInitialSchedule(installDate, DEFAULT_INSTALLATION_STAGES) as any;
      project.installationStages = stages;
      await project.save();
    }

    const hydrated = hydrateStagesWithInlineImages(
      stages as any[],
      project.projectId || String(project._id)
    );

    return res.json({ success: true, data: hydrated });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/projects/:id/installation-stages/update-stage
 * Updates a stage date, handles reason (Holiday / Technical Issue),
 * uploads stage completion photo(s), and routes completed stages to Technical Manager (Kishore) for approval
 * BEFORE dispatching any completion message to the customer's WhatsApp group.
 */
projectRouter.post(
  '/:id/installation-stages/update-stage',
  authorize('ADMIN', 'CRM', 'MANAGER', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER', 'LOGISTICS_TL', 'SITE_INSPECTOR'),
  async (req: AuthRequest, res: Response) => {
    try {
      const {
        stageKey,
        startDate,
        completeDate,
        status,
        reason,
        notes,
        sendWhatsApp,
        imageBase64,
        imagesBase64,
        replaceImages,
      } = req.body;
      const project = await Project.findById(req.params.id).populate('customerId');
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      let stages: any[] = [];
      if (project.installationStages && project.installationStages.length > 0 && project.installationStages[0]?.stageName) {
        stages = project.installationStages.map((s: any) =>
          typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s }
        );
      } else {
        const installDate =
          project.installationDate ||
          project.stageDates?.get('INSTALLATION')?.scheduleDate ||
          new Date();
        stages = generateInitialSchedule(installDate, DEFAULT_INSTALLATION_STAGES) as any;
      }

      const oldStage = stages.find((s: any) => s.stageKey === stageKey);
      if (!oldStage) {
        return res.status(404).json({ success: false, message: `Stage "${stageKey}" not found` });
      }
      const oldCompleteDate = oldStage?.completeDate || '';

      // Process any newly uploaded stage photos
      const incomingBase64List: string[] = [];
      if (Array.isArray(imagesBase64)) {
        for (const item of imagesBase64) {
          if (typeof item === 'string' && item.trim()) incomingBase64List.push(item.trim());
          else if (item && typeof item.dataUrl === 'string' && item.dataUrl.trim()) incomingBase64List.push(item.dataUrl.trim());
        }
      }
      if (typeof imageBase64 === 'string' && imageBase64.trim()) {
        incomingBase64List.push(imageBase64.trim());
      }

      const savedNewUrls: string[] = [];
      incomingBase64List.forEach((b64, idx) => {
        // Save stage image to disk and store compact /api/uploads/... URL in MongoDB so Project documents stay small & fast.
        // hydrateStagesWithInlineImages() hydrates disk URLs to inline data:image/... when serving the 11-stage table.
        const diskUrl = saveBase64StageImageToDisk(project.projectId || String(project._id), stageKey, b64, idx);
        if (diskUrl) {
          savedNewUrls.push(diskUrl);
        } else if (b64.startsWith('data:image/')) {
          savedNewUrls.push(b64);
        }
      });

      const isPhotoOnlyUpdate = reason === 'PHOTO_UPLOAD';

      // Run working days cascade update if dates were changed (Saturdays and Sundays automatically neglected)
      let updatedStages: any[];
      if (isPhotoOnlyUpdate && !status) {
        updatedStages = stages;
      } else {
        updatedStages = cascadeScheduleUpdates(
          stages as any,
          stageKey,
          startDate || oldStage.startDate,
          completeDate || oldStage.completeDate,
          reason === 'HOLIDAY' || reason === 'TECHNICAL_ISSUE' ? reason : undefined,
          notes
        );
      }

      const st = updatedStages.find((s: any) => s.stageKey === stageKey);
      if (st) {
        const existingImages: string[] = Array.isArray(st.images)
          ? [...st.images]
          : st.imageUrl
            ? [st.imageUrl]
            : [];

        if (savedNewUrls.length > 0) {
          const merged = replaceImages ? savedNewUrls : Array.from(new Set([...existingImages, ...savedNewUrls]));
          st.images = merged;
          st.imageUrl = merged[0] || '';
        } else if (existingImages.length > 0) {
          st.images = existingImages;
          st.imageUrl = existingImages[0];
        }

        st.lastUpdatedBy = req.user?.name || 'Team Lead';
        st.lastUpdatedAt = new Date();
      }

      // If marking stage as COMPLETED (Done): require stage photo and route for Kishore approval (NO WhatsApp group message yet)
      const isMarkingCompleted = status === 'COMPLETED';
      if (isMarkingCompleted && st) {
        const hasUploadedPhoto = Boolean(st.imageUrl || (Array.isArray(st.images) && st.images.length > 0));
        if (!hasUploadedPhoto) {
          return res.status(400).json({
            success: false,
            message: `Please upload a photo for Stage ${st.slNo} ("${st.stageName}") before marking it as Done.`,
          });
        }

        st.status = 'COMPLETED';
        st.approvalStatus = 'PENDING_APPROVAL';
        st.submittedBy = req.user?.name || 'Team Lead';
        st.submittedByRole = req.user?.role || 'LOGISTICS_TL';
        st.submittedAt = new Date();
        st.rejectionReason = '';
        st.whatsappSent = false;
      } else if (status && st) {
        st.status = status;
      }

      project.installationStages = updatedStages as any;
      project.markModified('installationStages');

      // Synchronize overall Handover date in project stageDates
      const handoverStage = updatedStages.find((s: any) => s.stageKey === 'HANDOVER');
      if (handoverStage) {
        if (!project.stageDates) project.stageDates = new Map();
        const existingTesting = project.stageDates.get('TESTING') || {};
        project.stageDates.set('TESTING', {
          ...existingTesting,
          scheduleDate: parseDateString(handoverStage.completeDate),
        });
      }

      // Synchronize Installation Start Date in project stageDates
      const firstStage = updatedStages[0];
      if (firstStage) {
        if (!project.stageDates) project.stageDates = new Map();
        const existingInst = project.stageDates.get('INSTALLATION') || {};
        project.stageDates.set('INSTALLATION', {
          ...existingInst,
          scheduleDate: parseDateString(firstStage.startDate),
        });
      }

      await project.save();

      await ensureProjectCustomerPopulated(project);
      const updatedStage = updatedStages.find((s: any) => s.stageKey === stageKey);
      const customer = project.customerId as any;
      const resolvedCustomerName = resolveProjectCustomerName(project, customer, 'Customer');

      // If marked COMPLETED (Done with photo), log activity and alert Kishore via 1-to-1 WhatsApp, DO NOT send to customer WhatsApp group!
      if (isMarkingCompleted && updatedStage) {
        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'CUSTOMER_UPDATE',
          description: `Installation Stage ${updatedStage.slNo}/11 "${updatedStage.stageName}" photo uploaded and marked Done by ${req.user?.name || 'Team Lead'}. Routed to Technical Manager (Kishore) for approval before WhatsApp group dispatch.`,
          userId: req.user?._id,
          userName: req.user?.name,
        });

        // Alert Technical Manager (Kishore) via 1-to-1 WhatsApp message
        try {
          const techManager = await User.findOne({ role: 'TECHNICAL_MANAGER', isActive: true });
          const techManagerPhone = techManager?.phone || '+91 93848 20214';
          const botStatus = whatsAppWebBot.getStatus();
          if (botStatus.isConnected) {
            const alertText =
              `🔔 *ALPHA ELEVATORS — INSTALLATION STAGE APPROVAL REQUIRED*\n\n` +
              `Hello Kishore,\n\n` +
              `A new installation stage completion photo has been uploaded and awaits your approval:\n\n` +
              `*Project:* ${project.projectName} (${project.projectId})\n` +
              `*Customer:* ${resolvedCustomerName} (${customer?.city || project.siteAddress || 'Tamil Nadu'})\n` +
              `*Stage ${updatedStage.slNo}/11:* ${updatedStage.stageName}\n` +
              `*Submitted By:* ${req.user?.name || 'Team Lead'} (${req.user?.role || 'TL'})\n` +
              `*Photos Uploaded:* ${updatedStage.images?.length || 1}\n\n` +
              `👉 Please review the uploaded photo and click *Approve* in the CRM so the stage update + photo is dispatched to the customer WhatsApp group.`;

            whatsAppWebBot.sendDirectMessage(techManagerPhone, alertText).catch((err) => {
              console.warn('[StageApproval] Notice alerting Kishore via WhatsApp:', err.message);
            });
          }
        } catch (alertErr: any) {
          console.warn('[StageApproval] Notice preparing Kishore alert:', alertErr.message);
        }

        return res.json({
          success: true,
          message: `Stage ${updatedStage.slNo} ("${updatedStage.stageName}") photo uploaded & marked Done! Routed to Technical Manager (Kishore) for approval. WhatsApp group message will be sent with photo once Kishore approves.`,
          data: hydrateStagesWithInlineImages(updatedStages, project.projectId || String(project._id)),
          pendingApproval: true,
          whatsappResult: {
            sent: false,
            pendingApproval: true,
            message: 'Awaiting Technical Manager (Kishore) approval before sending to WhatsApp group.',
          },
        });
      }

      if (isPhotoOnlyUpdate && updatedStage) {
        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'DOCUMENT_UPLOAD',
          description: `Uploaded ${savedNewUrls.length || 1} photo(s) for Installation Stage ${updatedStage.slNo}/11 "${updatedStage.stageName}" by ${req.user?.name || 'Team Lead'}.`,
          userId: req.user?._id,
          userName: req.user?.name,
        });

        return res.json({
          success: true,
          message: `Photo uploaded for Stage ${updatedStage.slNo} ("${updatedStage.stageName}").`,
          data: hydrateStagesWithInlineImages(updatedStages, project.projectId || String(project._id)),
        });
      }

      // Activity log for schedule / delay update
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'CUSTOMER_UPDATE',
        description: `Installation stage "${updatedStage?.stageName}" updated by ${req.user?.name || 'Technical Team Lead'}. Complete: ${updatedStage?.completeDate} (Reason: ${reason || 'Progress Adjustment'}). Cascaded schedule to Handover (${handoverStage?.completeDate}).`,
        userId: req.user?._id,
        userName: req.user?.name,
      });

      let whatsappResult = null;

      // WhatsApp Notification to customer group ONLY for schedule changes / delays (Holiday / Technical Issue)
      if (sendWhatsApp && !isMarkingCompleted) {
        const reasonText =
          reason === 'HOLIDAY'
            ? '🌴 Holiday / Official Non-Working Day'
            : reason === 'TECHNICAL_ISSUE'
              ? '⚙️ Technical Issue / On-Site Alignment Delay'
              : 'Operational Schedule Adjustment';

        const whatsappMessage = personalizeWhatsAppMessageForCustomer(
          `🔔 *ALPHA ELEVATORS — INSTALLATION SCHEDULE UPDATE*

Dear Sir/Madam,

*Project:* ${project.projectName} (${project.projectId})
*Customer:* ${resolvedCustomerName} (${customer?.city || project.siteAddress || 'Tamil Nadu'})

⚠️ *Stage Schedule Change:*
*Stage ${updatedStage?.slNo}:* ${updatedStage?.stageName}
*Scheduled Start:* ${formatDateDisplay(parseDateString(updatedStage?.startDate || ''))}
*Revised Completion:* ${formatDateDisplay(parseDateString(updatedStage?.completeDate || ''))}${oldCompleteDate ? ` (Previous: ${formatDateDisplay(parseDateString(oldCompleteDate))})` : ''}

📌 *Reason for Revision:* ${reasonText}
${notes ? `*Technical Notes:* ${notes}\n` : ''}
🗓️ *Updated Final Handover Target:* ${handoverStage ? formatDateDisplay(parseDateString(handoverStage.completeDate)) : 'Scheduled'}

Regards,
Alpha Elevators Team`,
          resolvedCustomerName
        );

        try {
          const targetGroup = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;
          if (targetGroup) {
            const botStatus = whatsAppWebBot.getStatus();
            let sentViaBot = false;
            let providerMsgId = `STAGE_${Date.now()}`;

            if (config.wati.dryRun) {
              sentViaBot = true;
              providerMsgId = `DRY_STAGE_${Date.now()}`;
            } else if (botStatus.isConnected) {
              const botRes = await whatsAppWebBot.sendMessageToGroup(targetGroup, whatsappMessage);
              if (botRes.success) {
                sentViaBot = true;
                providerMsgId = botRes.messageId || providerMsgId;
              }
            }

            await WhatsAppMessageLog.create({
              projectId: project._id,
              groupId: targetGroup,
              messageText: whatsappMessage,
              messageType: 'text',
              scheduledAt: new Date(),
              attemptedAt: new Date(),
              sentAt: sentViaBot ? new Date() : undefined,
              providerMessageId: providerMsgId,
              status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
              attemptCount: 1,
              isDryRun: config.wati.dryRun,
            });

            await WhatsAppMessage.create({
              projectId: project._id,
              projectCode: project.projectId,
              customerId: customer?._id,
              customerName: resolvedCustomerName,
              groupId: targetGroup,
              templateName: 'STAGE_SCHEDULE_UPDATE',
              messageType: 'text',
              recipientType: 'group',
              direction: 'OUTGOING',
              messageContent: whatsappMessage,
              status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
              sentAt: new Date(),
              isAutomated: false,
            });

            whatsappResult = { sent: true, message: 'WhatsApp update sent to customer group successfully' };
          } else {
            whatsappResult = { sent: false, message: 'No WhatsApp group linked to this project' };
          }
        } catch (wErr: any) {
          console.warn('[WhatsApp Stage Notification Error]:', wErr);
          whatsappResult = { sent: false, error: wErr.message };
        }
      }

      return res.json({
        success: true,
        message: 'Installation stage updated and subsequent stages cascaded successfully',
        data: hydrateStagesWithInlineImages(updatedStages, project.projectId || String(project._id)),
        whatsappResult,
      });
    } catch (err: any) {
      console.error('[Update Stage Error]:', err);
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/installation-stages/approve
 * Technical Manager (Kishore) or Admin approves a completed installation stage and dispatches
 * the stage completion message WITH the uploaded image(s) to the customer's WhatsApp group.
 */
projectRouter.post(
  '/:id/installation-stages/approve',
  authorize('TECHNICAL_MANAGER', 'ADMIN'),
  async (req: AuthRequest, res: Response) => {
    try {
      const { stageKey, notes } = req.body;
      const project = await Project.findById(req.params.id).populate('customerId');
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      if (!project.installationStages || project.installationStages.length === 0) {
        return res.status(400).json({ success: false, message: 'No installation stages found on this project' });
      }

      const stages: any[] = project.installationStages.map((s: any) =>
        typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s }
      );

      const targetStage = stages.find((s: any) => s.stageKey === stageKey);
      if (!targetStage) {
        return res.status(404).json({ success: false, message: `Stage "${stageKey}" not found` });
      }

      targetStage.status = 'COMPLETED';
      targetStage.approvalStatus = 'APPROVED';
      targetStage.approvedBy = req.user?.name || 'Kishore (Technical Manager)';
      targetStage.approvedAt = new Date();
      targetStage.rejectionReason = '';

      await ensureProjectCustomerPopulated(project);
      const customer = project.customerId as any;
      const resolvedCustomerName = resolveProjectCustomerName(project, customer, 'Customer');
      const handoverStage = stages.find((s: any) => s.stageKey === 'HANDOVER');
      const nextStage = stages.find((s: any) => s.slNo === (targetStage.slNo || 0) + 1);
      const isHandover = targetStage.slNo === 11 || targetStage.stageKey === 'HANDOVER';

      const whatsappMessage = personalizeWhatsAppMessageForCustomer(
        `✅ *ALPHA ELEVATORS — INSTALLATION STAGE COMPLETED*

Dear Sir/Madam,

*Project:* ${project.projectName} (${project.projectId})
*Customer:* ${resolvedCustomerName} (${customer?.city || project.siteAddress || 'Tamil Nadu'})

🎉 *Stage Completed & Approved:*
*Stage ${targetStage.slNo}/11:* ${targetStage.stageName}
*Status:* COMPLETED ✅
*Completion Date:* ${formatDateDisplay(parseDateString(targetStage.completeDate || formatDateISO(new Date())))}
${notes ? `*Technical Manager Notes:* ${notes}\n` : ''}
${isHandover
          ? '🏆 *Elevator Installation & Final Testing Successfully Completed! Ready for Handover Formalities.*'
          : nextStage
            ? `➡️ *Next Upcoming Stage:* Stage ${nextStage.slNo} — ${nextStage.stageName}\n*Scheduled Start:* ${formatDateDisplay(parseDateString(nextStage.startDate))}\n`
            : ''}
🗓️ *Target Handover Date:* ${handoverStage ? formatDateDisplay(parseDateString(handoverStage.completeDate)) : 'Scheduled'}

Regards,
Alpha Elevators Team`,
        resolvedCustomerName
      );

      let whatsappResult: any = { sent: false, imageSent: false };
      const targetGroup = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;

      if (targetGroup) {
        try {
          const activeBot = getWhatsAppBotForUser(req.user);
          const botStatus = activeBot.getStatus();
          let sentViaBot = false;
          let imageSentViaBot = false;
          let providerMsgId = `STAGE_APPR_${Date.now()}`;

          const imageUrls: string[] = Array.isArray(targetStage.images) && targetStage.images.length > 0
            ? targetStage.images
            : targetStage.imageUrl
              ? [targetStage.imageUrl]
              : [];

          const diskPaths: string[] = [];
          for (const imgUrl of imageUrls) {
            const p = resolveStageImageDiskPath(imgUrl, project.projectId || String(project._id), stageKey);
            if (p && fs.existsSync(p)) {
              diskPaths.push(p);
            }
          }

          if (config.wati.dryRun) {
            sentViaBot = true;
            imageSentViaBot = diskPaths.length > 0;
            providerMsgId = `DRY_STAGE_APPR_${Date.now()}`;
          } else if (botStatus.isConnected) {
            if (diskPaths.length > 0) {
              // Send first image WITH the full stage completion message as caption!
              for (let i = 0; i < diskPaths.length; i++) {
                const imgPath = diskPaths[i];
                const fName = path.basename(imgPath);
                const caption =
                  i === 0
                    ? whatsappMessage
                    : `📸 *${project.projectName} (${project.projectId})* — Stage ${targetStage.slNo}/11: ${targetStage.stageName} (Photo ${i + 1})`;

                const docRes = await activeBot.sendDocumentToGroup(targetGroup, imgPath, fName, caption);
                if (docRes.success) {
                  sentViaBot = true;
                  imageSentViaBot = true;
                  providerMsgId = docRes.messageId || providerMsgId;
                }
              }

              // Fallback if image dispatch failed for any reason
              if (!sentViaBot) {
                const textRes = await activeBot.sendMessageToGroup(targetGroup, whatsappMessage);
                if (textRes.success) {
                  sentViaBot = true;
                  providerMsgId = textRes.messageId || providerMsgId;
                }
              }
            } else {
              // No disk image found, send text message
              const textRes = await activeBot.sendMessageToGroup(targetGroup, whatsappMessage);
              if (textRes.success) {
                sentViaBot = true;
                providerMsgId = textRes.messageId || providerMsgId;
              }
            }
          }

          targetStage.whatsappSent = sentViaBot;
          targetStage.whatsappSentAt = new Date();

          await WhatsAppMessageLog.create({
            projectId: project._id,
            groupId: targetGroup,
            messageText: imageSentViaBot ? `[STAGE PHOTO + MESSAGE]: ${whatsappMessage}` : whatsappMessage,
            messageType: imageSentViaBot ? 'image' : 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: sentViaBot ? new Date() : undefined,
            providerMessageId: providerMsgId,
            status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
            attemptCount: 1,
            isDryRun: config.wati.dryRun,
          });

          await WhatsAppMessage.create({
            projectId: project._id,
            projectCode: project.projectId,
            customerId: customer?._id,
            customerName: resolvedCustomerName,
            groupId: targetGroup,
            templateName: 'INSTALLATION_STAGE_COMPLETED',
            messageType: 'text',
            recipientType: 'group',
            direction: 'OUTGOING',
            messageContent: imageSentViaBot ? `📸 [Stage Photo Attached]\n\n${whatsappMessage}` : whatsappMessage,
            status: sentViaBot ? 'SENT' : 'AWAITING_PROVIDER_CAPABILITY',
            sentAt: new Date(),
            isAutomated: false,
          });

          whatsappResult = {
            sent: sentViaBot,
            imageSent: imageSentViaBot,
            message: sentViaBot
              ? 'Stage approved! Completion message with photo sent to customer WhatsApp group.'
              : 'Stage approved! (WhatsApp bot disconnected — message logged for delivery).',
          };
        } catch (wErr: any) {
          console.warn('[StageApproval WhatsApp Error]:', wErr);
          whatsappResult = { sent: false, error: wErr.message };
        }
      } else {
        whatsappResult = { sent: false, message: 'Stage approved! (No WhatsApp group linked to this project)' };
      }

      project.installationStages = stages as any;
      project.markModified('installationStages');
      await project.save();

      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'WHATSAPP_SENT',
        description: `Technical Manager (${req.user?.name || 'Kishore'}) approved Stage ${targetStage.slNo}/11 "${targetStage.stageName}" and dispatched completion message with stage photo to WhatsApp group.`,
        userId: req.user?._id,
        userName: req.user?.name,
      });

      return res.json({
        success: true,
        message: whatsappResult.message || `Stage ${targetStage.slNo} approved and sent to WhatsApp group with photo!`,
        data: hydrateStagesWithInlineImages(stages, project.projectId || String(project._id)),
        whatsappResult,
      });
    } catch (err: any) {
      console.error('[Approve Installation Stage Error]:', err);
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/installation-stages/reject
 * Technical Manager (Kishore) or Admin rejects a submitted installation stage photo/completion
 */
projectRouter.post(
  '/:id/installation-stages/reject',
  authorize('TECHNICAL_MANAGER', 'ADMIN'),
  async (req: AuthRequest, res: Response) => {
    try {
      const { stageKey, reason } = req.body;
      const project = await Project.findById(req.params.id);
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      const stages: any[] = (project.installationStages || []).map((s: any) =>
        typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s }
      );

      const targetStage = stages.find((s: any) => s.stageKey === stageKey);
      if (!targetStage) {
        return res.status(404).json({ success: false, message: `Stage "${stageKey}" not found` });
      }

      targetStage.approvalStatus = 'REJECTED';
      targetStage.status = 'IN_PROGRESS';
      targetStage.rejectionReason = reason || 'Rejected by Technical Manager — please upload a clearer stage photo.';

      project.installationStages = stages as any;
      project.markModified('installationStages');
      await project.save();

      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'CUSTOMER_UPDATE',
        description: `Technical Manager (${req.user?.name || 'Kishore'}) requested photo revision for Stage ${targetStage.slNo}/11 "${targetStage.stageName}". Reason: ${targetStage.rejectionReason}`,
        userId: req.user?._id,
        userName: req.user?.name,
      });

      return res.json({
        success: true,
        message: `Stage ${targetStage.slNo} marked for revision. Team Lead can upload a new photo and resubmit.`,
        data: hydrateStagesWithInlineImages(stages, project.projectId || String(project._id)),
      });
    } catch (err: any) {
      console.error('[Reject Installation Stage Error]:', err);
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/installation-stages/initialize
 * Re-initializes all 11 stages from a specified Installation Start Date
 */
projectRouter.post(
  '/:id/installation-stages/initialize',
  authorize('ADMIN', 'CRM', 'MANAGER', 'TECHNICAL_LEAD', 'TECHNICAL_MANAGER', 'LOGISTICS_TL', 'SITE_INSPECTOR'),
  async (req: AuthRequest, res: Response) => {
    try {
      const { installationStartDate, stage1CompleteDate, customStages } = req.body;
      const project = await Project.findById(req.params.id);
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      const existingMap = new Map<string, any>();
      (project.installationStages || []).forEach((s: any) => {
        const plain = typeof s.toObject === 'function' ? s.toObject() : s._doc ? { ...s._doc } : { ...s };
        if (plain.stageKey) existingMap.set(plain.stageKey, plain);
      });

      let stages: any[] = [];
      if (Array.isArray(customStages) && customStages.length > 0) {
        stages = customStages.map((s: any, idx: number) => {
          const sKey = s.stageKey || DEFAULT_INSTALLATION_STAGES[idx]?.stageKey || `STAGE_${idx + 1}`;
          const prev = existingMap.get(sKey) || {};
          const startDateObj = toWorkingDay(parseDateString(s.startDate));
          let completeDateObj = toWorkingDay(parseDateString(s.completeDate));
          if (completeDateObj < startDateObj) {
            completeDateObj = new Date(startDateObj);
          }
          return {
            ...prev,
            slNo: s.slNo || idx + 1,
            stageKey: sKey,
            stageName: s.stageName || DEFAULT_INSTALLATION_STAGES[idx]?.stageName || `Stage ${idx + 1}`,
            startDate: formatDateISO(startDateObj),
            completeDate: formatDateISO(completeDateObj),
            durationWorkingDays: countWorkingDays(startDateObj, completeDateObj),
            status: prev.status || s.status || (idx === 0 ? 'IN_PROGRESS' : 'PENDING'),
            delayReason: s.delayReason ?? prev.delayReason ?? null,
            delayNotes: s.delayNotes ?? prev.delayNotes ?? '',
          };
        });
      } else {
        const startDate = installationStartDate || project.installationDate || new Date();
        stages = generateInitialSchedule(startDate, DEFAULT_INSTALLATION_STAGES).map((gen: any) => {
          const prev = existingMap.get(gen.stageKey) || {};
          return {
            ...prev,
            ...gen,
            status: prev.status || gen.status,
          };
        });

        if (stage1CompleteDate) {
          stages = cascadeScheduleUpdates(
            stages as any,
            'SHAFT_READINESS',
            formatDateISO(toWorkingDay(parseDateString(startDate))),
            formatDateISO(toWorkingDay(parseDateString(stage1CompleteDate)))
          ) as any;
        }
      }

      project.installationStages = stages as any;
      project.markModified('installationStages');

      // Also set project stageDates
      if (!project.stageDates) project.stageDates = new Map();
      const existingInst = project.stageDates.get('INSTALLATION') || {};
      project.stageDates.set('INSTALLATION', {
        ...existingInst,
        scheduleDate: parseDateString(stages[0].startDate),
      });

      const handover = stages[stages.length - 1];
      const existingTesting = project.stageDates.get('TESTING') || {};
      project.stageDates.set('TESTING', {
        ...existingTesting,
        scheduleDate: parseDateString(handover.completeDate),
      });

      await project.save();

      // If project/customer is assigned to Sundaram, notify him (+91 93848 20228) to update the 11-stage tracker with photos
      const custForInit: any =
        (project.customerId as any)?._id ? project.customerId : await Customer.findById(project.customerId).lean();
      const initAssignedTl = String(project.assignedTl || custForInit?.assignedTl || '').trim();
      if (/sundaram|sundar/i.test(initAssignedTl)) {
        notifySundaramOfInstallationAssignment({
          customer: custForInit,
          project,
          actorUser: req.user,
        }).catch((tlErr: any) => console.warn('[InstallInit] Sundaram alert notice:', tlErr.message));
      }

      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'CUSTOMER_UPDATE',
        description: `11-Stage Installation Programme initialized from ${formatDateDisplay(parseDateString(stages[0].startDate))} to Handover ${formatDateDisplay(parseDateString(handover.completeDate))} by ${req.user?.name || 'Technical Team Lead'}.`,
        userId: req.user?._id,
        userName: req.user?.name,
      });

      return res.json({
        success: true,
        message: 'Installation Programme initialized successfully',
        data: stages,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

/**
 * POST /api/projects/:id/remind-site-visit
 * Manually trigger the Site Visit Scheduling Reminder for CRM, Admin, and the Connected Bot Number
 */
projectRouter.post(
  '/:id/remind-site-visit',
  authorize('ADMIN', 'CRM', 'MANAGER'),
  async (req: AuthRequest, res: Response) => {
    try {
      const project = await Project.findById(req.params.id);
      if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

      await triggerAdvancePaymentReminderForCRMAndAdmin(project._id);

      return res.json({
        success: true,
        message: `Site visit scheduling reminder dispatched successfully to CRM, Admin, and Connected Bot Number for project ${project.projectName}!`,
      });
    } catch (err: any) {
      console.error('[Remind Site Visit Route Error]:', err);
      return res.status(500).json({ success: false, message: err.message });
    }
  }
);

