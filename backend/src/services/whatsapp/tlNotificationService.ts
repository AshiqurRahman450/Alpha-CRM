import { User, WhatsAppMessageLog } from '../../models';
import { logProjectActivity } from '../activity/activityService';
import { getWhatsAppBotForUser } from './whatsappWebBot';
import { normalizeWhatsAppPhone } from './WatiService';

// Default official TL WhatsApp numbers (used if User.phone is not set in MongoDB)
export const TL_DEFAULT_PHONES: Record<string, { name: string; phone: string }> = {
  srinivasan: { name: 'Srinivasan (TL)', phone: '+919384820242' },
  sundaram: { name: 'Sundaram', phone: '+919384820228' },
};

// Lightweight 60-second in-memory dedupe to prevent accidental double-sends from back-to-back updates
const recentTlAlerts = new Map<string, number>();

function shouldSkipDuplicateTlAlert(dedupeKey: string, windowMs = 60 * 1000): boolean {
  const now = Date.now();
  const prev = recentTlAlerts.get(dedupeKey);
  if (prev && now - prev < windowMs) {
    return true;
  }
  recentTlAlerts.set(dedupeKey, now);
  if (recentTlAlerts.size > 300) {
    for (const [k, ts] of recentTlAlerts.entries()) {
      if (now - ts > windowMs) recentTlAlerts.delete(k);
    }
  }
  return false;
}

export interface TlNotificationResult {
  sent: boolean;
  skipped?: boolean;
  recipientName?: string;
  recipientPhone?: string;
  botSession?: string;
  botPhoneNumber?: string | null;
  messageId?: string;
  error?: string;
}

/**
 * Resolves a TL / assignee name (e.g., "Srinivasan (TL)", "Sundaram", "Bala", "Maari")
 * to their canonical display name and WhatsApp phone number.
 */
export async function resolveTlWhatsAppContact(
  rawAssignee?: string | null
): Promise<{ key: string; name: string; phone: string | null } | null> {
  if (!rawAssignee || !String(rawAssignee).trim()) return null;
  const val = String(rawAssignee).trim();

  if (/srinivasan|srini/i.test(val)) {
    const dbUser = await User.findOne({
      $or: [{ name: /srinivasan|srini/i }, { email: /srinivasan|srini/i }],
    })
      .select('name phone')
      .lean();
    return {
      key: 'srinivasan',
      name: dbUser?.name || TL_DEFAULT_PHONES.srinivasan.name,
      phone: dbUser?.phone?.trim() || TL_DEFAULT_PHONES.srinivasan.phone,
    };
  }

  if (/sundaram|sundar/i.test(val)) {
    const dbUser = await User.findOne({
      $or: [{ name: /sundaram|sundar/i }, { email: /sundaram|sundar/i }],
    })
      .select('name phone')
      .lean();
    return {
      key: 'sundaram',
      name: dbUser?.name || TL_DEFAULT_PHONES.sundaram.name,
      phone: dbUser?.phone?.trim() || TL_DEFAULT_PHONES.sundaram.phone,
    };
  }

  const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const dbUser = await User.findOne({
    $or: [{ name: new RegExp(escaped, 'i') }, { email: new RegExp(escaped, 'i') }],
  })
    .select('name phone')
    .lean();

  if (dbUser) {
    return {
      key: val.toLowerCase(),
      name: dbUser.name || val,
      phone: dbUser.phone?.trim() || null,
    };
  }

  return { key: val.toLowerCase(), name: val, phone: null };
}

function formatSiteVisitSchedule(
  project?: any,
  overrideDate?: string | Date | null,
  overrideTime?: string | null
): { dateText: string; timeText: string } {
  const stageDatesAny = project?.stageDates as any;
  const svStage = stageDatesAny?.get
    ? stageDatesAny.get('SITE_MEASUREMENT')
    : stageDatesAny?.['SITE_MEASUREMENT'];

  const rawDate = overrideDate || svStage?.scheduleDate || null;
  const rawTime = overrideTime || svStage?.scheduleTime || null;

  let dateText = 'Not yet scheduled (Please coordinate with customer)';
  if (rawDate) {
    const d = new Date(rawDate);
    if (!isNaN(d.getTime())) {
      dateText = d.toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    } else {
      dateText = String(rawDate);
    }
  }

  let timeText = rawTime && String(rawTime).trim() ? String(rawTime).trim() : '';
  if (!timeText && rawDate) {
    if (typeof rawDate === 'string' && rawDate.includes('T')) {
      const timePart = rawDate.split('T')[1];
      if (timePart && !timePart.startsWith('00:00')) {
        const [hh, mm] = timePart.split(':');
        const hourNum = parseInt(hh, 10);
        if (!isNaN(hourNum)) {
          const ampm = hourNum >= 12 ? 'PM' : 'AM';
          const hour12 = hourNum % 12 || 12;
          timeText = `${String(hour12).padStart(2, '0')}:${(mm || '00').slice(0, 2)} ${ampm}`;
        }
      }
    }
    if (!timeText) {
      timeText = '11:00 AM';
    }
  }
  if (!timeText) {
    timeText = 'To be confirmed';
  }

  return { dateText, timeText };
}

