import { Router, Response } from 'express';
import { Customer, Project, WhatsAppMessage, WhatsAppChannel, SystemSettings } from '../models';
import { authenticate, AuthRequest } from '../middleware/auth';
import { getTlRegexForUser, getCustomerTlFilter, isTlUser } from '../utils/tlAuth';
import { getOrSetApiCache } from '../utils/apiCache';
import { POST_PRODUCTION_PAYMENT_STAGES, collectScheduledWhatsAppActions } from '../services/scheduler/schedulerService';

export const dashboardRouter = Router();

dashboardRouter.use(authenticate);

function getISTTodayRange(now: Date = new Date()): {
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
 * Projection fields needed by collectScheduledWhatsAppActions() to compute ALL 6 automated WhatsApp reminders.
 */
const SCHEDULED_REMINDER_PROJECT_SELECT =
  'projectId projectName projectStatus paymentStatus orderValue liftBaseAmount liftDiscountAmount shaftBaseAmount shaftDiscountAmount gstRate advanceAmount totalPaid balanceAmount liftModel siteAddress googleMapsLink customerId whatsappGroupId whatsappGroupName whatsapp.groupId whatsapp.groupName whatsapp.inviteLink whatsapp.updatesEnabled whatsapp.paused whatsapp.nextUpdateAt automationEnabled isPaused pauseReason nextUpdateAt postponedUntil advancePercentage productionStage stageDates drawingApprovalReminderNextDueAt drawingApprovalReminderStopped productionPaymentReminderNextDueAt productionPaymentReminderScheduledAt productionPaymentReminderStopped readinessPaymentReminderNextDueAt readinessPaymentReminderStopped escalationMatrixScheduledAt escalationMatrixSent createdAt';

function formatDeliveredMessageRecord(m: any) {
  const proj = m.projectId && typeof m.projectId === 'object' ? m.projectId : null;
  return {
    _id: m._id,
    projectId: proj?._id || m.projectId,
    projectCode: m.projectCode,
    projectName: proj?.projectName || '',
    projectStatus: proj?.projectStatus || '',
    customerId: m.customerId,
    customerName: m.customerName || 'Customer',
    groupId: m.groupId,
    groupName: proj?.whatsappGroupName || '',
    templateName: m.templateName || '',
    messageType: m.messageType || 'template',
    recipientType: m.recipientType || 'group',
    direction: m.direction || 'OUTGOING',
    senderName: m.senderName || '',
    messageContent: m.messageContent,
    status: m.status,
    isAutomated: m.isAutomated !== false,
    sentAt: m.deliveredAt || m.sentAt || m.createdAt,
    createdAt: m.createdAt,
  };
}

/**
 * GET /api/dashboard
 */
dashboardRouter.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const cacheKey = `dashboard:main:${req.user?._id || 'anon'}:${req.user?.role || ''}`;
    const payload = await getOrSetApiCache(cacheKey, 20 * 1000, async () => {
    const now = new Date();
    const {
      startOfTodayIST,
      endOfTodayIST,
      startOfTomorrowIST,
      endOfTomorrowIST,
      in7DaysIST,
    } = getISTTodayRange(now);
    const startOfToday = startOfTodayIST;
    const endOfToday = endOfTodayIST;
    const startOfTomorrow = startOfTomorrowIST;
    const endOfTomorrow = endOfTomorrowIST;
    const in7Days = in7DaysIST;

    const isBDM = req.user?.role === 'BDM';
    const isLogisticsTL = isTlUser(req.user);

    let bdmFilter: any = {};
    let customerFilter: any = {};

    if (isBDM) {
      bdmFilter = { bdmId: req.user?._id };
      customerFilter = { bdmId: req.user?._id };
    } else if (isLogisticsTL) {
      const tlRegex = getTlRegexForUser(req.user);
      if (tlRegex) {
        const assignedCusts = await Customer.find({
          $or: [
            { assignedTl: tlRegex },
            { assignedTlId: req.user?._id },
            { assignedEmployee: tlRegex },
          ],
        }).select('_id').lean();
        const custIds = assignedCusts.map((c) => c._id);
        bdmFilter = {
          $or: [
            { assignedTl: tlRegex },
            { assignedEmployee: tlRegex },
            { customerId: { $in: custIds } },
          ],
        };
        customerFilter = {
          $or: [
            { assignedTl: tlRegex },
            { assignedTlId: req.user?._id },
            { assignedEmployee: tlRegex },
          ],
        };
      }
    }

    // 1. Execute all dashboard queries in a single parallel batch with lightweight projections (.lean())
    const ALL_STAGES = [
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
    ];

    const [
      totalCustomers,
      allMatchingProjects,
      messageStatusAgg,
      settings,
      pendingPaymentProjects,
      crmPaymentRequests,
      upcomingAutomationProjects,
      recentMessages,
      todayDeliveredMessagesRaw,
      pilotProjects,
    ] = await Promise.all([
      Customer.countDocuments({ ...customerFilter }),
      Project.find({ ...bdmFilter })
        .select('projectStatus paymentStatus balanceAmount paymentRequest.status')
        .lean(),
      WhatsAppMessage.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      SystemSettings.findOne({ key: 'GLOBAL_CONFIG' }).lean(),
      Project.find({
        ...bdmFilter,
        paymentStatus: { $in: ['PENDING', 'PARTIAL_PAID'] },
      })
        .select('projectId projectName customerId orderValue liftBaseAmount liftDiscountAmount shaftBaseAmount shaftDiscountAmount gstRate advanceAmount totalPaid balanceAmount paymentStatus paymentRequest createdAt')
        .populate('customerId', 'fullName phoneNumber email')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
      Project.find({
        ...bdmFilter,
        'paymentRequest.status': 'REQUESTED',
      })
        .select('projectId projectName customerId orderValue liftBaseAmount liftDiscountAmount shaftBaseAmount shaftDiscountAmount gstRate advanceAmount totalPaid balanceAmount paymentStatus paymentRequest')
        .populate('customerId', 'fullName phoneNumber email')
        .sort({ 'paymentRequest.requestedAt': -1 })
        .limit(25)
        .lean(),
      Project.find({
        projectStatus: { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] },
      })
        .select(SCHEDULED_REMINDER_PROJECT_SELECT)
        .populate('customerId', 'fullName phoneNumber whatsappOptIn')
        .lean(),
      WhatsAppMessage.find()
        .select('projectId projectCode customerId customerName groupId templateName messageType recipientType direction senderName messageContent status sentAt createdAt')
        .sort({ createdAt: -1 })
        .limit(8)
        .lean(),
      WhatsAppMessage.find({
        direction: { $ne: 'INCOMING' },
        status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        $or: [
          { deliveredAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
          { sentAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
          { createdAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
        ],
      })
        .select('projectId projectCode customerId customerName groupId templateName messageType recipientType direction senderName messageContent status isAutomated sentAt deliveredAt createdAt')
        .populate('projectId', 'projectName projectStatus whatsappGroupName')
        .sort({ sentAt: -1, createdAt: -1 })
        .lean(),
      Project.find()
        .select('projectId projectName customerId projectStatus whatsappGroupId nextUpdateAt')
        .populate('customerId', 'fullName whatsappOptIn')
        .limit(10)
        .lean(),
    ]);

    // Compute all project counts & stage distribution in-memory in O(N) from the single lightweight projection
    const statusDistribution: Record<string, number> = {};
    for (const st of ALL_STAGES) {
      statusDistribution[st] = 0;
    }

    let totalProjects = 0;
    let activeProjectsCount = 0;
    let awaitingPaymentCount = 0;
    let manufacturingCount = 0;
    let readyForDeliveryCount = 0;
    let installationOngoingCount = 0;
    let handoverCount = 0;
    let pendingApprovalCount = 0;
    let crmPaymentRequestsCount = 0;
    let totalPendingBalance = 0;

    const READY_FOR_DELIVERY_SET = new Set([
      'QUALITY_CHECK',
      'DISPATCH',
      'MATERIAL_DISPATCHED',
      'MATERIAL_IN_TRANSIT',
      'DELIVERY',
      'MATERIAL_DELIVERY',
    ]);

    for (const p of allMatchingProjects) {
      totalProjects++;
      const st = p.projectStatus;
      if (st) {
        statusDistribution[st] = (statusDistribution[st] || 0) + 1;
      }
      if (st !== 'COMPLETED' && st !== 'CANCELLED') {
        activeProjectsCount++;
      }
      if (p.paymentStatus === 'PENDING' || p.paymentStatus === 'PARTIAL_PAID') {
        awaitingPaymentCount++;
        totalPendingBalance += Number(p.balanceAmount || 0);
      }
      if (st === 'MANUFACTURING' || st === 'PRODUCTION_IN_PROGRESS') {
        manufacturingCount++;
      }
      if (st && READY_FOR_DELIVERY_SET.has(st)) {
        readyForDeliveryCount++;
      }
      if (st === 'INSTALLATION') {
        installationOngoingCount++;
      }
      if (st === 'TESTING') {
        handoverCount++;
      }
      if (st === 'DESIGN' || st === 'CUSTOMER_APPROVAL') {
        pendingApprovalCount++;
      }
      if (p.paymentRequest?.status === 'REQUESTED') {
        crmPaymentRequestsCount++;
      }
    }

    // Merge legacy aliases so counts are unified across views
    const mfgCount = (statusDistribution['MANUFACTURING'] || 0) + (statusDistribution['PRODUCTION_IN_PROGRESS'] || 0);
    statusDistribution['MANUFACTURING'] = mfgCount;
    statusDistribution['PRODUCTION_IN_PROGRESS'] = mfgCount;

    const dispatchCount = (statusDistribution['DISPATCH'] || 0) + (statusDistribution['MATERIAL_DISPATCHED'] || 0);
    statusDistribution['DISPATCH'] = dispatchCount;
    statusDistribution['MATERIAL_DISPATCHED'] = dispatchCount;

    let messagesSentCount = 0;
    let messagesFailedCount = 0;
    for (const m of messageStatusAgg) {
      if (m._id === 'SENT' || m._id === 'DELIVERED' || m._id === 'READ') {
        messagesSentCount += m.count;
      } else if (m._id === 'FAILED') {
        messagesFailedCount += m.count;
      }
    }

    const scheduledReminders = collectScheduledWhatsAppActions(upcomingAutomationProjects, {
      startOfTodayIST,
      endOfTodayIST,
      startOfTomorrowIST,
      endOfTomorrowIST,
      in7DaysIST,
    });
    const updatesDueTodayItems = scheduledReminders.today;
    const updatesTomorrowItems = scheduledReminders.tomorrow;
    const updatesNext7DaysItems = scheduledReminders.next7Days;

    const todayDeliveredMessages = todayDeliveredMessagesRaw.map(formatDeliveredMessageRecord);

    return {
        cards: {
          totalCustomers,
          totalProjects,
          activeProjects: activeProjectsCount,
          projectsAwaitingPayment: awaitingPaymentCount,
          pendingRecordAmountCount: awaitingPaymentCount,
          crmPaymentRequestsCount,
          totalPendingBalance,
          projectsInManufacturing: manufacturingCount,
          projectsReadyForDelivery: readyForDeliveryCount,
          installationOngoing: installationOngoingCount,
          handoverCount,
          whatsappUpdatesDueToday: updatesDueTodayItems.length,
          whatsappMessagesDeliveredToday: todayDeliveredMessages.length,
          whatsappMessagesSent: messagesSentCount,
          whatsappMessagesFailed: messagesFailedCount,
          pendingApprovalCount,
        },
        crmPaymentRequests: crmPaymentRequests.map((p) => ({
          _id: p._id,
          projectId: p.projectId,
          projectName: p.projectName,
          customerName: (p.customerId as any)?.fullName || 'Customer',
          customerPhone: (p.customerId as any)?.phoneNumber,
          customerEmail: (p.customerId as any)?.email,
          orderValue: p.orderValue,
          liftBaseAmount: p.liftBaseAmount,
          liftDiscountAmount: p.liftDiscountAmount,
          shaftBaseAmount: p.shaftBaseAmount,
          shaftDiscountAmount: p.shaftDiscountAmount,
          gstRate: p.gstRate,
          advanceAmount: p.advanceAmount,
          totalPaid: p.totalPaid || 0,
          balanceAmount: p.balanceAmount,
          paymentStatus: p.paymentStatus,
          paymentRequest: p.paymentRequest,
        })),
        pendingPaymentProjects: pendingPaymentProjects.map((p) => ({
          _id: p._id,
          projectId: p.projectId,
          projectName: p.projectName,
          customerName: (p.customerId as any)?.fullName || 'Customer',
          customerPhone: (p.customerId as any)?.phoneNumber,
          orderValue: p.orderValue,
          liftBaseAmount: p.liftBaseAmount,
          liftDiscountAmount: p.liftDiscountAmount,
          shaftBaseAmount: p.shaftBaseAmount,
          shaftDiscountAmount: p.shaftDiscountAmount,
          gstRate: p.gstRate,
          advanceAmount: p.advanceAmount,
          totalPaid: p.totalPaid || 0,
          balanceAmount: p.balanceAmount,
          paymentStatus: p.paymentStatus,
          paymentRequest: p.paymentRequest,
        })),
        todayActions: updatesDueTodayItems.map((item) => {
          const p = item.project;
          return {
            _id: p._id,
            projectId: p.projectId,
            projectName: p.projectName,
            projectStatus: p.projectStatus,
            customerName: (p.customerId as any)?.fullName || 'Customer',
            customerPhone: (p.customerId as any)?.phoneNumber,
            whatsappGroupId: p.whatsapp?.groupName || p.whatsappGroupName || p.whatsapp?.inviteLink || p.whatsappGroupId,
            whatsappOptIn: (p.customerId as any)?.whatsappOptIn,
            nextUpdateAt: item.scheduledAt,
            advancePercentage: p.advancePercentage,
            reminderType: item.reminderType,
            reminderLabel: item.reminderLabel,
            templateName: item.templateName,
            recipientLabel: item.recipientLabel,
            autoSend: true,
          };
        }),
        upcomingSummary: {
          todayCount: updatesDueTodayItems.length,
          tomorrowCount: updatesTomorrowItems.length,
          next7DaysCount: updatesNext7DaysItems.length,
          tomorrowList: updatesTomorrowItems.map((item) => ({
            id: item.project._id,
            projectId: item.project.projectId,
            projectName: item.project.projectName,
            stage: item.project.projectStatus,
            reminderLabel: item.reminderLabel,
            date: item.scheduledAt,
          })),
          next7DaysList: updatesNext7DaysItems.map((item) => ({
            id: item.project._id,
            projectId: item.project.projectId,
            projectName: item.project.projectName,
            stage: item.project.projectStatus,
            reminderLabel: item.reminderLabel,
            date: item.scheduledAt,
          })),
        },
        statusDistribution,
        recentMessages,
        todayDeliveredMessages,
        pilotMode: {
          enabled: settings?.pilotModeEnabled ?? true,
          limit: settings?.pilotCustomerLimit ?? 10,
          currentPilotCount: pilotProjects.length,
          pilotProjects: pilotProjects.map((p, idx) => ({
            index: idx + 1,
            id: p._id,
            projectId: p.projectId,
            projectName: p.projectName,
            customerName: (p.customerId as any)?.fullName,
            stage: p.projectStatus,
            groupLinked: !!p.whatsappGroupId,
            optIn: !!(p.customerId as any)?.whatsappOptIn,
            nextUpdateAt: p.nextUpdateAt,
          })),
        },
        testModeActive: settings?.whatsappTestMode ?? true,
      };
    });

    return res.json({
      success: true,
      data: payload,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/dashboard/card-items
 * Returns the exact list of records corresponding to any dashboard card clicked
 */
dashboardRouter.get('/card-items', async (req: AuthRequest, res: Response) => {
  try {
    const { type, stage } = req.query;
    const now = new Date();
    const {
      startOfTodayIST,
      endOfTodayIST,
      startOfTomorrowIST,
      endOfTomorrowIST,
      in7DaysIST,
    } = getISTTodayRange(now);
    const startOfToday = startOfTodayIST;
    const endOfToday = endOfTodayIST;
    const startOfTomorrow = startOfTomorrowIST;
    const endOfTomorrow = endOfTomorrowIST;
    const in7Days = in7DaysIST;

    const isBDM = req.user?.role === 'BDM';
    const isLogisticsTL = isTlUser(req.user);

    let bdmFilter: any = {};
    let customerFilter: any = {};

    if (isBDM) {
      bdmFilter = { bdmId: req.user?._id };
      customerFilter = { bdmId: req.user?._id };
    } else if (isLogisticsTL) {
      const tlRegex = getTlRegexForUser(req.user);
      if (tlRegex) {
        const assignedCusts = await Customer.find({
          $or: [
            { assignedTl: tlRegex },
            { assignedTlId: req.user?._id },
            { assignedEmployee: tlRegex },
          ],
        }).select('_id').lean();
        const custIds = assignedCusts.map((c) => c._id);
        bdmFilter = {
          $or: [
            { assignedTl: tlRegex },
            { assignedEmployee: tlRegex },
            { customerId: { $in: custIds } },
          ],
        };
        customerFilter = {
          $or: [
            { assignedTl: tlRegex },
            { assignedTlId: req.user?._id },
            { assignedEmployee: tlRegex },
          ],
        };
      }
    }

    let title = 'Dashboard Count List';
    let subtitle = 'Records overview';
    let itemType: 'project' | 'customer' | 'message' = 'project';
    let items: any[] = [];

    const formatProject = (p: any) => ({
      _id: p._id,
      projectId: p.projectId,
      projectName: p.projectName,
      projectStatus: p.projectStatus,
      paymentStatus: p.paymentStatus,
      orderValue: p.orderValue || 0,
      advanceAmount: p.advanceAmount || 0,
      totalPaid: p.totalPaid || 0,
      balanceAmount: p.balanceAmount || 0,
      liftBaseAmount: p.liftBaseAmount,
      liftDiscountAmount: p.liftDiscountAmount,
      shaftBaseAmount: p.shaftBaseAmount,
      shaftDiscountAmount: p.shaftDiscountAmount,
      gstRate: p.gstRate,
      liftModel: p.liftModel,
      siteAddress: p.siteAddress,
      googleMapsLink: p.googleMapsLink || (p.customerId as any)?.googleMapsLink,
      customerName: (p.customerId as any)?.fullName || 'Customer',
      customerPhone: (p.customerId as any)?.phoneNumber,
      customerWhatsapp: (p.customerId as any)?.whatsappNumber,
      customerEmail: (p.customerId as any)?.email,
      whatsappGroupId: p.whatsappGroupId,
      whatsappOptIn: (p.customerId as any)?.whatsappOptIn,
      nextUpdateAt: p.nextUpdateAt,
      postponedUntil: p.postponedUntil,
      paymentRequest: p.paymentRequest,
      advancePercentage: p.advancePercentage,
      createdAt: p.createdAt,
    });

    const findCardProjects = (filter: any, sort: any = { createdAt: -1 }) =>
      Project.find(filter)
        .select(
          'projectId projectName projectStatus paymentStatus orderValue liftBaseAmount liftDiscountAmount shaftBaseAmount shaftDiscountAmount gstRate advanceAmount totalPaid balanceAmount liftModel siteAddress googleMapsLink customerId whatsappGroupId nextUpdateAt postponedUntil paymentRequest advancePercentage createdAt'
        )
        .populate('customerId', 'fullName phoneNumber whatsappNumber email googleMapsLink whatsappOptIn')
        .sort(sort)
        .lean();

    switch (type) {
      case 'totalCustomers': {
        title = 'Total Customers';
        subtitle = 'All registered and verified elevator customers';
        itemType = 'customer';
        const [customers, projectCounts] = await Promise.all([
          Customer.find({ ...customerFilter })
            .select('fullName phoneNumber whatsappNumber email city state address googleMapsLink customerType whatsappOptIn leadSource bdmPhone createdAt')
            .sort({ createdAt: -1 })
            .lean(),
          Project.aggregate([
            { $match: { ...bdmFilter } },
            { $group: { _id: '$customerId', count: { $sum: 1 } } },
          ]),
        ]);
        const countMap: Record<string, number> = {};
        for (const pc of projectCounts) {
          if (pc._id) countMap[pc._id.toString()] = pc.count;
        }
        items = customers.map((c) => ({
          _id: c._id,
          fullName: c.fullName,
          phoneNumber: c.phoneNumber,
          whatsappNumber: c.whatsappNumber,
          email: c.email,
          city: c.city,
          state: c.state,
          address: c.address,
          googleMapsLink: c.googleMapsLink,
          customerType: c.customerType,
          whatsappOptIn: c.whatsappOptIn,
          leadSource: c.leadSource,
          bdmPhone: c.bdmPhone,
          projectCount: countMap[c._id.toString()] || 0,
          createdAt: c.createdAt,
        }));
        break;
      }

      case 'totalProjects': {
        title = 'Total Projects';
        subtitle = 'All elevator installation projects';
        itemType = 'project';
        const projects = await findCardProjects({ ...bdmFilter });
        items = projects.map(formatProject);
        break;
      }

      case 'activeProjects': {
        title = 'Active Projects';
        subtitle = 'Orders confirmed & active in the 4-month elevator manufacturing and installation cycle';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
        });
        items = projects.map(formatProject);
        break;
      }

      case 'projectsAwaitingPayment':
      case 'awaitingPayment': {
        title = 'Projects Awaiting Payment';
        subtitle = 'Projects with outstanding customer balance or pending milestone payment';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          paymentStatus: { $in: ['PENDING', 'PARTIAL_PAID'] },
        });
        items = projects.map(formatProject);
        break;
      }

      case 'projectsInManufacturing':
      case 'manufacturing': {
        title = 'Projects in Manufacturing';
        subtitle = 'Factory fabrication stage: shaft fabrication, motor assembly & panel wiring';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: { $in: ['MANUFACTURING', 'PRODUCTION_IN_PROGRESS'] },
        });
        items = projects.map(formatProject);
        break;
      }

      case 'projectsReadyForDelivery':
      case 'readyForDelivery': {
        title = 'Projects Ready for Delivery';
        subtitle = 'QC passed, dispatched, or in transit to customer site';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: { $in: ['QUALITY_CHECK', 'DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'] },
        });
        items = projects.map(formatProject);
        break;
      }

      case 'installationOngoing':
      case 'installation': {
        title = 'Installation Ongoing Projects';
        subtitle = 'On-site shaft rigging, guide rail alignment, cabin erection & electrical wiring';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: 'INSTALLATION',
        });
        items = projects.map(formatProject);
        break;
      }

      case 'handoverCount':
      case 'handover': {
        title = 'Handover & Testing Projects';
        subtitle = 'Safety inspection, load testing, commissioning & final handover to client';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: 'TESTING',
        });
        items = projects.map(formatProject);
        break;
      }

      case 'whatsappUpdatesDueToday':
      case 'updatesDueToday':
      case 'upcoming_today': {
        title = "WhatsApp Updates Due Today";
        subtitle = "All automated WhatsApp updates & reminders scheduled to send automatically today";
        itemType = 'project';
        const activeProjects = await Project.find({
          ...bdmFilter,
          projectStatus: { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] },
        })
          .select(SCHEDULED_REMINDER_PROJECT_SELECT)
          .populate('customerId', 'fullName phoneNumber whatsappNumber email googleMapsLink whatsappOptIn')
          .lean();
        const scheduled = collectScheduledWhatsAppActions(activeProjects, {
          startOfTodayIST,
          endOfTodayIST,
          startOfTomorrowIST,
          endOfTomorrowIST,
          in7DaysIST,
        });
        items = scheduled.today.map((item) => ({
          ...formatProject(item.project),
          nextUpdateAt: item.scheduledAt,
          reminderType: item.reminderType,
          reminderLabel: item.reminderLabel,
          templateName: item.templateName,
          recipientLabel: item.recipientLabel,
        }));
        break;
      }

      case 'upcoming_tomorrow': {
        title = "WhatsApp Updates Due Tomorrow";
        subtitle = "All automated WhatsApp updates & reminders scheduled for tomorrow (IST)";
        itemType = 'project';
        const activeProjects = await Project.find({
          ...bdmFilter,
          projectStatus: { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] },
        })
          .select(SCHEDULED_REMINDER_PROJECT_SELECT)
          .populate('customerId', 'fullName phoneNumber whatsappNumber email googleMapsLink whatsappOptIn')
          .lean();
        const scheduled = collectScheduledWhatsAppActions(activeProjects, {
          startOfTodayIST,
          endOfTodayIST,
          startOfTomorrowIST,
          endOfTomorrowIST,
          in7DaysIST,
        });
        items = scheduled.tomorrow.map((item) => ({
          ...formatProject(item.project),
          nextUpdateAt: item.scheduledAt,
          reminderType: item.reminderType,
          reminderLabel: item.reminderLabel,
          templateName: item.templateName,
          recipientLabel: item.recipientLabel,
        }));
        break;
      }

      case 'upcoming_next_7_days': {
        title = "WhatsApp Updates Due Next 7 Days";
        subtitle = "All automated WhatsApp updates & reminders scheduled over the next 7 days (IST)";
        itemType = 'project';
        const activeProjects = await Project.find({
          ...bdmFilter,
          projectStatus: { $nin: ['COMPLETED', 'CANCELLED', 'ON_HOLD'] },
        })
          .select(SCHEDULED_REMINDER_PROJECT_SELECT)
          .populate('customerId', 'fullName phoneNumber whatsappNumber email googleMapsLink whatsappOptIn')
          .lean();
        const scheduled = collectScheduledWhatsAppActions(activeProjects, {
          startOfTodayIST,
          endOfTodayIST,
          startOfTomorrowIST,
          endOfTomorrowIST,
          in7DaysIST,
        });
        items = scheduled.next7Days.map((item) => ({
          ...formatProject(item.project),
          nextUpdateAt: item.scheduledAt,
          reminderType: item.reminderType,
          reminderLabel: item.reminderLabel,
          templateName: item.templateName,
          recipientLabel: item.recipientLabel,
        }));
        break;
      }

      case 'whatsappMessagesDeliveredToday':
      case 'todayDeliveredMessages':
      case 'deliveredToday': {
        title = "Today's Delivered Messages";
        subtitle = 'All outgoing WhatsApp messages delivered today (IST) with full message & project details';
        itemType = 'message';
        const messages = await WhatsAppMessage.find({
          direction: { $ne: 'INCOMING' },
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
          $or: [
            { deliveredAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
            { sentAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
            { createdAt: { $gte: startOfTodayIST, $lte: endOfTodayIST } },
          ],
        })
          .select('projectId projectCode customerId customerName groupId templateName messageType recipientType direction senderName messageContent status isAutomated sentAt deliveredAt createdAt')
          .populate('projectId', 'projectName projectStatus whatsappGroupName')
          .sort({ sentAt: -1, createdAt: -1 })
          .lean();
        items = messages.map(formatDeliveredMessageRecord);
        break;
      }

      case 'whatsappMessagesSent': {
        title = 'WhatsApp Messages Sent';
        subtitle = 'Successfully delivered automated & manual WhatsApp updates to client groups';
        itemType = 'message';
        const messages = await WhatsAppMessage.find({
          status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        })
          .sort({ createdAt: -1 })
          .limit(100)
          .lean();
        items = messages;
        break;
      }

      case 'whatsappMessagesFailed': {
        title = 'WhatsApp Failed Messages';
        subtitle = 'Failed dispatches due to Meta API issues, expired tokens or invalid groups';
        itemType = 'message';
        const messages = await WhatsAppMessage.find({
          status: 'FAILED',
        })
          .sort({ createdAt: -1 })
          .limit(100)
          .lean();
        items = messages;
        break;
      }

      case 'pendingApprovals':
      case 'pendingApprovalCount': {
        title = 'Pending Approvals (Drawing & Cabin)';
        subtitle = 'Elevator projects waiting for design or customer approval confirmation';
        itemType = 'project';
        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: { $in: ['DESIGN', 'CUSTOMER_APPROVAL'] },
        });
        items = projects.map(formatProject);
        break;
      }

      case 'crmPaymentRequests':
      case 'crmPaymentRequestsCount': {
        title = 'CRM Payment Requests';
        subtitle = 'Milestone collection requests initiated by CRM awaiting accountant recording';
        itemType = 'project';
        const projects = await findCardProjects(
          {
            ...bdmFilter,
            'paymentRequest.status': 'REQUESTED',
          },
          { 'paymentRequest.requestedAt': -1 }
        );
        items = projects.map(formatProject);
        break;
      }

      case 'stage': {
        const stageStr = typeof stage === 'string' ? stage : '';
        const STAGE_LABELS: Record<string, string> = {
          PAYMENT_RECEIVED: 'Advance Payment Received',
          SITE_MEASUREMENT: 'Site Visit',
          DESIGN: 'Drawing and Cabin',
          CUSTOMER_APPROVAL: 'Drawing and Cabin Design Approval',
          ENGINEERING: 'Production Payment',
          MANUFACTURING: 'Production in progress',
          PRODUCTION_IN_PROGRESS: 'Production in progress',
          QUALITY_CHECK: 'Readiness Payment',
          DISPATCH: 'Material ready to Dispatch',
          MATERIAL_DISPATCHED: 'Material ready to Dispatch',
          MATERIAL_IN_TRANSIT: 'Material in transit',
          DELIVERY: 'Pre Site Visit',
          MATERIAL_DELIVERY: 'Material Delivered',
          INSTALLATION: 'Installation in Progress',
          INSTALLATION_DONE_PAYMENT_PENDING: 'Installation Done Payment Pending',
          TESTING: 'Handover',
          COMPLETED: 'Project Completed',
          ON_HOLD: 'On Hold',
          CANCELLED: 'Cancelled',
        };
        const stageLabel = STAGE_LABELS[stageStr] || stageStr.replace(/_/g, ' ');
        title = `${stageLabel} Projects`;
        subtitle = `Elevator projects currently situated in ${stageLabel} stage`;
        itemType = 'project';
        let statusQuery: any = stageStr;
        if (stageStr === 'MANUFACTURING' || stageStr === 'PRODUCTION_IN_PROGRESS') {
          statusQuery = { $in: ['MANUFACTURING', 'PRODUCTION_IN_PROGRESS'] };
        } else if (stageStr === 'DISPATCH' || stageStr === 'MATERIAL_DISPATCHED') {
          statusQuery = { $in: ['DISPATCH', 'MATERIAL_DISPATCHED'] };
        }

        const projects = await findCardProjects({
          ...bdmFilter,
          projectStatus: statusQuery,
        });
        items = projects.map(formatProject);
        break;
      }

      default: {
        title = 'Projects List';
        subtitle = 'All elevator installation projects';
        itemType = 'project';
        const projects = await findCardProjects({ ...bdmFilter });
        items = projects.map(formatProject);
        break;
      }
    }

    return res.json({
      success: true,
      cardType: type,
      title,
      subtitle,
      count: items.length,
      itemType,
      data: items,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

