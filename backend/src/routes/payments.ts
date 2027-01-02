import { Router, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { Payment, Project, Customer, WhatsAppMessage, WhatsAppMessageLog, User, Reminder } from '../models';
import { authenticate, authorize, AuthRequest } from '../middleware/auth';
import { logProjectActivity } from '../services/activity/activityService';
import { whatsappService, whatsAppWebBot, getWhatsAppBotForUser, watiService } from '../services/whatsapp';
import { generatePaymentReceiptPdf } from '../services/receipt/receiptGenerator';
import {
  scheduleEscalationMatrixDispatch,
  triggerAdvancePaymentReminderForCRMAndAdmin,
  calculateNextUpdateDate,
} from '../services/scheduler/schedulerService';
import { autoFillExecutedDatesForCompletedStages } from '../utils/stageDates';

export const paymentRouter = Router();

paymentRouter.use(authenticate);

/**
 * GET /api/payments
 */
paymentRouter.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const { projectId, customerId } = req.query;
    const query: any = {};
    if (projectId) query.projectId = projectId;
    if (customerId) query.customerId = customerId;

    const payments = await Payment.find(query).sort({ paymentDate: -1 });
    return res.json({ success: true, count: payments.length, data: payments });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/payments/:id
 */
paymentRouter.get('/:id', async (req: AuthRequest, res: Response) => {
  try {
    const payment = await Payment.findById(req.params.id);
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }
    return res.json({ success: true, data: payment });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/payments
 */
paymentRouter.post('/', authorize('ADMIN', 'CRM', 'MANAGER', 'ACCOUNTANT'), async (req: AuthRequest, res: Response) => {
  try {
    const {
      projectId,
      amountPaid,
      paymentMethod,
      transactionReference,
      paymentType,
      receiptNumber,
      notes,
    } = req.body;

    if (!projectId || !amountPaid || !transactionReference) {
      return res.status(400).json({
        success: false,
        message: 'Project ID, payment amount, and transaction reference are required',
      });
    }

    const project = await Project.findById(projectId).populate('customerId');
    if (!project) {
      return res.status(404).json({ success: false, message: 'Project not found' });
    }

    const existingPaymentsCount = await Payment.countDocuments({ projectId: project._id });
    const nextPaymentNumber = existingPaymentsCount + 1;
    const resolvedPaymentType =
      paymentType && String(paymentType).trim()
        ? String(paymentType).trim()
        : `Payment ${nextPaymentNumber}`;

    const customer = project.customerId as any;
    const paidNum = Number(amountPaid);
    const newTotalPaid = (project.totalPaid || 0) + paidNum;
    const newBalance = Math.max(0, project.orderValue - newTotalPaid);

    let newPaymentStatus: any = 'PARTIAL_PAID';
    if (newTotalPaid >= project.orderValue) {
      newPaymentStatus = 'FULLY_PAID';
    } else if (newTotalPaid > 0 && existingPaymentsCount === 0) {
      newPaymentStatus = 'ADVANCE_PAID';
    }

    // Save payment record
    const payment = await Payment.create({
      projectId: project._id,
      projectCode: project.projectId,
      customerId: customer._id,
      customerName: customer.fullName,
      totalOrderValue: project.orderValue,
      advanceRequired: project.advanceAmount || 0,
      amountPaid: paidNum,
      balanceAmount: newBalance,
      paymentType: resolvedPaymentType,
      paymentDate: new Date(),
      paymentMethod: paymentMethod || 'BANK_TRANSFER',
      transactionReference: transactionReference.trim(),
      receiptNumber: receiptNumber || `REC-${project.projectId}-${Date.now().toString().slice(-4)}`,
      paymentStatus: 'SUCCESS',
      notes,
    });

    // Update project
    project.totalPaid = newTotalPaid;
    project.balanceAmount = newBalance;
    project.paymentStatus = newPaymentStatus;
    if (project.paymentRequest && project.paymentRequest.status === 'REQUESTED') {
      project.paymentRequest.status = 'RECORDED';
    }

    // Mark initial PAYMENT_RECEIVED executed date on first payment if not already set
    const isAdvancePayment = existingPaymentsCount === 0;
    if (isAdvancePayment) {
      if (!project.stageDates) {
        project.stageDates = new Map();
      }
      const paymentStage = project.stageDates.get('PAYMENT_RECEIVED') || {};
      if (!paymentStage.executedDate) {
        paymentStage.executedDate = new Date();
      }
      if (!paymentStage.scheduleDate) {
        paymentStage.scheduleDate = new Date();
      }
      project.stageDates.set('PAYMENT_RECEIVED', paymentStage);

      if (!project.projectStatus) {
        project.projectStatus = 'PAYMENT_RECEIVED';
      }
    }

    const isProductionPayment = false;
    const isReadinessPayment = false;

    autoFillExecutedDatesForCompletedStages(project);
    await project.save();

    // Log Activity
    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'PAYMENT',
      description: `Payment of ₹${paidNum.toLocaleString('en-IN')} received via ${paymentMethod || 'Bank Transfer'}. Ref: ${transactionReference}. Remaining balance: ₹${newBalance.toLocaleString('en-IN')}`,
      userId: req.user?._id,
      userName: req.user?.name,
      metadata: { amount: paidNum, balance: newBalance, reference: transactionReference },
    });

    // Check if recorded payment has a milestone shortfall (even ₹1 less than expected Advance 30%, Production 40%, or Readiness 30%)
    // and create an alert reminder for all active ADMIN and CRM users
    let shortfallDetails: any = null;
    try {
      const orderVal = Number(project.orderValue) || 0;
      if (orderVal > 0) {
        const priorPaid = Math.max(0, newTotalPaid - paidNum);
        const advPct = Number(project.advancePercentage) > 0 ? Number(project.advancePercentage) : 30;
        const prodPct = Number(project.productionPaymentPercent) > 0 ? Number(project.productionPaymentPercent) : 40;
        const readinessPct = Math.max(0, 100 - advPct - prodPct) || 30;

        const expectedAdvance =
          project.advanceAmount && Number(project.advanceAmount) > 0
            ? Number(project.advanceAmount)
            : Math.round((orderVal * advPct) / 100);
        const expectedProduction = Math.round((orderVal * prodPct) / 100);
        const cumulativeProductionTarget = expectedAdvance + expectedProduction;
        const cumulativeReadinessTarget = orderVal;

        let milestoneName = 'Advance Payment';
        let expectedPercent = advPct;
        let expectedMilestoneAmount = expectedAdvance;
        let cumulativeExpectedAmount = expectedAdvance;
        let cumulativeExpectedPercent = advPct;

        if (priorPaid < expectedAdvance) {
          milestoneName = 'Advance Payment';
          expectedPercent = advPct;
          expectedMilestoneAmount = expectedAdvance - priorPaid;
          cumulativeExpectedAmount = expectedAdvance;
          cumulativeExpectedPercent = advPct;
        } else if (priorPaid < cumulativeProductionTarget) {
          milestoneName = 'Production Payment';
          expectedPercent = prodPct;
          expectedMilestoneAmount = cumulativeProductionTarget - priorPaid;
          cumulativeExpectedAmount = cumulativeProductionTarget;
          cumulativeExpectedPercent = advPct + prodPct;
        } else if (priorPaid < cumulativeReadinessTarget) {
          milestoneName = 'Readiness Payment';
          expectedPercent = readinessPct;
          expectedMilestoneAmount = cumulativeReadinessTarget - priorPaid;
          cumulativeExpectedAmount = cumulativeReadinessTarget;
          cumulativeExpectedPercent = 100;
        } else {
          cumulativeExpectedAmount = 0;
        }

        if (cumulativeExpectedAmount > 0 && newTotalPaid < cumulativeExpectedAmount) {
          const shortfallAmount = Math.max(1, Math.round(cumulativeExpectedAmount - newTotalPaid));
          const newCumulativePercent = Number(((newTotalPaid / orderVal) * 100).toFixed(2));
          shortfallDetails = {
            milestoneName,
            expectedPercent,
            expectedMilestoneAmount,
            cumulativeExpectedAmount,
            cumulativeExpectedPercent,
            enteredAmount: paidNum,
            newCumulativeAmount: newTotalPaid,
            newCumulativePercent,
            shortfallAmount,
            recordedByName: req.user?.name || 'Accountant',
            recordedByRole: req.user?.role || 'ACCOUNTANT',
          };

          const adminAndCrmUsers = await User.find({
            role: { $in: ['ADMIN', 'CRM', 'TECHNICAL_MANAGER'] },
            isActive: true,
          })
            .select('_id')
            .lean();

          const cName = customer?.fullName || project.projectName || 'Customer';
          const title = `⚠️ Payment Shortfall Alert: ${milestoneName} (<${expectedPercent}%) - ${project.projectName} (${project.projectId})`;
          const notesText = `[PAYMENT_SHORTFALL] ${req.user?.name || 'Accountant'} (${req.user?.role || 'ACCOUNTANT'}) recorded ₹${paidNum.toLocaleString('en-IN')} for ${cName} (${project.projectId}). Expected ${milestoneName} (${expectedPercent}%): ₹${expectedMilestoneAmount.toLocaleString('en-IN')}. Shortfall: ₹${shortfallAmount.toLocaleString('en-IN')} less than expected (${newCumulativePercent}% / ${cumulativeExpectedPercent}%).`;

          for (const u of adminAndCrmUsers) {
            await Reminder.create({
              userId: u._id,
              title,
              notes: notesText,
              dueAt: new Date(),
              status: 'PENDING',
              type: 'GENERAL',
              relatedProjectId: project._id,
              relatedCustomerId: customer?._id,
              customerName: cName,
              actionRequired: true,
            });
          }
        }
      }
    } catch (sfErr: any) {
      console.warn('[PaymentShortfall] Warning creating shortfall alert reminders:', sfErr.message);
    }

    if (isAdvancePayment) {
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'STATUS_CHANGE',
        description: `Stage "Advance Payment Received" marked COMPLETED upon receiving ₹${paidNum.toLocaleString('en-IN')}.`,
        userId: req.user?._id,
        userName: req.user?.name,
      });

      // 1. Schedule Customer Concern Escalation Matrix to be dispatched to WhatsApp group after 30 minutes
      await scheduleEscalationMatrixDispatch(project);

      // 2. Remind CRM and Admin to schedule Site Visit (both in-app reminder and 1-to-1 WhatsApp messages)
      await triggerAdvancePaymentReminderForCRMAndAdmin(project._id, paidNum);
    }

    if (isProductionPayment) {
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'STATUS_CHANGE',
        description: `Production payment of ₹${paidNum.toLocaleString('en-IN')} recorded. "Production Payment" marked COMPLETED and project advanced to "Production in progress". Stage 1 WhatsApp update scheduled.`,
        userId: req.user?._id,
        userName: req.user?.name,
        metadata: { amount: paidNum, newStatus: 'MANUFACTURING' },
      });
    }

    if (isReadinessPayment) {
      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'STATUS_CHANGE',
        description: `Readiness payment of ₹${paidNum.toLocaleString('en-IN')} recorded. "Readiness Payment" marked COMPLETED and project advanced to "Material ready to Dispatch".`,
        userId: req.user?._id,
        userName: req.user?.name,
        metadata: { amount: paidNum, newStatus: 'DISPATCH' },
      });
    }

    // Automatically generate official PDF Receipt
    let receiptPdfPath: string | null = null;
    let receiptRelativeUrl: string | null = null;
    let receiptFileName: string | null = null;

    try {
      const generated = await generatePaymentReceiptPdf(payment, project, customer);
      receiptPdfPath = generated.filePath;
      receiptRelativeUrl = generated.relativeUrl;
      receiptFileName = generated.fileName;
      payment.receiptUrl = receiptRelativeUrl;
      await payment.save();
      console.log(`[PaymentReceipt] Generated receipt PDF: ${receiptFileName} (${receiptRelativeUrl})`);
    } catch (pdfErr: any) {
      console.error('[PaymentReceipt] Error generating PDF receipt:', pdfErr.message);
    }

    // Do NOT send Receipt to WhatsApp Group automatically when recording a payment.
    // Receipts can still be sent manually via POST /api/payments/:id/send-receipt if needed.
    const receiptSentToGroup = false;
    const groupDispatchError: string | null = null;
    const customerName = customer?.fullName || 'Valued Client';

    // 2. Dispatch Official Receipt 1-to-1 to CRM WhatsApp Number
    let receiptSentToCrm = false;
    let crmDispatchError: string | null = null;
    let targetCrmPhone = project.paymentRequest?.requestedByPhone;

    if (!targetCrmPhone && project.paymentRequest?.requestedBy) {
      const requester = await User.findOne({ name: project.paymentRequest.requestedBy });
      if (requester?.phone) targetCrmPhone = requester.phone;
    }
    if (!targetCrmPhone) {
      const crmUser = await User.findOne({ role: 'CRM', phone: { $exists: true, $ne: '' } });
      if (crmUser?.phone) targetCrmPhone = crmUser.phone;
    }
    if (!targetCrmPhone) {
      const adminUser = await User.findOne({ role: 'ADMIN', phone: { $exists: true, $ne: '' } });
      if (adminUser?.phone) targetCrmPhone = adminUser.phone;
    }
    if (!targetCrmPhone) {
      targetCrmPhone = '+91 93848 20316';
    }

    const crmRecipientName = project.paymentRequest?.requestedBy || 'CRM Team';
    const crmCaption = `🧾 *Official Payment Receipt Recorded* 🧾\n\nDear CRM Team,\nAccountant (*${req.user?.name || 'Accountant'}*) has recorded a payment and generated receipt *${payment.receiptNumber}* for project *${project.projectName}* (${project.projectId}).\n\n*Receipt Summary:*\n• *Customer Name:* ${customerName}\n• *Customer Phone:* ${customer?.phoneNumber || 'N/A'}\n• *Amount Received:* ₹${paidNum.toLocaleString('en-IN')}\n• *Payment Stage:* ${payment.paymentType || 'Milestone Payment'}\n• *Payment Method:* ${paymentMethod || 'Bank Transfer'}\n• *Transaction Ref:* ${transactionReference}\n• *Total Collected to Date:* ₹${newTotalPaid.toLocaleString('en-IN')}\n• *Remaining Balance:* ₹${newBalance.toLocaleString('en-IN')}\n\n${receiptSentToGroup ? '✅ *Group Dispatch:* Official receipt PDF was sent to the client WhatsApp group.\n' : ''}Attached above is the official PDF payment receipt for your records.\n\nAlpha Elevators CRM`;

    if (targetCrmPhone) {
      try {
        const botStatus = whatsAppWebBot.getStatus();
        if (botStatus.isConnected) {
          let crmRes: any;
          if (receiptPdfPath && fs.existsSync(receiptPdfPath)) {
            console.log(`[PaymentReceipt] Sending official receipt PDF 1-to-1 to CRM ${crmRecipientName} (+${targetCrmPhone}) via Web Bot`);
            crmRes = await whatsAppWebBot.sendDirectDocument(
              targetCrmPhone,
              receiptPdfPath,
              receiptFileName || `Receipt-${payment.receiptNumber}.pdf`,
              crmCaption
            );
          } else {
            console.log(`[PaymentReceipt] Sending receipt summary 1-to-1 to CRM ${crmRecipientName} (+${targetCrmPhone}) via Web Bot`);
            crmRes = await whatsAppWebBot.sendDirectMessage(targetCrmPhone, crmCaption);
          }

          if (crmRes.success) {
            receiptSentToCrm = true;
            await WhatsAppMessageLog.create({
              projectId: project._id,
              recipientPhone: targetCrmPhone,
              recipientName: crmRecipientName,
              messageText: `[RECEIPT 1-TO-1 TO CRM]: ${payment.receiptNumber}\n${crmCaption}`,
              messageType: receiptPdfPath ? 'document' : 'text',
              scheduledAt: new Date(),
              attemptedAt: new Date(),
              sentAt: new Date(),
              providerMessageId: crmRes.messageId,
              status: 'SENT',
              attemptCount: 1,
              isDryRun: false,
            });
            console.log(`[PaymentReceipt] Official receipt PDF sent 1-to-1 to CRM (+${targetCrmPhone}) via Web Bot! ID: ${crmRes.messageId}`);
          } else {
            crmDispatchError = crmRes.error;
          }
        }

        // Fallback to WATI if Web Bot is not connected or failed
        if (!receiptSentToCrm) {
          try {
            console.log(`[PaymentReceipt] Dispatching 1-to-1 receipt notice to CRM (+${targetCrmPhone}) via WATI`);
            const watiRes = await watiService.sendGroupText({
              target: targetCrmPhone,
              targetType: 'DIRECT',
              text: crmCaption,
              contactName: crmRecipientName,
            });
            if (watiRes.success) {
              receiptSentToCrm = true;
              await WhatsAppMessageLog.create({
                projectId: project._id,
                recipientPhone: targetCrmPhone,
                recipientName: crmRecipientName,
                messageText: `[RECEIPT 1-TO-1 TO CRM VIA WATI]: ${payment.receiptNumber}\n${crmCaption}`,
                messageType: 'text',
                scheduledAt: new Date(),
                attemptedAt: new Date(),
                sentAt: new Date(),
                providerMessageId: watiRes.messageId,
                status: 'SENT',
                attemptCount: 1,
                isDryRun: false,
              });
              console.log(`[PaymentReceipt] Receipt notification sent 1-to-1 to CRM (+${targetCrmPhone}) via WATI!`);
            } else {
              crmDispatchError = watiRes.error || crmDispatchError;
            }
          } catch (watiErr: any) {
            console.error('[PaymentReceipt] Failed to dispatch receipt to CRM via WATI:', watiErr.message);
            crmDispatchError = watiErr.message;
          }
        }

        if (receiptSentToCrm) {
          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Payment receipt "${payment.receiptNumber}" sent 1-to-1 to CRM (${crmRecipientName} - +${targetCrmPhone})`,
            userId: req.user?._id,
            userName: req.user?.name,
          });
        }
      } catch (crmErr: any) {
        console.error('[PaymentReceipt] Failed to dispatch receipt to CRM:', crmErr.message);
        crmDispatchError = crmErr.message;
      }
    }

    // 3. Dispatch Payment Receipt & Notification to Yourself ("Message yourself" via WhatsApp Web Bot)
    let receiptSentToSelf = false;
    let selfDispatchError: string | null = null;
    try {
      const botStatus = whatsAppWebBot.getStatus();
      if (botStatus.isConnected) {
        const recordedByRole = req.user?.role || 'ACCOUNTANT';
        const recordedByName = req.user?.name || 'Accountant';
        const selfCaption =
          `💰 *Payment Recorded Notification (Yourself)* 💰\n\n` +
          `A new payment has been officially recorded by *${recordedByName}* (${recordedByRole}) for Project *${project.projectName}* (${project.projectId})!\n\n` +
          `*Payment Details:*\n` +
          `• *Receipt Number:* ${payment.receiptNumber}\n` +
          `• *Customer Name:* ${customerName}\n` +
          `• *Customer Phone:* ${customer?.phoneNumber || 'N/A'}\n` +
          `• *Amount Received:* ₹${paidNum.toLocaleString('en-IN')}\n` +
          `• *Payment Milestone:* ${payment.paymentType || 'Milestone Payment'}\n` +
          `• *Payment Method:* ${paymentMethod || 'Bank Transfer'}\n` +
          `• *Transaction Ref:* ${transactionReference}\n` +
          `• *Total Paid to Date:* ₹${newTotalPaid.toLocaleString('en-IN')}\n` +
          `• *Outstanding Balance:* ₹${newBalance.toLocaleString('en-IN')}\n` +
          `• *Project Status:* ${project.paymentStatus || newPaymentStatus}\n\n` +
          `${isAdvancePayment ? '🔔 *Notice:* Advance payment received. Site visit scheduling alerts triggered.\n\n' : ''}` +
          `${receiptSentToGroup ? '✅ *Customer Group:* Receipt PDF posted to client group.\n' : ''}` +
          `Attached is the official payment receipt for your records.\n\n` +
          `Alpha Elevators CRM Automation`;

        let selfRes: any;
        if (receiptPdfPath && fs.existsSync(receiptPdfPath)) {
          console.log(`[PaymentReceipt] Dispatching payment receipt PDF to "Message yourself" via Web Bot`);
          selfRes = await whatsAppWebBot.sendSelfDocument(
            receiptPdfPath,
            receiptFileName || `Receipt-${payment.receiptNumber}.pdf`,
            selfCaption
          );
        } else {
          console.log(`[PaymentReceipt] Dispatching payment receipt summary to "Message yourself" via Web Bot`);
          selfRes = await whatsAppWebBot.sendSelfMessage(selfCaption);
        }

        if (selfRes.success) {
          receiptSentToSelf = true;
          await WhatsAppMessageLog.create({
            projectId: project._id,
            recipientName: 'Yourself (Bot)',
            messageText: `[RECEIPT 1-TO-1 TO YOURSELF]: ${payment.receiptNumber}\n${selfCaption}`,
            messageType: receiptPdfPath ? 'document' : 'text',
            scheduledAt: new Date(),
            attemptedAt: new Date(),
            sentAt: new Date(),
            providerMessageId: selfRes.messageId,
            status: 'SENT',
            attemptCount: 1,
            isDryRun: false,
          });

          await logProjectActivity({
            projectId: project._id,
            projectCode: project.projectId,
            type: 'WHATSAPP_SENT',
            description: `Payment receipt "${payment.receiptNumber}" sent to yourself ("Message yourself" via WhatsApp Bot)`,
            userId: req.user?._id,
            userName: req.user?.name,
          });
          console.log(`[PaymentReceipt] Payment receipt sent to yourself via Web Bot! ID: ${selfRes.messageId}`);
        } else {
          selfDispatchError = selfRes.error;
        }
      }
    } catch (selfErr: any) {
      console.error('[PaymentReceipt] Error sending payment receipt to yourself:', selfErr.message);
      selfDispatchError = selfErr.message;
    }

    return res.status(201).json({
      success: true,
      data: payment,
      project,
      receiptSentToGroup,
      receiptSentToCrm,
      receiptSentToSelf,
      groupDispatchError,
      crmDispatchError,
      selfDispatchError,
      message: `Payment recorded successfully! ${receiptSentToGroup ? 'Receipt sent to group. ' : ''}${receiptSentToCrm ? 'Receipt sent 1-to-1 to CRM. ' : ''}${receiptSentToSelf ? 'Notification & receipt sent to yourself (WhatsApp Bot).' : ''}`.trim(),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/payments/:id/send-receipt
 * Manually trigger or re-send official payment receipt document into WhatsApp group
 */
paymentRouter.post('/:id/send-receipt', authorize('ADMIN', 'CRM', 'MANAGER', 'ACCOUNTANT'), async (req: AuthRequest, res: Response) => {
  try {
    const payment = await Payment.findById(req.params.id);
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });

    const project = await Project.findById(payment.projectId).populate('customerId');
    if (!project) return res.status(404).json({ success: false, message: 'Project not found' });

    const customer = project.customerId as any;
    const inviteTarget = project.whatsapp?.inviteLink || project.whatsapp?.groupId || project.whatsappGroupId;

    if (!inviteTarget) {
      return res.status(400).json({ success: false, message: 'Project has no WhatsApp group invite link or group ID configured' });
    }

    const activeBot = getWhatsAppBotForUser(req.user);
    const botStatus = activeBot.getStatus();
    if (!botStatus.isConnected) {
      return res.status(400).json({ success: false, message: `${activeBot.getLabel()} is not connected. Please pair bot via WhatsApp tab.` });
    }

    // Locate or re-generate PDF receipt
    let receiptPdfPath: string | null = null;
    let receiptFileName = `Receipt-${(payment.receiptNumber || payment._id.toString()).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;

    if (payment.receiptUrl) {
      const fullPath = path.resolve(__dirname, '../../uploads', payment.receiptUrl.replace(/^\/uploads\//, ''));
      if (fs.existsSync(fullPath)) {
        receiptPdfPath = fullPath;
      }
    }

    if (!receiptPdfPath) {
      const generated = await generatePaymentReceiptPdf(payment, project, customer);
      receiptPdfPath = generated.filePath;
      payment.receiptUrl = generated.relativeUrl;
      receiptFileName = generated.fileName;
      await payment.save();
    }

    const customerName = customer?.fullName || 'Valued Client';
    const waCaption = `*Official Payment Receipt* 🧾\n\nDear Sir/Madam,\n\nPlease find your official payment receipt attached below.\n\n*Customer:* ${customerName}\n*Project:* ${project.projectName} (${project.projectId})\n*Receipt No:* ${payment.receiptNumber || 'N/A'}\n*Amount:* ₹${(payment.amountPaid || 0).toLocaleString('en-IN')}\n*Method:* ${payment.paymentMethod || 'Bank Transfer'}\n*Ref:* ${payment.transactionReference || 'N/A'}\n*Remaining Balance:* ₹${(payment.balanceAmount || 0).toLocaleString('en-IN')}\n\nRegards,\nAlpha Elevators Team`;

    const sendRes = await activeBot.sendDocumentToGroup(
      inviteTarget,
      receiptPdfPath,
      receiptFileName,
      waCaption
    );

    if (!sendRes.success) {
      return res.status(500).json({ success: false, message: sendRes.error || 'Failed to dispatch receipt to WhatsApp group' });
    }

    await WhatsAppMessageLog.create({
      projectId: project._id,
      groupId: project.whatsapp?.groupId || project.whatsappGroupId || 'GROUP',
      messageText: `[MANUAL RECEIPT DISPATCH]: ${payment.receiptNumber}\n${waCaption}`,
      messageType: 'document',
      scheduledAt: new Date(),
      attemptedAt: new Date(),
      sentAt: new Date(),
      providerMessageId: sendRes.messageId,
      status: 'SENT',
      attemptCount: 1,
      isDryRun: false,
    });

    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'WHATSAPP_SENT',
      description: `Payment receipt "${payment.receiptNumber}" sent directly to WhatsApp group via Web Bot (+${botStatus.botPhoneNumber || 'Bot'})`,
      userId: req.user?._id,
      userName: req.user?.name,
    });

    // Also send receipt 1-to-1 to CRM number
    let targetCrmPhone = project.paymentRequest?.requestedByPhone;
    if (!targetCrmPhone && project.paymentRequest?.requestedBy) {
      const requester = await User.findOne({ name: project.paymentRequest.requestedBy });
      if (requester?.phone) targetCrmPhone = requester.phone;
    }
    if (!targetCrmPhone) {
      const crmUser = await User.findOne({ role: 'CRM', phone: { $exists: true, $ne: '' } });
      if (crmUser?.phone) targetCrmPhone = crmUser.phone;
    }
    if (!targetCrmPhone) {
      const adminUser = await User.findOne({ role: 'ADMIN', phone: { $exists: true, $ne: '' } });
      if (adminUser?.phone) targetCrmPhone = adminUser.phone;
    }
    if (!targetCrmPhone) {
      targetCrmPhone = '+91 93848 20316';
    }

    const crmRecipientName = project.paymentRequest?.requestedBy || 'CRM Team';
    const crmCaption = `🧾 *Official Payment Receipt Dispatched* 🧾\n\nDear CRM Team,\nPayment receipt *${payment.receiptNumber}* for Project *${project.projectName}* (${project.projectId}) has been sent to the client WhatsApp group.\n\n*Receipt Details:*\n• *Customer:* ${customerName}\n• *Amount:* ₹${(payment.amountPaid || 0).toLocaleString('en-IN')}\n• *Method:* ${payment.paymentMethod || 'Bank Transfer'}\n• *Ref:* ${payment.transactionReference || 'N/A'}\n• *Remaining Balance:* ₹${(payment.balanceAmount || 0).toLocaleString('en-IN')}\n\nAttached above is the official receipt for CRM records.\n\nAlpha Elevators CRM`;

    if (targetCrmPhone) {
      try {
        if (botStatus.isConnected) {
          if (receiptPdfPath && fs.existsSync(receiptPdfPath)) {
            await whatsAppWebBot.sendDirectDocument(targetCrmPhone, receiptPdfPath, receiptFileName, crmCaption);
          } else {
            await whatsAppWebBot.sendDirectMessage(targetCrmPhone, crmCaption);
          }
        } else {
          await watiService.sendGroupText({
            target: targetCrmPhone,
            targetType: 'DIRECT',
            text: crmCaption,
            contactName: crmRecipientName,
          });
        }
        await logProjectActivity({
          projectId: project._id,
          projectCode: project.projectId,
          type: 'WHATSAPP_SENT',
          description: `Payment receipt "${payment.receiptNumber}" sent 1-to-1 to CRM (${crmRecipientName} - +${targetCrmPhone})`,
          userId: req.user?._id,
          userName: req.user?.name,
        });
      } catch (crmErr: any) {
        console.warn('[PaymentReceipt] Notice dispatching manual receipt to CRM:', crmErr.message);
      }
    }

    // Also dispatch receipt to yourself ("Message yourself" via WhatsApp Web Bot)
    try {
      if (botStatus.isConnected) {
        const selfCaption = `🧾 *Official Payment Receipt Re-Dispatched (Yourself)* 🧾\n\nPayment receipt *${payment.receiptNumber}* for Project *${project.projectName}* (${project.projectId}) has been dispatched to client WhatsApp group.\n\n*Receipt Details:*\n• *Customer:* ${customerName}\n• *Amount:* ₹${(payment.amountPaid || 0).toLocaleString('en-IN')}\n• *Method:* ${payment.paymentMethod || 'Bank Transfer'}\n• *Ref:* ${payment.transactionReference || 'N/A'}\n• *Remaining Balance:* ₹${(payment.balanceAmount || 0).toLocaleString('en-IN')}\n\nAttached is the receipt document for your records.\n\nAlpha Elevators CRM`;
        if (receiptPdfPath && fs.existsSync(receiptPdfPath)) {
          await whatsAppWebBot.sendSelfDocument(receiptPdfPath, receiptFileName, selfCaption);
        } else {
          await whatsAppWebBot.sendSelfMessage(selfCaption);
        }
        console.log(`[PaymentReceipt] Manual receipt re-dispatched to yourself via Web Bot.`);
      }
    } catch (selfErr: any) {
      console.warn('[PaymentReceipt] Notice dispatching manual receipt to yourself:', selfErr.message);
    }

    return res.json({
      success: true,
      message: `Receipt ${payment.receiptNumber} sent directly to the WhatsApp group, 1-to-1 to CRM, and to yourself!`,
      data: { messageId: sendRes.messageId },
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/payments/:id
 */
paymentRouter.put('/:id', authorize('ADMIN', 'MANAGER', 'ACCOUNTANT'), async (req: AuthRequest, res: Response) => {
  try {
    const {
      amountPaid,
      paymentMethod,
      transactionReference,
      paymentType,
      receiptNumber,
      paymentDate,
      paymentStatus,
      notes,
    } = req.body;

    const payment = await Payment.findById(req.params.id);
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    const project = await Project.findById(payment.projectId);
    if (!project) {
      return res.status(404).json({ success: false, message: 'Associated project not found' });
    }

    // Update payment fields
    if (amountPaid !== undefined) payment.amountPaid = Number(amountPaid);
    if (paymentMethod !== undefined) payment.paymentMethod = paymentMethod;
    if (transactionReference !== undefined) payment.transactionReference = transactionReference.trim();
    if (paymentType !== undefined) payment.paymentType = paymentType;
    if (receiptNumber !== undefined) payment.receiptNumber = receiptNumber.trim();
    if (paymentDate !== undefined) payment.paymentDate = new Date(paymentDate);
    if (paymentStatus !== undefined) payment.paymentStatus = paymentStatus;
    if (notes !== undefined) payment.notes = notes;

    await payment.save();

    // Recalculate project payments based on all SUCCESS payments
    const allSuccessfulPayments = await Payment.find({
      projectId: project._id,
      paymentStatus: 'SUCCESS',
    });

    const newTotalPaid = allSuccessfulPayments.reduce((acc, p) => acc + (p.amountPaid || 0), 0);
    const newBalance = Math.max(0, project.orderValue - newTotalPaid);

    let newPaymentStatus: any = 'PARTIAL_PAID';
    if (newTotalPaid >= project.orderValue) {
      newPaymentStatus = 'FULLY_PAID';
    } else if (newTotalPaid >= project.advanceAmount) {
      newPaymentStatus = 'ADVANCE_PAID';
    } else if (newTotalPaid === 0) {
      newPaymentStatus = 'PENDING';
    }

    project.totalPaid = newTotalPaid;
    project.balanceAmount = newBalance;
    project.paymentStatus = newPaymentStatus;
    await project.save();

    payment.balanceAmount = newBalance;
    await payment.save();

    // Log Activity
    await logProjectActivity({
      projectId: project._id,
      projectCode: project.projectId,
      type: 'PAYMENT',
      description: `Payment record updated: ₹${payment.amountPaid?.toLocaleString('en-IN')} (${payment.paymentType}, Ref: ${payment.transactionReference}). Total paid: ₹${newTotalPaid.toLocaleString('en-IN')}, Remaining balance: ₹${newBalance.toLocaleString('en-IN')}`,
      userId: req.user?._id,
      userName: req.user?.name,
      metadata: { amount: payment.amountPaid, balance: newBalance, reference: payment.transactionReference },
    });

    return res.json({ success: true, data: payment, project });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * DELETE /api/payments/:id
 */
paymentRouter.delete('/:id', authorize('ADMIN', 'MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    const payment = await Payment.findById(req.params.id);
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    const project = await Project.findById(payment.projectId);
    const deletedAmount = payment.amountPaid;
    const ref = payment.transactionReference;

    await Payment.findByIdAndDelete(req.params.id);

    if (project) {
      const allSuccessfulPayments = await Payment.find({
        projectId: project._id,
        paymentStatus: 'SUCCESS',
      });

      const newTotalPaid = allSuccessfulPayments.reduce((acc, p) => acc + (p.amountPaid || 0), 0);
      const newBalance = Math.max(0, project.orderValue - newTotalPaid);

      let newPaymentStatus: any = 'PARTIAL_PAID';
      if (newTotalPaid >= project.orderValue) {
        newPaymentStatus = 'FULLY_PAID';
      } else if (newTotalPaid >= project.advanceAmount) {
        newPaymentStatus = 'ADVANCE_PAID';
      } else if (newTotalPaid === 0) {
        newPaymentStatus = 'PENDING';
      }

      project.totalPaid = newTotalPaid;
      project.balanceAmount = newBalance;
      project.paymentStatus = newPaymentStatus;
      await project.save();

      await logProjectActivity({
        projectId: project._id,
        projectCode: project.projectId,
        type: 'PAYMENT',
        description: `Payment record deleted: ₹${deletedAmount?.toLocaleString('en-IN')} (Ref: ${ref}). Total paid: ₹${newTotalPaid.toLocaleString('en-IN')}, Remaining balance: ₹${newBalance.toLocaleString('en-IN')}`,
        userId: req.user?._id,
        userName: req.user?.name,
        metadata: { deletedAmount, balance: newBalance, reference: ref },
      });
    }

    return res.json({ success: true, message: 'Payment deleted successfully', project });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