async function dispatchDirectTlMessage(params: {
  phone: string;
  recipientName: string;
  messageText: string;
  project?: any;
  actorUser?: any;
  activityDescription: string;
  logPrefix: string;
}): Promise<TlNotificationResult> {
  const bot = getWhatsAppBotForUser(params.actorUser);
  const botStatus = bot.getStatus();
  const normalizedPhone = normalizeWhatsAppPhone(params.phone);

  if (!botStatus.isConnected) {
    const errMsg = `${bot.getLabel()} is not connected — WhatsApp alert to ${params.recipientName} (${params.phone}) was skipped.`;
    console.warn(`[TLNotify] ${errMsg}`);
    return {
      sent: false,
      recipientName: params.recipientName,
      recipientPhone: params.phone,
      botSession: bot.getSessionKey(),
      botPhoneNumber: botStatus.botPhoneNumber,
      error: errMsg,
    };
  }

  try {
    const sendRes = await bot.sendDirectMessage(params.phone, params.messageText);
    const now = new Date();

    await WhatsAppMessageLog.create({
      projectId: params.project?._id || undefined,
      groupId: 'DIRECT_1TO1',
      recipientPhone: normalizedPhone,
      recipientName: params.recipientName,
      messageText: `[${params.logPrefix}]:\n${params.messageText}`,
      messageType: 'text',
      scheduledAt: now,
      attemptedAt: now,
      sentAt: sendRes.success ? now : undefined,
      providerMessageId: sendRes.messageId,
      status: sendRes.success ? 'SENT' : 'FAILED',
      lastError: sendRes.success ? undefined : sendRes.error,
      attemptCount: 1,
      isDryRun: false,
    }).catch((e: any) => console.warn('[TLNotify] Log save notice:', e.message));

    if (sendRes.success && params.project?._id) {
      await logProjectActivity({
        projectId: params.project._id,
        projectCode: params.project.projectId,
        type: 'WHATSAPP_SENT',
        description: `${params.activityDescription} via ${bot.getLabel()} (+${botStatus.botPhoneNumber || 'Bot'})`,
        userId: params.actorUser?._id,
        userName: params.actorUser?.name,
      }).catch(() => {});
    }

    return {
      sent: Boolean(sendRes.success),
      recipientName: params.recipientName,
      recipientPhone: params.phone,
      botSession: bot.getSessionKey(),
      botPhoneNumber: botStatus.botPhoneNumber,
      messageId: sendRes.messageId,
      error: sendRes.success ? undefined : sendRes.error,
    };
  } catch (err: any) {
    console.error(`[TLNotify] Error sending WhatsApp to ${params.recipientName} (${params.phone}):`, err.message);
    return {
      sent: false,
      recipientName: params.recipientName,
      recipientPhone: params.phone,
      botSession: bot.getSessionKey(),
      botPhoneNumber: botStatus.botPhoneNumber,
      error: err.message,
    };
  }
}

/**
 * 1. Sends a 1-to-1 WhatsApp alert to the assigned TL (Srinivasan / Sundaram / etc.)
 * whenever CRM / Admin / Kishore assigns a Customer Callback / Lift Problem or Site Inspection issue.
 */
export async function notifyTlOfProblemAssignment(
  problem: any,
  actorUser?: any
): Promise<TlNotificationResult> {
  const contact = await resolveTlWhatsAppContact(problem?.assignedTo);
  if (!contact || !contact.phone) {
    return {
      sent: false,
      skipped: true,
      recipientName: contact?.name || problem?.assignedTo,
      error: `No WhatsApp phone number configured for ${problem?.assignedTo || 'TL'}`,
    };
  }

  const dedupeKey = `problem:${problem._id || problem.problemId}:${contact.phone}`;
  if (shouldSkipDuplicateTlAlert(dedupeKey, 30 * 1000)) {
    return { sent: true, skipped: true, recipientName: contact.name, recipientPhone: contact.phone };
  }

  const issueTypeLabel =
    problem.problemType === 'SITE_INSPECTION' ? 'Site Inspection Issue' : 'Customer Callback / Lift Problem';
  const assignedBy = actorUser?.name || problem.reportedByName || 'CRM Team';

  const messageText =
    `🚨 *Alpha CRM — Lift Problem / Issue Assigned* 🚨\n\n` +
    `Dear *${contact.name}*,\n` +
    `A ${issueTypeLabel} has been assigned to you by *${assignedBy}*.\n\n` +
    `• *Issue ID:* ${problem.problemId || 'N/A'}\n` +
    `• *Customer:* ${problem.customerName || 'Customer'}\n` +
    (problem.customerPhone ? `• *Customer Phone:* ${problem.customerPhone}\n` : '') +
    (problem.projectName || problem.projectCode
      ? `• *Project:* ${problem.projectName || ''}${problem.projectCode ? ` (${problem.projectCode})` : ''}\n`
      : '') +
    (problem.siteAddress ? `• *Site Location:* ${problem.siteAddress}\n` : '') +
    `• *Problem Details:* ${problem.problemDescription || 'Please check Alpha CRM'}\n\n` +
    `👉 Please review, resolve the issue, and mark it *Finished* in Alpha CRM.\n\n` +
    `Regards,\nAlpha Elevators CRM`;

  return dispatchDirectTlMessage({
    phone: contact.phone,
    recipientName: contact.name,
    messageText,
    project: problem.projectId ? { _id: problem.projectId, projectId: problem.projectCode } : undefined,
    actorUser,
    activityDescription: `WhatsApp problem alert (${problem.problemId}) sent to ${contact.name} (${contact.phone})`,
    logPrefix: `TL PROBLEM ALERT (${problem.problemId || 'ISSUE'})`,
  });
}

/**
 * 2. Sends a 1-to-1 WhatsApp alert to Srinivasan (TL) (+91 93848 20242) — or the assigned TL —
 * with customer details and Site Visit Schedule Date & Time.
 */
export async function notifyTlOfSiteVisitAssignment(params: {
  tlName?: string | null;
  customer?: any;
  project?: any;
  scheduleDate?: string | Date | null;
  scheduleTime?: string | null;
  actorUser?: any;
}): Promise<TlNotificationResult> {
  const targetTl = params.tlName || params.project?.assignedTl || params.customer?.assignedTl;
  const contact = await resolveTlWhatsAppContact(targetTl);
  if (!contact || !contact.phone) {
    return {
      sent: false,
      skipped: true,
      recipientName: contact?.name || targetTl || undefined,
      error: `No WhatsApp phone number configured for TL (${targetTl || 'Unassigned'})`,
    };
  }

  const { dateText, timeText } = formatSiteVisitSchedule(
    params.project,
    params.scheduleDate,
    params.scheduleTime
  );

  const entityId = String(params.project?._id || params.customer?._id || 'unknown');
  const dedupeKey = `sitevisit:${entityId}:${contact.phone}:${dateText}:${timeText}`;
  if (shouldSkipDuplicateTlAlert(dedupeKey, 60 * 1000)) {
    return { sent: true, skipped: true, recipientName: contact.name, recipientPhone: contact.phone };
  }

  const customerName = params.customer?.fullName || params.project?.projectName || 'Customer';
  const customerPhone = params.customer?.phoneNumber || params.customer?.whatsappNumber || 'N/A';
  const siteAddress =
    params.project?.siteAddress || params.customer?.address || params.customer?.city || 'Site Address';
  const mapsLink = params.project?.googleMapsLink || params.customer?.googleMapsLink || '';
  const assignedBy = params.actorUser?.name || 'CRM Team';

  const messageText =
    `📍 *Alpha CRM — Site Visit Schedule Alert* 📍\n\n` +
    `Dear *${contact.name}*,\n` +
    `A customer Site Visit has been assigned / scheduled by *${assignedBy}*.\n\n` +
    `*Customer & Site Details:*\n` +
    `• *Customer Name:* ${customerName}\n` +
    `• *Customer Phone:* ${customerPhone}\n` +
    (params.project?.projectName || params.project?.projectId
      ? `• *Project:* ${params.project?.projectName || ''}${params.project?.projectId ? ` (${params.project.projectId})` : ''}\n`
      : '') +
    (params.project?.liftModel ? `• *Lift Model:* ${params.project.liftModel}\n` : '') +
    `• *Site Location:* ${siteAddress}\n` +
    (mapsLink ? `• *Google Maps:* ${mapsLink}\n` : '') +
    `\n🗓️ *Site Visit Schedule:*\n` +
    `• *Schedule Date:* ${dateText}\n` +
    `• *Schedule Time:* ${timeText}\n\n` +
    `👉 Please visit the site as scheduled, complete measurements, and update the Site Visit report in Alpha CRM.\n\n` +
    `Regards,\nAlpha Elevators CRM`;

  return dispatchDirectTlMessage({
    phone: contact.phone,
    recipientName: contact.name,
    messageText,
    project: params.project,
    actorUser: params.actorUser,
    activityDescription: `Site Visit schedule (${dateText} ${timeText}) sent to ${contact.name} (${contact.phone})`,
    logPrefix: 'TL SITE VISIT ALERT',
  });
}

/**
 * 3. Sends a 1-to-1 WhatsApp alert to Sundaram (+91 93848 20228) for Installation in Progress,
 * instructing him to update the stage on the 11-Stage Installation Tracker and upload photos.
 */
export async function notifySundaramOfInstallationAssignment(params: {
  customer?: any;
  project?: any;
  actorUser?: any;
}): Promise<TlNotificationResult> {
  const contact = await resolveTlWhatsAppContact('Sundaram');
  if (!contact || !contact.phone) {
    return { sent: false, skipped: true, error: 'Sundaram WhatsApp number not configured' };
  }

  const entityId = String(params.project?._id || params.customer?._id || 'unknown');
  const dedupeKey = `sundaram_install:${entityId}:${contact.phone}`;
  if (shouldSkipDuplicateTlAlert(dedupeKey, 60 * 1000)) {
    return { sent: true, skipped: true, recipientName: contact.name, recipientPhone: contact.phone };
  }

  const customerName = params.customer?.fullName || params.project?.projectName || 'Customer';
  const customerPhone = params.customer?.phoneNumber || params.customer?.whatsappNumber || 'N/A';
  const siteAddress =
    params.project?.siteAddress || params.customer?.address || params.customer?.city || 'Site Address';
  const mapsLink = params.project?.googleMapsLink || params.customer?.googleMapsLink || '';
  const assignedBy = params.actorUser?.name || 'CRM Team';

  const messageText =
    `🛠️ *Alpha CRM — Installation in Progress (11-Stage Update)* 🛠️\n\n` +
    `Dear *${contact.name}*,\n` +
    `A project has been assigned to you by *${assignedBy}* for *Installation in Progress*.\n\n` +
    `*Customer & Project Details:*\n` +
    `• *Customer Name:* ${customerName}\n` +
    `• *Customer Phone:* ${customerPhone}\n` +
    (params.project?.projectName || params.project?.projectId
      ? `• *Project:* ${params.project?.projectName || ''}${params.project?.projectId ? ` (${params.project.projectId})` : ''}\n`
      : '') +
    (params.project?.liftModel ? `• *Lift Model:* ${params.project.liftModel}\n` : '') +
    `• *Site Location:* ${siteAddress}\n` +
    (mapsLink ? `• *Google Maps:* ${mapsLink}\n` : '') +
    `• *Stage:* Installation in Progress\n\n` +
    `👉 *Action Required:*\n` +
    `Installation is in progress — please update the stage on the *11-Stage Installation Tracker* and *upload photos* in Alpha CRM.\n\n` +
    `Regards,\nAlpha Elevators CRM`;

  return dispatchDirectTlMessage({
    phone: contact.phone,
    recipientName: contact.name,
    messageText,
    project: params.project,
    actorUser: params.actorUser,
    activityDescription: `Installation in Progress (11-stage photo update) alert sent to ${contact.name} (${contact.phone})`,
    logPrefix: 'TL INSTALLATION ALERT (SUNDARAM)',
  });
}

/**
 * Unified helper called when CRM / Admin / Kishore assigns a Customer or Project to a TL.
 * - Srinivasan (TL) (+91 93848 20242): sends customer details + Site Visit schedule date & time.
 * - Sundaram (+91 93848 20228): sends Installation in Progress message to update the 11-stage tracker with photos.
 * - Any other TL with a configured phone: sends Site Visit / Assignment details.
 */
export async function notifyAssignedTlForCustomerOrProject(params: {
  tlName?: string | null;
  customer?: any;
  project?: any;
  actorUser?: any;
}): Promise<TlNotificationResult> {
  const targetTl = params.tlName || params.project?.assignedTl || params.customer?.assignedTl;
  if (!targetTl || ['UNASSIGNED', 'NONE', 'NULL'].includes(String(targetTl).trim().toUpperCase())) {
    return { sent: false, skipped: true };
  }

  if (/sundaram|sundar/i.test(String(targetTl))) {
    return notifySundaramOfInstallationAssignment({
      customer: params.customer,
      project: params.project,
      actorUser: params.actorUser,
    });
  }

  return notifyTlOfSiteVisitAssignment({
    tlName: targetTl,
    customer: params.customer,
    project: params.project,
    actorUser: params.actorUser,
  });
}
