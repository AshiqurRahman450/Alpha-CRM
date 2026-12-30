'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Building2,
  Calendar,
  IndianRupee,
  MessageSquare,
  Send,
  Clock,
  Pause,
  Play,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  FileText,
  User,
  MapPin,
  ExternalLink,
  ChevronLeft,
  Link2,
  Bell,
  Edit2,
  Trash2,
  Upload,
  Sparkles,
  Lock,
  Truck,
  Plus,
  Layers,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { api, getStoredUser, getApiBaseUrl } from '../../../lib/api';
import { ProjectPricingBreakdown } from '../../../components/ProjectPricingBreakdown';

const resolveUploadUrl = (url?: string) => {
  if (!url) return '#';
  if (url.startsWith('data:') || url.startsWith('http://') || url.startsWith('https://')) {
    return url;
  }
  const base = getApiBaseUrl().replace(/\/+$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
};
import Timeline, { formatProjectStatus, STAGES_ORDER } from '../../../components/Timeline';
import SendUpdateModal from '../../../components/SendUpdateModal';
import PostponeModal from '../../../components/PostponeModal';
import RecordPaymentModal from '../../../components/RecordPaymentModal';
import EditPaymentModal from '../../../components/EditPaymentModal';
import EditScheduleModal from '../../../components/EditScheduleModal';
import WhatsAppGroupCard from '../../../components/WhatsAppGroupCard';
import RequestPaymentModal from '../../../components/RequestPaymentModal';
import EditProjectModal from '../../../components/EditProjectModal';

export default function ProjectDetailPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params.id as string;

  const [projectData, setProjectData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<any>(null);
  const isCrm = user?.role === 'CRM' || user?.role === 'TECHNICAL_MANAGER';
  const isAccountant = user?.role === 'ACCOUNTANT';
  const isLogisticsRole =
    user?.role === 'LOGISTICS' ||
    user?.role === 'LOGISTICS_TL' ||
    user?.role === 'SITE_INSPECTOR';

  // Modals
  const [isSendModalOpen, setIsSendModalOpen] = useState(false);
  const [isPostponeModalOpen, setIsPostponeModalOpen] = useState(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isEditPaymentModalOpen, setIsEditPaymentModalOpen] = useState(false);
  const [selectedPaymentToEdit, setSelectedPaymentToEdit] = useState<any>(null);
  const [isEditScheduleModalOpen, setIsEditScheduleModalOpen] = useState(false);
  const [isRequestPaymentModalOpen, setIsRequestPaymentModalOpen] = useState(false);
  const [requestLoading, setRequestLoading] = useState(false);
  const [isEditProjectModalOpen, setIsEditProjectModalOpen] = useState(false);
  const [customersList, setCustomersList] = useState<any[]>([]);

  const handleCancelPaymentRequest = async () => {
    if (!confirm('Are you sure you want to cancel the active payment collection request?')) return;
    try {
      setRequestLoading(true);
      await api.cancelProjectPaymentRequest(projectId);
      toast.success('Payment collection request cancelled');
      await fetchProject();
    } catch (err: any) {
      toast.error(err.message || 'Failed to cancel request');
    } finally {
      setRequestLoading(false);
    }
  };

  // Quick reply input
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  // Link group input
  const [linkingGroup, setLinkingGroup] = useState(false);
  const [newGroupId, setNewGroupId] = useState('');

  // Frequency changer
  const [frequencyDays, setFrequencyDays] = useState('20');

  // New Note
  const [newNote, setNewNote] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  // Drawing & Cabin Design Upload (supports 2 files + chunked upload + Revised mode)
  const [uploadingDrawing, setUploadingDrawing] = useState(false);
  const [uploadProgressPct, setUploadProgressPct] = useState(0);
  const [selectedDrawingFile, setSelectedDrawingFile] = useState<File | null>(null);
  const [selectedCabinFile, setSelectedCabinFile] = useState<File | null>(null);
  const [drawingUploadMode, setDrawingUploadMode] = useState<'STANDARD' | 'REVISED'>('STANDARD');

  // Reminder Modal
  const [isReminderModalOpen, setIsReminderModalOpen] = useState(false);
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderNotes, setReminderNotes] = useState('');
  const [reminderDueAt, setReminderDueAt] = useState('');
  const [creatingReminder, setCreatingReminder] = useState(false);
  const [sendingReceiptId, setSendingReceiptId] = useState<string | null>(null);

  const handleSendReceiptToGroup = async (paymentId: string) => {
    try {
      setSendingReceiptId(paymentId);
      const res = await api.sendPaymentReceiptToGroup(paymentId);
      toast.success(res?.message || 'Payment receipt sent directly to WhatsApp group!');
      await fetchProject();
    } catch (err: any) {
      toast.error(`Failed to send receipt to group: ${err.message}`);
    } finally {
      setSendingReceiptId(null);
    }
  };

  const fetchProject = async (isInitial = false) => {
    try {
      if (isInitial || !projectData) setLoading(true);
      setError(null);
      const res = await api.getProjectById(projectId);
      const isFirstLoad = !projectData;
      setProjectData(res.data);
      if (res.data?.project?.updateFrequencyDays) {
        setFrequencyDays(String(res.data.project.updateFrequencyDays));
      }
      if (isFirstLoad && res.data?.project) {
        const pObj = res.data.project;
        const stageIdx = STAGES_ORDER.findIndex((s) => s.key === pObj.projectStatus);
        if (stageIdx >= 3 || Boolean(pObj.drawingUrl || pObj.cabinDesignUrl)) {
          setDrawingUploadMode('REVISED');
        } else {
          setDrawingUploadMode('STANDARD');
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch project details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const stored = getStoredUser();
    setUser(stored);
    api.getCurrentUser().then(res => {
      if (res?.user) setUser(res.user);
    }).catch(() => {});
    if (projectId) {
      fetchProject();
      api.getCustomers().then(cRes => setCustomersList(cRes?.data || [])).catch(() => {});
    }
  }, [projectId]);

  const handleStatusChange = async (
    newStatus: string,
    trackingData?:
      | string
      | {
          transportMode: 'VRL' | 'INDIVIDUAL_VEHICLE';
          vrlLrNumber?: string;
          trackingNumber?: string;
          vehicleNumber?: string;
          transporterName?: string;
          transporterGstNumber?: string;
          transporterPanNumber?: string;
        },
    productionTimelineDays?: number
  ) => {
    try {
      const res = await api.updateProjectStatus(projectId, newStatus, undefined, trackingData, productionTimelineDays);
      const completedIdx = STAGES_ORDER.findIndex((s) => s.key === newStatus);
      const nextStageLabel =
        newStatus !== 'TESTING' && completedIdx !== -1 && completedIdx + 1 < STAGES_ORDER.length
          ? STAGES_ORDER[completedIdx + 1].label
          : formatProjectStatus(newStatus);
      const completedLabel = formatProjectStatus(newStatus);

      const transportSummary =
        typeof trackingData === 'string'
          ? trackingData
            ? `VRL Tracking No (${trackingData})`
            : ''
          : trackingData?.transportMode === 'INDIVIDUAL_VEHICLE' && trackingData.vehicleNumber
          ? `Individual Vehicle (${trackingData.vehicleNumber}${trackingData.transporterName ? ` - ${trackingData.transporterName}` : ''})`
          : trackingData?.vrlLrNumber || trackingData?.trackingNumber
          ? `VRL Tracking No (${trackingData.vrlLrNumber || trackingData.trackingNumber})`
          : '';

      if (newStatus === 'CUSTOMER_APPROVAL') {
        const days = productionTimelineDays || projectData?.project?.productionTimelineDays || 60;
        toast.success(`Drawing and Cabin Approved (Done)! Stage moved to ${nextStageLabel} & 2 WhatsApp messages dispatched to group (${days} days delivery timeline).`, { duration: 6000 });
      } else if (res && res.groupMessageDispatched) {
        toast.success(
          transportSummary
            ? `${completedLabel} marked Done & moved to ${nextStageLabel}! ${transportSummary} attached and WhatsApp update dispatched.`
            : `${completedLabel} marked Done & moved to ${nextStageLabel}! Automated WhatsApp update dispatched inside group.`
        );
      } else if (res && res.groupMessageError) {
        toast(`${completedLabel} marked Done & moved to ${nextStageLabel}, but WhatsApp note: ${res.groupMessageError}`, { icon: '⚠️' });
      } else {
        toast.success(
          completedLabel !== nextStageLabel
            ? `${completedLabel} marked Done! Stage moved to ${nextStageLabel}.`
            : `${completedLabel} marked Done!`
        );
      }
      if (res && res.bdmNotified) {
        toast.success('1-to-1 Approval notification dispatched to assigned BDM via WhatsApp Bot!');
      }
      await fetchProject();
    } catch (err: any) {
      toast.error(`Failed to update status: ${err.message}`);
    }
  };

  const handleDateChange = async (stageKey: string, type: 'scheduleDate' | 'executedDate', date: string, time?: string) => {
    try {
      const scheduleDate = type === 'scheduleDate' ? date : undefined;
      const executedDate = type === 'executedDate' ? date : undefined;
      const res = await api.updateProjectStageDates(projectId, stageKey, scheduleDate, executedDate, time);
      
      if (stageKey === 'SITE_MEASUREMENT' && scheduleDate) {
        // Confirming Site Visit pop-up only schedules Site Visit & notifies the group.
        // Site Visit stays Active (NOT Done) until Technical Manager (Kishore) approves the QC Report.
        const curStatus = res?.data?.projectStatus || projectData?.project?.projectStatus;
        if (!curStatus || curStatus === 'PAYMENT_RECEIVED') {
          await api.updateProject(projectId, { projectStatus: 'SITE_MEASUREMENT' }).catch(() => {});
        }
        toast.success(
          'Site Visit scheduled & WhatsApp notification sent! Site Visit will be marked Done once Technical Manager (Kishore) approves the QC Report.',
          { duration: 5000 }
        );
      }

      // Auto-advance to next stage if executed date is provided (except SITE_MEASUREMENT which requires Kishore QC approval)
      if (type === 'executedDate' && date && stageKey !== 'SITE_MEASUREMENT') {
        await api.updateProjectStatus(projectId, stageKey, `Auto-advanced after completing ${stageKey}`);
      }

      await fetchProject();
    } catch (err: any) {
      alert(`Failed to update date: ${err.message}`);
    }
  };

  const handleBulkDateChange = async (updates: { stageKey: string, scheduleDate?: string | null, executedDate?: string | null }[]) => {
    try {
      setLoading(true);
      await api.updateProjectStageDatesBulk(projectId, updates);
      await fetchProject();
    } catch (err: any) {
      alert(`Failed to bulk update dates: ${err.message}`);
      setLoading(false);
    }
  };

  const handleSelectDrawingOrCabinFile = (
    slot: 'drawing' | 'cabin',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];

    if (file.size > 50 * 1024 * 1024) {
      toast.error('File size exceeds 50MB limit. Please upload a smaller or compressed file.');
      e.target.value = '';
      return;
    }

    if (slot === 'drawing') {
      setSelectedDrawingFile(file);
    } else {
      setSelectedCabinFile(file);
    }
    e.target.value = '';
  };

  const handleSubmitDrawingAndCabinUpload = async () => {
    if (!selectedDrawingFile && !selectedCabinFile) {
      toast.error('Please select the Elevator Drawing and/or Cabin Design file first.');
      return;
    }

    try {
      setUploadingDrawing(true);
      setUploadProgressPct(5);
      const isRevised = drawingUploadMode === 'REVISED';
      const res = await api.uploadProjectDrawing(
        projectId,
        {
          drawing: selectedDrawingFile,
          cabin: selectedCabinFile,
        },
        (pct) => setUploadProgressPct(pct),
        { isRevised }
      );
      if (res && res.documentSentToGroup) {
        toast.success(
          isRevised
            ? res.documentsSentCount === 2
              ? 'Revised Drawing & Cabin Design (2 files) sent to WhatsApp group — timeline stages unchanged!'
              : res.message || 'Revised document sent to WhatsApp group — timeline stages unchanged!'
            : res.documentsSentCount === 2
            ? 'Both Drawing & Cabin Design files uploaded and automatically dispatched to the WhatsApp group with message!'
            : res.message || 'Drawing & Cabin Design uploaded and automatically sent to the WhatsApp group!'
        );
      } else if (res && res.documentSendError) {
        toast.success(`Files uploaded! (WhatsApp note: ${res.documentSendError})`);
      } else {
        toast.success(res?.message || 'Files uploaded successfully!');
      }
      setSelectedDrawingFile(null);
      setSelectedCabinFile(null);
      await fetchProject();
    } catch (err: any) {
      toast.error(`Failed to upload drawing: ${err.message || 'Server error or network failure'}`);
    } finally {
      setUploadingDrawing(false);
      setUploadProgressPct(0);
    }
  };

  const handleToggleAutomation = async () => {
    try {
      if (projectData?.project?.automationEnabled) {
        await api.pauseWhatsAppAutomation({ projectId });
      } else {
        await api.resumeWhatsAppAutomation({ projectId });
      }
      await fetchProject();
    } catch (err: any) {
      alert(`Error toggling automation: ${err.message}`);
    }
  };

  const handleFrequencyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    setFrequencyDays(val);
    try {
      await api.updateWhatsAppFrequency({ projectId, frequencyDays: Number(val) });
      await fetchProject();
    } catch (err: any) {
      alert(`Error changing frequency: ${err.message}`);
    }
  };

  const handleLinkGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupId.trim()) return;
    try {
      setLinkingGroup(true);
      await api.linkWhatsAppGroup({
        projectId,
        whatsappGroupId: newGroupId.trim(),
      });
      setNewGroupId('');
      await fetchProject();
    } catch (err: any) {
      alert(`Failed to link group: ${err.message}`);
    } finally {
      setLinkingGroup(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyText.trim()) return;
    try {
      setSendingReply(true);
      await api.replyToWhatsApp({
        projectId,
        messageText: replyText.trim(),
      });
      setReplyText('');
      await fetchProject();
    } catch (err: any) {
      alert(`Failed to send reply: ${err.message}`);
    } finally {
      setSendingReply(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNote.trim()) return;
    try {
      setAddingNote(true);
      await api.addProjectNote(projectId, newNote.trim());
      setNewNote('');
      await fetchProject();
    } catch (err: any) {
      alert(`Failed to save note: ${err.message}`);
    } finally {
      setAddingNote(false);
    }
  };

  const handleCreateReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reminderTitle || !reminderDueAt) return;
    try {
      setCreatingReminder(true);
      await api.createReminder({
        title: reminderTitle,
        notes: reminderNotes,
        dueAt: new Date(reminderDueAt).toISOString(),
        relatedProjectId: projectId,
      });
      toast.success('Reminder created for this project!');
      setIsReminderModalOpen(false);
      setReminderTitle('');
      setReminderNotes('');
      setReminderDueAt('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to create reminder');
    } finally {
      setCreatingReminder(false);
    }
  };

  const project = projectData?.project || (projectData?._id ? projectData : null);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 border-4 border-sky-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-xs font-semibold text-slate-500">Loading Alpha Elevators Project...</p>
        </div>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="p-6 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-sm space-y-3">
        <p className="font-bold">{error || 'Project not found'}</p>
        <Link href="/projects" className="text-xs text-sky-600 font-semibold underline">
          &larr; Return to Projects
        </Link>
      </div>
    );
  }

  const { channel, payments = [], messages = [], activities = [] } = projectData?.project ? projectData : { channel: null, payments: [], messages: [], activities: [] };
  const customer = project.customerId || {};
  const paidPercent = Math.round(((project.totalPaid || 0) / project.orderValue) * 100);

  const quotationPage5DeliveryTime = String(
    project.materialDeliveryTime || project.quotationDeliveryTime || ''
  ).trim();

  const resolvedMaterialDeliveryDays = (() => {
    if (quotationPage5DeliveryTime) {
      const m = quotationPage5DeliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i);
      if (m && Number(m[1]) > 0) return Number(m[1]);
      if (/^\d+$/.test(quotationPage5DeliveryTime) && Number(quotationPage5DeliveryTime) > 0) {
        return Number(quotationPage5DeliveryTime);
      }
    }
    if (Number(project.materialDeliveryDays) > 0) return Number(project.materialDeliveryDays);
    if (Number(project.quotationDeliveryDays) > 0) return Number(project.quotationDeliveryDays);
    if (Number(project.productionTimelineDays) > 0) return Number(project.productionTimelineDays);
    if (project.expectedDeliveryDate && (project.orderDate || project.createdAt)) {
      const start = new Date(project.orderDate || project.createdAt).getTime();
      const end = new Date(project.expectedDeliveryDate).getTime();
      const diff = Math.round((end - start) / (1000 * 60 * 60 * 24));
      if (diff > 0 && diff <= 730) return diff;
    }
    return 120;
  })();

  const hasNumericDaysInPage5Text = Boolean(
    quotationPage5DeliveryTime &&
      (/\d+\s*(?:working\s*)?days?/i.test(quotationPage5DeliveryTime) || /^\d+$/.test(quotationPage5DeliveryTime))
  );

  const materialDeliveryStageDates =
    project.stageDates?.MATERIAL_DELIVERY || project.stageDates?.DELIVERY || null;
  const materialDeliveredDate = materialDeliveryStageDates?.executedDate || project.actualDeliveryDate || null;
  const materialScheduledDate = materialDeliveryStageDates?.scheduleDate || project.expectedDeliveryDate || null;
  const formatShortDate = (val?: string | Date | null) => {
    if (!val) return '';
    const d = new Date(val);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  return (
    <div className="space-y-8 animate-fade-in pb-12">
      {/* Navigation back */}
      <div className="flex items-center justify-between">
        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800 transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>Back to Projects Directory</span>
        </Link>
        <div className="flex items-center gap-4">
          <button onClick={() => setIsReminderModalOpen(true)} className="flex items-center gap-2 text-xs font-bold text-amber-600 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 rounded-lg transition-colors border border-amber-200 shadow-sm">
            <Bell className="w-3.5 h-3.5" />
            Set Reminder
          </button>
          <span className="text-xs font-mono text-slate-400">Project Code: {project.projectId}</span>
        </div>
      </div>

      {/* MASTER HEADER (Matching Section 36 specification) */}
      <div className="bg-white rounded-3xl p-6 md:p-8 border border-slate-200 shadow-sm space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-6">
          <div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-extrabold text-sky-600 bg-sky-50 px-2.5 py-1 rounded-lg border border-sky-200">
                {project.projectId}
              </span>
              <h1 className="text-2xl font-black text-slate-900 tracking-tight">{project.projectName}</h1>
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-2">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>{project.siteAddress}</span>
            </p>
            {(project.billingAddress || project.shippingAddress) && (
              <div className="mt-1.5 flex flex-wrap gap-2 text-[11px] text-slate-600">
                {project.billingAddress && (
                  <span className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-0.5">
                    <strong className="text-slate-700">Billing:</strong> {project.billingAddress}
                  </span>
                )}
                {project.shippingAddress && (
                  <span className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-0.5">
                    <strong className="text-slate-700">Shipping:</strong> {project.shippingAddress}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Edit Project Button (Hidden for Logistics & Logistics TL roles) */}
            {!isLogisticsRole && (
              <button
                type="button"
                onClick={() => setIsEditProjectModalOpen(true)}
                className="px-4 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-2xl text-xs font-bold transition-all inline-flex items-center gap-1.5 shadow-2xs cursor-pointer active:scale-95"
                title="Edit project details & specifications"
              >
                <Edit2 className="w-3.5 h-3.5 text-amber-700" />
                <span>Edit Project</span>
              </button>
            )}

            {/* Status Badge */}
            <div className="px-4 py-2 bg-amber-50 text-amber-800 border border-amber-200 rounded-2xl text-xs font-black">
              STATUS: {formatProjectStatus(project.projectStatus)}
            </div>

            {/* Payment Badge */}
            <div className="px-4 py-2 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-2xl text-xs font-black">
              PAYMENT: {paidPercent}% Paid (₹{project.totalPaid?.toLocaleString('en-IN')})
            </div>

            {/* Expected Delivery Date */}
            <div className="px-4 py-2 bg-slate-100 text-slate-700 rounded-2xl text-xs font-bold">
              DELIVERY: {new Date(project.expectedDeliveryDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
            </div>

            {/* Dispatch / Logistics Tracking Badge if available */}
            {project.transportMode === 'INDIVIDUAL_VEHICLE' && (project.vehicleNumber || project.transporterName) ? (
              <div className="px-4 py-2 bg-sky-50 text-sky-900 border border-sky-200 rounded-2xl text-xs font-bold flex flex-wrap items-center gap-x-2 gap-y-0.5 shadow-2xs">
                <Truck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                <span>
                  Vehicle: <strong className="font-mono">{project.vehicleNumber || '-'}</strong>
                </span>
                {project.transporterName && (
                  <span className="text-sky-700 font-semibold">• {project.transporterName}</span>
                )}
                {project.transporterGstNumber && (
                  <span className="text-[10px] bg-white px-1.5 py-0.5 rounded border border-sky-200 font-mono">
                    GST: {project.transporterGstNumber}
                  </span>
                )}
                {project.transporterPanNumber && (
                  <span className="text-[10px] bg-white px-1.5 py-0.5 rounded border border-sky-200 font-mono">
                    PAN: {project.transporterPanNumber}
                  </span>
                )}
              </div>
            ) : (project.vrlLrNumber || project.trackingNumber) ? (
              <div className="px-4 py-2 bg-sky-50 text-sky-800 border border-sky-200 rounded-2xl text-xs font-bold flex items-center gap-1.5 shadow-2xs">
                <Truck className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                <span>VRL: <strong className="font-mono">{project.vrlLrNumber || project.trackingNumber}</strong></span>
              </div>
            ) : null}
          </div>
        </div>

        {/* Customer & Lift Specs Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 text-xs">
          <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block text-[11px]">Elevator Model</span>
            <strong className="text-slate-900 text-sm">{project.liftModel}</strong>
            <span className="text-[10px] text-slate-500 block mt-0.5">{project.liftType}</span>
          </div>

          <div className="bg-indigo-50/70 p-3.5 rounded-2xl border border-indigo-200/80">
            <span className="text-indigo-600 font-semibold flex items-center gap-1 text-[11px]">
              <Layers className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>Number of Floors</span>
            </span>
            <strong className="text-indigo-950 text-base font-black block mt-0.5">
              {project.numberOfFloors || 'G+1'}
            </strong>
            <span className="text-[10px] text-indigo-700/80 block mt-0.5">
              {project.shaftModel ? `Shaft: ${project.shaftModel}` : 'Floor Configuration'}
            </span>
          </div>

          <div className="bg-amber-50/70 p-3.5 rounded-2xl border border-amber-200/80">
            <span className="text-amber-700 font-semibold flex items-center justify-between gap-1 text-[11px]">
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Time of Material Delivery</span>
              </span>
              {(quotationPage5DeliveryTime || Number(project.quotationDeliveryDays) > 0) && (
                <span
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300/70 shrink-0"
                  title={project.quotationOfferNo ? `Quotation ${project.quotationOfferNo} — Page 5` : 'From Quotation Page 5'}
                >
                  Quotation Pg 5
                </span>
              )}
            </span>
            <strong className="text-amber-950 text-base font-black block mt-0.5 leading-snug">
              {quotationPage5DeliveryTime && !hasNumericDaysInPage5Text
                ? quotationPage5DeliveryTime
                : `${resolvedMaterialDeliveryDays} Days`}
            </strong>
            <span
              className="text-[10px] text-amber-900/85 block mt-0.5 leading-snug line-clamp-2"
              title={quotationPage5DeliveryTime || undefined}
            >
              {quotationPage5DeliveryTime
                ? quotationPage5DeliveryTime
                : materialDeliveredDate
                ? `Delivered: ${formatShortDate(materialDeliveredDate)}`
                : materialScheduledDate
                ? `Target: ${formatShortDate(materialScheduledDate)}`
                : 'Post confirmation on drawings & finishes'}
            </span>
          </div>

          <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block text-[11px]">Total Contract Value</span>
            <strong className="text-slate-900 text-sm">₹{project.orderValue?.toLocaleString('en-IN')}</strong>
            <span className="text-[10px] text-emerald-600 font-semibold block mt-0.5">
              Collected: ₹{(project.totalPaid || 0).toLocaleString('en-IN')} ({payments.length} {payments.length === 1 ? 'Payment' : 'Payments'})
            </span>
            <ProjectPricingBreakdown project={project} variant="compact" className="mt-1.5" />
          </div>

          <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block text-[11px]">Primary Customer</span>
            <strong className="text-slate-900 text-sm">{customer.fullName || 'Client'}</strong>
            <span className="text-[10px] text-slate-500 block mt-0.5">{customer.phoneNumber}</span>
          </div>

          {!isLogisticsRole && (
            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80">
              <span className="text-slate-400 block text-[11px]">Project Executive</span>
              <div className="flex items-center justify-between mt-0.5">
                <strong className="text-slate-900 text-sm truncate mr-1">{project.projectExecutive || 'Not Assigned'}</strong>
                <button
                  type="button"
                  onClick={() => setIsEditProjectModalOpen(true)}
                  className="text-[10px] text-sky-600 hover:text-sky-800 font-bold underline shrink-0 cursor-pointer"
                  title="Edit Project Executive"
                >
                  Edit
                </button>
              </div>
              <span className="text-[10px] text-slate-500 block">Execution Lead</span>
            </div>
          )}

          {!isLogisticsRole && (
            <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200/80">
              <span className="text-slate-400 block text-[11px]">WhatsApp Opt-In</span>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span
                  className={`w-2 h-2 rounded-full ${customer.whatsappOptIn ? 'bg-emerald-500' : 'bg-rose-500'}`}
                ></span>
                <strong className={customer.whatsappOptIn ? 'text-emerald-700' : 'text-rose-700'}>
                  {customer.whatsappOptIn ? 'Opt-In Enabled' : 'Opt-In Disabled'}
                </strong>
              </div>
              <span className="text-[10px] text-slate-400 block">Via Project Confirmation</span>
            </div>
          )}
        </div>
      </div>

      {/* SECTION 21: VISUAL PROJECT TIMELINE (Hidden for Accountant) */}
      {!isAccountant && (
        <Timeline 
          currentStatus={project.projectStatus} 
          onStatusChange={handleStatusChange} 
          isEditable={true} 
          stageDates={project.stageDates}
          onDateChange={handleDateChange}
          onBulkDateChange={handleBulkDateChange}
          currentUserRole={user?.role}
          customerCity={customer?.city}
          projectId={project._id}
          projectName={project.projectName}
          projectCode={project.projectId}
          customerName={customer?.fullName}
          customerPhone={customer?.phone}
          whatsappGroupName={project.whatsappGroupName || project.whatsapp?.groupName}
          vrlLrNumber={project.vrlLrNumber || project.trackingNumber}
          transportMode={project.transportMode}
          vehicleNumber={project.vehicleNumber}
          transporterName={project.transporterName}
          transporterGstNumber={project.transporterGstNumber}
          transporterPanNumber={project.transporterPanNumber}
          productionTimelineDays={resolvedMaterialDeliveryDays}
          orderValue={project.orderValue}
          totalPaid={project.totalPaid}
          advancePercentage={project.advancePercentage}
          productionPaymentPercent={project.productionPaymentPercent}
          advanceAmount={project.advanceAmount}
          onHandoverDateChanged={async () => {
            await fetchProject(false);
          }}
          initiallyOpenInstallation={
            user?.role === 'TECHNICAL_LEAD' ||
            user?.role === 'TECHNICAL_MANAGER' ||
            user?.role === 'LOGISTICS_TL' ||
            user?.role === 'SITE_INSPECTOR'
          }
        />
      )}

      {/* TIMELINE AFTER SECTIONS (Hidden for Bilal & Logistics TL roles):
          - Drawing and Cabin Design
          - WhatsApp Group Communication
          - Payment Schedule & Collection
          - Generated Receipts
          - Customer & Site Notes
          - Project Activity History
      */}
      {!isLogisticsRole && (
        <>
          {/* BDM APPROVAL ALERT (Drawing and Cabin Design Approval) */}
          {!isAccountant && project.projectStatus === 'CUSTOMER_APPROVAL' && (
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200/90 rounded-3xl p-5 md:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm mt-0.5">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 border border-amber-300">
                  Action Required
                </span>
                <h3 className="text-sm font-extrabold text-amber-950">
                  Drawing and Cabin Design Approval Active
                </h3>
              </div>
              <p className="text-xs text-amber-900">
                Assigned BDM: <strong>{project.bdmId?.name || customer?.bdmId?.name || 'BDM'}</strong>{' '}
                {project.bdmPhone || customer?.bdmPhone ? (
                  <span className="font-mono text-emerald-800 font-bold bg-white/70 px-1.5 py-0.5 rounded border border-amber-200">
                    +{String(project.bdmPhone || customer?.bdmPhone).replace(/\D/g, '')}
                  </span>
                ) : (
                  <span className="text-rose-600 font-medium">(No WhatsApp number assigned)</span>
                )}
              </p>
              <p className="text-[11px] text-amber-800/80 leading-relaxed">
                Timeline: <strong>{project.productionTimelineDays || 60} days</strong> from production payment to delivery. 
                {project.productionPaymentReminderStopped ? (
                  <span className="text-emerald-700 font-semibold ml-1.5">✓ Production payment received. Reminders concluded.</span>
                ) : project.productionPaymentReminderNextDueAt ? (
                  <span className="text-amber-800 font-medium ml-1.5">⏱ Production payment odd-day reminder due {new Date(project.productionPaymentReminderNextDueAt).toLocaleDateString()}.</span>
                ) : project.productionPaymentReminderScheduledAt ? (
                  <span className="text-amber-800 font-medium ml-1.5">⏱ Production payment odd-day reminder scheduled for {new Date(project.productionPaymentReminderScheduledAt).toLocaleDateString()}.</span>
                ) : null}
                {project.readinessPaymentReminderStopped ? (
                  <span className="text-emerald-700 font-semibold ml-1.5">✓ Readiness payment received. Moved to Dispatch.</span>
                ) : project.readinessPaymentReminderNextDueAt ? (
                  <span className="text-blue-800 font-medium ml-1.5">⏱ Readiness payment odd-day reminder due {new Date(project.readinessPaymentReminderNextDueAt).toLocaleDateString()}.</span>
                ) : null}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={async () => {
                const input = prompt(
                  'Enter Number of Days from Production Payment to Material Delivery:',
                  String(project.productionTimelineDays || 60)
                );
                if (input === null) return;
                const parsedDays = parseInt(input, 10);
                const finalDays = !isNaN(parsedDays) && parsedDays > 0 ? parsedDays : 60;
                try {
                  toast.loading('Sending Drawing & Cabin Approval WhatsApp messages to group...', { id: 'drawing-group-btn' });
                  const res = await api.triggerDrawingAndCabinApproved(projectId, finalDays);
                  toast.success(
                    res?.message || `WhatsApp messages dispatched to group (${finalDays} days timeline) and follow-up scheduled for 2 days!`,
                    { id: 'drawing-group-btn', duration: 6000 }
                  );
                  await fetchProject();
                } catch (err: any) {
                  toast.error(err.message || 'Failed to dispatch drawing approval messages', { id: 'drawing-group-btn' });
                }
              }}
              className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 flex items-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Resend Group Approval Messages ({project.productionTimelineDays || 60}d)</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  toast.loading('Sending 1:1 WhatsApp approval request to BDM via WhatsApp Bot...', { id: 'bdm-notify-btn' });
                  const res = await api.notifyBdmApproval(projectId);
                  toast.success(res?.message || '1:1 WhatsApp approval request sent to BDM via WhatsApp Bot!', { id: 'bdm-notify-btn' });
                } catch (err: any) {
                  toast.error(err.message || 'Failed to dispatch BDM approval message via WhatsApp Bot', { id: 'bdm-notify-btn' });
                }
              }}
              className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 flex items-center gap-2 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Send BDM Approval Alert (1:1 Bot)</span>
            </button>
          </div>
        </div>
      )}

      {/* DRAWING & CABIN DESIGN UPLOAD CONTAINER (Visible if passed SITE_MEASUREMENT and user is not BDM or Accountant) */}
      {!isAccountant && user?.role !== 'BDM' && STAGES_ORDER.findIndex(s => s.key === project.projectStatus) >= 2 && (
        <div className="bg-white rounded-3xl p-6 md:p-8 border border-slate-200 shadow-sm space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-2xl bg-sky-100 text-sky-600 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-slate-900">Drawing and Cabin Design</h3>
                <p className="text-xs text-slate-500">
                  Upload Drawing &amp; Cabin Design (1 or both files) — auto-dispatches both documents with approval message to the WhatsApp group
                </p>
              </div>
            </div>
            {(project.drawingUrl || project.cabinDesignUrl) && (
              <div className="flex items-center gap-2 flex-wrap">
                {project.drawingUrl && (
                  <a
                    href={resolveUploadUrl(project.drawingUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
                    title={project.drawingOriginalName || 'View Drawing'}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>View Drawing</span>
                  </a>
                )}
                {project.cabinDesignUrl && (
                  <a
                    href={resolveUploadUrl(project.cabinDesignUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm"
                    title={project.cabinDesignOriginalName || 'View Cabin Design'}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>View Cabin Design</span>
                  </a>
                )}
              </div>
            )}
          </div>

          {(project.drawingUrl || project.cabinDesignUrl) && (
            <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5 text-emerald-900 font-bold">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="font-extrabold text-emerald-950">
                    {project.drawingUrl && project.cabinDesignUrl
                      ? 'Both Drawing & Cabin Design Uploaded'
                      : project.drawingUrl
                      ? 'Elevator Drawing Uploaded'
                      : 'Cabin Design Uploaded'}
                  </div>
                  <div className="text-[11px] font-medium text-emerald-700 flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                    {project.drawingOriginalName && <span>Drawing: {project.drawingOriginalName}</span>}
                    {project.cabinDesignOriginalName && <span>Cabin: {project.cabinDesignOriginalName}</span>}
                  </div>
                </div>
              </div>
              <span className="text-[11px] font-semibold text-emerald-700 bg-white/80 px-2.5 py-1 rounded-lg border border-emerald-200">
                Select new file(s) below to re-upload &amp; resend to group
              </span>
            </div>
          )}

          {/* Upload Mode Selector: Standard vs Revised (No Timeline Change) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={uploadingDrawing}
              onClick={() => setDrawingUploadMode('STANDARD')}
              className={`p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                drawingUploadMode === 'STANDARD'
                  ? 'border-sky-500 bg-sky-50/70 shadow-xs'
                  : 'border-slate-200 bg-slate-50/60 hover:bg-slate-100/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-extrabold ${drawingUploadMode === 'STANDARD' ? 'text-sky-900' : 'text-slate-800'}`}>
                  Standard Drawing &amp; Cabin Upload
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                  drawingUploadMode === 'STANDARD' ? 'bg-sky-600 text-white' : 'bg-slate-200 text-slate-600'
                }`}>
                  Advances Stage
                </span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1">
                Completes Drawing &amp; Cabin stage, moves to Approval, and sends the standard approval message.
              </p>
            </button>

            <button
              type="button"
              disabled={uploadingDrawing}
              onClick={() => setDrawingUploadMode('REVISED')}
              className={`p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer ${
                drawingUploadMode === 'REVISED'
                  ? 'border-amber-500 bg-amber-50/80 shadow-xs'
                  : 'border-slate-200 bg-slate-50/60 hover:bg-slate-100/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-extrabold ${drawingUploadMode === 'REVISED' ? 'text-amber-950' : 'text-slate-800'}`}>
                  Revised Drawing &amp; Cabin Upload
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                  drawingUploadMode === 'REVISED' ? 'bg-amber-600 text-white' : 'bg-slate-200 text-slate-600'
                }`}>
                  No Stage Change
                </span>
              </div>
              <p className="text-[11px] text-slate-600 mt-1">
                Sends revised document(s) with a revised-relevant message only — does NOT change timeline stages or mention production payment terms.
              </p>
            </button>
          </div>

          {drawingUploadMode === 'REVISED' && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-950 space-y-1">
              <div className="font-extrabold flex items-center gap-1.5">
                <span>Revised Upload Mode Active — Timeline Stages Protected</span>
              </div>
              <p className="text-[11px] text-amber-800 leading-relaxed">
                Uploading in this mode will <strong>NOT modify your current stage or any timeline dates</strong>. WhatsApp group message will read:{' '}
                <em>
                  &ldquo;Please find attached the revised{' '}
                  {selectedDrawingFile && selectedCabinFile
                    ? 'elevator drawing and cabin design'
                    : selectedCabinFile && !selectedDrawingFile
                    ? 'cabin design'
                    : 'elevator drawing'}{' '}
                  for your review and confirmation. Kindly review the updated{' '}
                  {selectedDrawingFile && selectedCabinFile ? 'documents' : 'document'} and share your confirmation in this group.&rdquo;
                </em>
              </p>
            </div>
          )}

          {/* Dual File Pickers: 1. Drawing File + 2. Cabin Design File */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Slot 1: Elevator Drawing */}
            <div
              className={`p-5 rounded-2xl border-2 border-dashed transition-colors ${
                selectedDrawingFile
                  ? 'bg-sky-50/70 border-sky-400'
                  : 'bg-slate-50 border-slate-300 hover:bg-slate-100/80'
              }`}
            >
              <input
                type="file"
                id="drawingUpload"
                className="hidden"
                onChange={(e) => handleSelectDrawingOrCabinFile('drawing', e)}
                accept=".pdf,.jpg,.jpeg,.png,.dwg"
                disabled={uploadingDrawing}
              />
              <div className="flex items-start justify-between gap-2 mb-3">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-sky-700 bg-sky-100 px-2 py-0.5 rounded-md">
                    File 1 • Elevator Drawing
                  </span>
                  <p className="text-[11px] text-slate-500 mt-1">PDF, JPG, PNG, or DWG (up to 50MB)</p>
                </div>
                {selectedDrawingFile && !uploadingDrawing && (
                  <button
                    type="button"
                    onClick={() => setSelectedDrawingFile(null)}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-800 px-2 py-0.5 rounded-lg hover:bg-rose-50 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>

              {selectedDrawingFile ? (
                <div className="bg-white rounded-xl p-3 border border-sky-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-sky-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate" title={selectedDrawingFile.name}>
                        {selectedDrawingFile.name}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {(selectedDrawingFile.size / (1024 * 1024)).toFixed(2)} MB
                      </div>
                    </div>
                  </div>
                  <label
                    htmlFor="drawingUpload"
                    className="text-[11px] font-bold text-sky-700 hover:underline cursor-pointer shrink-0"
                  >
                    Change
                  </label>
                </div>
              ) : (
                <label
                  htmlFor="drawingUpload"
                  className={`cursor-pointer flex flex-col items-center justify-center py-4 text-center gap-1.5 ${
                    uploadingDrawing ? 'opacity-50 pointer-events-none' : ''
                  }`}
                >
                  <Upload className="w-5 h-5 text-sky-600" />
                  <span className="text-xs font-bold text-slate-800">Choose Elevator Drawing File</span>
                </label>
              )}
            </div>

            {/* Slot 2: Cabin Design */}
            <div
              className={`p-5 rounded-2xl border-2 border-dashed transition-colors ${
                selectedCabinFile
                  ? 'bg-teal-50/70 border-teal-400'
                  : 'bg-slate-50 border-slate-300 hover:bg-slate-100/80'
              }`}
            >
              <input
                type="file"
                id="cabinUpload"
                className="hidden"
                onChange={(e) => handleSelectDrawingOrCabinFile('cabin', e)}
                accept=".pdf,.jpg,.jpeg,.png,.dwg"
                disabled={uploadingDrawing}
              />
              <div className="flex items-start justify-between gap-2 mb-3">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-teal-700 bg-teal-100 px-2 py-0.5 rounded-md">
                    File 2 • Cabin Design
                  </span>
                  <p className="text-[11px] text-slate-500 mt-1">PDF, JPG, PNG, or DWG (up to 50MB)</p>
                </div>
                {selectedCabinFile && !uploadingDrawing && (
                  <button
                    type="button"
                    onClick={() => setSelectedCabinFile(null)}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-800 px-2 py-0.5 rounded-lg hover:bg-rose-50 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>

              {selectedCabinFile ? (
                <div className="bg-white rounded-xl p-3 border border-teal-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-teal-600 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate" title={selectedCabinFile.name}>
                        {selectedCabinFile.name}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {(selectedCabinFile.size / (1024 * 1024)).toFixed(2)} MB
                      </div>
                    </div>
                  </div>
                  <label
                    htmlFor="cabinUpload"
                    className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer shrink-0"
                  >
                    Change
                  </label>
                </div>
              ) : (
                <label
                  htmlFor="cabinUpload"
                  className={`cursor-pointer flex flex-col items-center justify-center py-4 text-center gap-1.5 ${
                    uploadingDrawing ? 'opacity-50 pointer-events-none' : ''
                  }`}
                >
                  <Upload className="w-5 h-5 text-teal-600" />
                  <span className="text-xs font-bold text-slate-800">Choose Cabin Design File</span>
                </label>
              )}
            </div>
          </div>

          {/* Progress Bar + Action Button */}
          {uploadingDrawing && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold text-sky-800">
                <span>Uploading files &amp; dispatching to WhatsApp group...</span>
                <span>{uploadProgressPct}%</span>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-500 to-emerald-500 transition-all duration-300"
                  style={{ width: `${uploadProgressPct}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-slate-500">
              {drawingUploadMode === 'REVISED'
                ? selectedDrawingFile && selectedCabinFile
                  ? 'Ready to send both revised Drawing & Cabin Design files to the WhatsApp group (no timeline or stage changes).'
                  : selectedDrawingFile || selectedCabinFile
                  ? 'Ready to send the selected revised file to the WhatsApp group (or attach the second revised file too).'
                  : 'Select Revised Drawing, Revised Cabin Design, or both files to send to the WhatsApp group without affecting timeline stages.'
                : selectedDrawingFile && selectedCabinFile
                ? 'Ready to upload both Drawing & Cabin Design and auto-send both documents with message to the WhatsApp group.'
                : selectedDrawingFile || selectedCabinFile
                ? 'You can also attach the second file, or upload the selected file now.'
                : 'Select Drawing, Cabin Design, or both files to upload & auto-dispatch to the customer WhatsApp group.'}
            </p>
            <button
              type="button"
              disabled={uploadingDrawing || (!selectedDrawingFile && !selectedCabinFile)}
              onClick={handleSubmitDrawingAndCabinUpload}
              className={`px-5 py-2.5 disabled:from-slate-300 disabled:to-slate-300 text-white rounded-xl text-xs font-extrabold transition-all shadow-md active:scale-95 flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shrink-0 ${
                drawingUploadMode === 'REVISED'
                  ? 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700'
                  : 'bg-gradient-to-r from-sky-600 to-emerald-600 hover:from-sky-700 hover:to-emerald-700'
              }`}
            >
              {uploadingDrawing ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Uploading &amp; Sending ({uploadProgressPct}%)...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {drawingUploadMode === 'REVISED'
                      ? selectedDrawingFile && selectedCabinFile
                        ? 'Upload Both Revised Files & Send to Group'
                        : 'Upload Revised File & Send to Group'
                      : selectedDrawingFile && selectedCabinFile
                      ? 'Upload Both Files & Send to WhatsApp Group'
                      : 'Upload & Send to WhatsApp Group'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* SECTION 36 & 8: WHATSAPP COMMUNICATION CARD (Hidden for Accountant, BDM & Logistics) */}
      {!isAccountant && user?.role !== 'BDM' && user?.role !== 'LOGISTICS' && (
        <WhatsAppGroupCard
          project={project}
          customer={customer}
          onRefresh={fetchProject}
        />
      )}

      {/* SECTION 7: PAYMENT MANAGEMENT & PROGRESS */}
      {user?.role !== 'BDM' && (() => {
        const chronologicalPayments = [...payments].sort(
          (a: any, b: any) =>
            new Date(a.paymentDate || a.createdAt || 0).getTime() -
            new Date(b.paymentDate || b.createdAt || 0).getTime()
        );
        const paymentNumberMap = new Map<string, number>();
        chronologicalPayments.forEach((p: any, idx: number) => {
          if (p?._id) paymentNumberMap.set(String(p._id), idx + 1);
        });
        const getPaymentLabel = (p: any, fallbackIdx?: number) => {
          const noteMatch = String(p?.notes || '').match(/^\[(Payment\s*\d+)\]/i);
          if (noteMatch) return noteMatch[1];
          if (/^payment\s*\d+/i.test(String(p?.paymentType || ''))) {
            return p.paymentType;
          }
          const num = (p?._id && paymentNumberMap.get(String(p._id))) || (fallbackIdx !== undefined ? fallbackIdx + 1 : 1);
          return `Payment ${num}`;
        };
        const nextPaymentNum = chronologicalPayments.length + 1;

        return (
      <React.Fragment>
      <div className="bg-white rounded-3xl p-6 md:p-8 border border-slate-200 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-sky-600 text-white flex items-center justify-center shadow-sm">
              <IndianRupee className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Payment Collection</h3>
              <p className="text-xs text-slate-500">
                Record customer payments and track collection progress
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            {/* CRM / Admin / Manager: Request payment from Accountant */}
            {(isCrm || user?.role === 'ADMIN' || user?.role === 'MANAGER') && (
              <button
                onClick={() => setIsRequestPaymentModalOpen(true)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm active:scale-95 ${
                  project.paymentRequest?.status === 'REQUESTED'
                    ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300'
                    : 'bg-sky-600 hover:bg-sky-700 text-white'
                }`}
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {project.paymentRequest?.status === 'REQUESTED'
                    ? 'Update Collection Request'
                    : 'Request Payment from Accountant'}
                </span>
              </button>
            )}

            {/* Record Payment Button (Payment 1, Payment 2, ... shown inside the modal) */}
            <button
              onClick={() => setIsPaymentModalOpen(true)}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-1.5 active:scale-95 cursor-pointer"
              title="Click to record customer payment"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Record Payment</span>
            </button>
          </div>
        </div>

        {/* Active CRM Request Notification Banner */}
        {project.paymentRequest?.status === 'REQUESTED' && (
          <div className="bg-gradient-to-r from-amber-50 via-orange-50/60 to-amber-100/50 border border-amber-200 rounded-2xl p-4.5 flex flex-col md:flex-row md:items-center justify-between gap-4 text-amber-950 shadow-sm animate-fade-in">
            <div className="flex items-start md:items-center gap-3.5">
              <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm">
                <Bell className="w-5 h-5 animate-bounce" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-amber-200/90 text-amber-900 border border-amber-300">
                    CRM Payment Request
                  </span>
                  <span className="text-xs font-extrabold text-amber-900 font-mono">
                    ₹{(project.paymentRequest.requestedAmount || 0).toLocaleString('en-IN')}
                  </span>
                </div>
                <p className="text-xs text-amber-800">
                  Requested by <strong className="font-bold text-amber-950">{project.paymentRequest.requestedBy || 'CRM'}</strong>
                  {project.paymentRequest.requestedAt && (
                    <span> on {new Date(project.paymentRequest.requestedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                  )}
                </p>
                {project.paymentRequest.notes && (
                  <p className="text-[11px] text-amber-900 bg-white/80 px-3 py-1 rounded-xl border border-amber-200/60 italic mt-1">
                    &ldquo;{project.paymentRequest.notes}&rdquo;
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isAccountant ? (
                <button
                  onClick={() => setIsPaymentModalOpen(true)}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold transition-all shadow-md flex items-center gap-1.5 active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                  <span>Record Payment</span>
                </button>
              ) : (isCrm || user?.role === 'ADMIN' || user?.role === 'MANAGER') ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setIsRequestPaymentModalOpen(true)}
                    className="px-3 py-1.5 bg-amber-200/80 hover:bg-amber-200 text-amber-900 rounded-xl text-xs font-bold transition-all border border-amber-300"
                  >
                    Modify
                  </button>
                  <button
                    onClick={handleCancelPaymentRequest}
                    disabled={requestLoading}
                    className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-bold transition-all border border-rose-200"
                  >
                    {requestLoading ? 'Cancelling...' : 'Cancel Request'}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* Visual Payment Progress Bar */}
        <div className="space-y-2 pt-1">
          <ProjectPricingBreakdown project={project} variant="card" />
          <div className="flex justify-between text-xs font-semibold">
            <span className="text-slate-600">Total Collected: ₹{project.totalPaid?.toLocaleString('en-IN')}</span>
            <span className="text-rose-600">Remaining Balance: ₹{project.balanceAmount?.toLocaleString('en-IN')}</span>
          </div>
          <div className="w-full bg-slate-100 h-3 rounded-full overflow-hidden border border-slate-200">
            <div
              className="bg-emerald-500 h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, paidPercent)}%` }}
            />
          </div>
        </div>

        {/* Payments Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-400 uppercase text-[10px]">
                <th className="pb-2.5 font-bold">Date</th>
                <th className="pb-2.5 font-bold">Payment Entry</th>
                <th className="pb-2.5 font-bold">Method</th>
                <th className="pb-2.5 font-bold">Reference</th>
                <th className="pb-2.5 font-bold">Amount Paid</th>
                <th className="pb-2.5 font-bold">Status</th>
                <th className="pb-2.5 font-bold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {chronologicalPayments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-400">
                    No payment records found. Click &quot;Record Payment&quot; above to record a payment.
                  </td>
                </tr>
              ) : (
                chronologicalPayments.map((p: any, idx: number) => (
                  <tr key={p._id} className="text-slate-700 hover:bg-slate-50/50 transition-colors">
                    <td className="py-3 font-medium">
                      {new Date(p.paymentDate).toLocaleDateString('en-GB')}
                    </td>
                    <td className="py-3 font-extrabold text-slate-900">{getPaymentLabel(p, idx)}</td>
                    <td className="py-3">{p.paymentMethod}</td>
                    <td className="py-3 font-mono text-[11px] text-slate-500">{p.transactionReference}</td>
                    <td className="py-3 font-bold text-emerald-700">₹{p.amountPaid?.toLocaleString('en-IN')}</td>
                    <td className="py-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        p.paymentStatus === 'SUCCESS'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : p.paymentStatus === 'FAILED'
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}>
                        {p.paymentStatus}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => {
                            setSelectedPaymentToEdit({ ...p, paymentType: getPaymentLabel(p, idx) });
                            setIsEditPaymentModalOpen(true);
                          }}
                          className="px-2.5 py-1 bg-white hover:bg-amber-50 hover:text-amber-700 text-slate-700 rounded-lg text-xs font-bold transition-all flex items-center gap-1 border border-slate-200 shadow-sm"
                          title="Edit recorded amount and payment details"
                        >
                          <Edit2 className="w-3 h-3 text-amber-600" />
                          <span>Edit</span>
                        </button>
                        <Link
                          href={`/projects/${projectId}/invoice/${p._id}`}
                          className="p-1 hover:bg-sky-50 hover:text-sky-600 text-slate-400 rounded-lg transition-colors border border-transparent hover:border-sky-200"
                          title="View Receipt"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SECTION 8: RECEIPTS VIEW */}
      <div className="bg-white rounded-3xl p-6 md:p-8 border border-slate-200 shadow-sm space-y-6">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Generated Receipts</h3>
              <p className="text-xs text-slate-500">View and print invoices for all recorded payments</p>
            </div>
          </div>
        </div>

        {chronologicalPayments.length === 0 ? (
          <div className="text-center p-6 text-slate-400 text-xs">No receipts generated yet.</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {chronologicalPayments.map((p: any, idx: number) => (
              <div key={`receipt-${p._id}`} className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col justify-between hover:shadow-md transition-all">
                <div className="mb-4">
                  <div className="flex justify-between items-start mb-2">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{getPaymentLabel(p, idx)}</span>
                    <span className="text-xs font-bold text-slate-800">{new Date(p.paymentDate).toLocaleDateString('en-GB')}</span>
                  </div>
                  <h4 className="text-lg font-black text-emerald-600">₹{p.amountPaid?.toLocaleString('en-IN')}</h4>
                  <p className="text-[11px] text-slate-500 mt-1 font-mono">Ref: {p.transactionReference}</p>
                  <div className="flex items-center justify-between mt-1">
                    <p className="text-[11px] text-slate-500 font-mono">Receipt: {p.receiptNumber || 'N/A'}</p>
                    {p.receiptUrl && (
                      <a
                        href={`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000'}${p.receiptUrl}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[10px] text-sky-600 hover:text-sky-800 font-bold flex items-center gap-0.5"
                      >
                        <ExternalLink className="w-2.5 h-2.5" />
                        <span>PDF</span>
                      </a>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setSelectedPaymentToEdit({ ...p, paymentType: getPaymentLabel(p, idx) });
                        setIsEditPaymentModalOpen(true);
                      }}
                      className="py-2 px-3 bg-white border border-slate-300 hover:border-amber-500 hover:text-amber-600 rounded-xl text-xs font-bold text-slate-700 transition-colors flex items-center justify-center gap-1 shadow-sm"
                      title="Edit payment amount"
                    >
                      <Edit2 className="w-3.5 h-3.5 text-amber-600" />
                      <span>Edit</span>
                    </button>
                    <Link
                      href={`/projects/${projectId}/invoice/${p._id}`}
                      className="flex-1 py-2 bg-white border border-slate-300 hover:border-sky-500 hover:text-sky-600 rounded-xl text-xs font-bold text-slate-700 transition-colors flex items-center justify-center gap-2 shadow-sm"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>View Receipt</span>
                    </Link>
                  </div>
                  <button
                    onClick={() => handleSendReceiptToGroup(p._id)}
                    disabled={sendingReceiptId === p._id}
                    className="w-full py-2 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50"
                    title="Send official receipt document directly to WhatsApp Group"
                  >
                    <Send className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{sendingReceiptId === p._id ? 'Dispatching to Group...' : 'Send Receipt to WhatsApp Group'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </React.Fragment>
        );
      })()}

      {/* SECTION 22: PROJECT ACTIVITY LOG & NOTES (Hidden for Accountant & BDM) */}
      {!isAccountant && user?.role !== 'BDM' && (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Customer Notes */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
            <FileText className="w-4 h-4 text-sky-600" />
            <span>Customer & Site Notes</span>
          </h3>

          <form onSubmit={handleAddNote} className="space-y-2">
            <textarea
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              placeholder="Add internal engineer/CRM memo..."
              rows={2}
              className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingNote || !newNote.trim()}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition-all disabled:opacity-50"
            >
              {addingNote ? 'Saving...' : 'Add Note'}
            </button>
          </form>

          {project.notes && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700">
              <strong className="block text-[11px] text-slate-500 mb-1">Project Note:</strong>
              {project.notes}
            </div>
          )}
        </div>

        {/* Activity Log */}
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
            <Clock className="w-4 h-4 text-emerald-600" />
            <span>Project Activity History ({activities.length})</span>
          </h3>

          <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
            {activities.map((act: any) => (
              <div key={act._id} className="p-2.5 bg-slate-50 rounded-xl border border-slate-200/80 text-xs space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span className="font-bold text-slate-700">{act.type}</span>
                  <span>{new Date(act.createdAt).toLocaleString('en-GB')}</span>
                </div>
                <p className="text-slate-800 text-[11px] leading-relaxed">{act.description}</p>
                <div className="text-[10px] text-slate-400">By {act.userName || 'System'}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}
      </>
      )}

      {/* Modals */}
      {isSendModalOpen && (
        <SendUpdateModal
          isOpen={isSendModalOpen}
          onClose={() => setIsSendModalOpen(false)}
          project={project}
          onSuccess={fetchProject}
        />
      )}

      {isPostponeModalOpen && (
        <PostponeModal
          isOpen={isPostponeModalOpen}
          onClose={() => setIsPostponeModalOpen(false)}
          project={project}
          onSuccess={fetchProject}
        />
      )}

      {isPaymentModalOpen && (
        <RecordPaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          project={project}
          existingPayments={payments}
          onSuccess={() => {
            fetchProject();
          }}
        />
      )}

      {isEditPaymentModalOpen && selectedPaymentToEdit && (
        <EditPaymentModal
          isOpen={isEditPaymentModalOpen}
          onClose={() => {
            setIsEditPaymentModalOpen(false);
            setSelectedPaymentToEdit(null);
          }}
          payment={selectedPaymentToEdit}
          project={project}
          onSuccess={() => {
            fetchProject();
          }}
        />
      )}

      {isEditScheduleModalOpen && (
        <EditScheduleModal
          isOpen={isEditScheduleModalOpen}
          onClose={() => setIsEditScheduleModalOpen(false)}
          project={project}
          onSuccess={() => {
            fetchProject();
          }}
        />
      )}

      {/* SET REMINDER MODAL */}
      {isReminderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-3xl p-6 md:p-8 w-full max-w-md shadow-2xl animate-in fade-in zoom-in duration-200">
            <h3 className="text-xl font-black text-slate-900 mb-6 flex items-center gap-2">
              <Bell className="w-6 h-6 text-amber-500" />
              Set Project Reminder
            </h3>
            
            <form onSubmit={handleCreateReminder} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                  Reminder Title *
                </label>
                <input 
                  type="text" 
                  required
                  value={reminderTitle}
                  onChange={(e) => setReminderTitle(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-amber-500 focus:ring-2 focus:ring-amber-200 outline-none transition-all font-medium text-slate-900"
                  placeholder="e.g. Call client for dispatch approval"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                  Date & Time *
                </label>
                <input 
                  type="datetime-local" 
                  required
                  value={reminderDueAt}
                  onChange={(e) => setReminderDueAt(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-amber-500 focus:ring-2 focus:ring-amber-200 outline-none transition-all font-medium text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                  Notes (Optional)
                </label>
                <textarea 
                  value={reminderNotes}
                  onChange={(e) => setReminderNotes(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 focus:border-amber-500 focus:ring-2 focus:ring-amber-200 outline-none transition-all font-medium text-slate-900 resize-none h-24"
                  placeholder="Additional context for this reminder..."
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setIsReminderModalOpen(false)}
                  className="px-5 py-2.5 rounded-xl font-bold text-slate-600 hover:bg-slate-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingReminder}
                  className="px-5 py-2.5 rounded-xl font-bold text-white bg-slate-900 hover:bg-slate-800 transition-colors disabled:opacity-50"
                >
                  {creatingReminder ? 'Saving...' : 'Save Reminder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CRM Request Payment from Accountant Modal */}
      <RequestPaymentModal
        isOpen={isRequestPaymentModalOpen}
        onClose={() => setIsRequestPaymentModalOpen(false)}
        project={project}
        existingPaymentsCount={payments.length}
        onSuccess={fetchProject}
      />

      {/* Edit Project Modal */}
      {project && (
        <EditProjectModal
          isOpen={isEditProjectModalOpen}
          onClose={() => setIsEditProjectModalOpen(false)}
          project={project}
          customers={customersList.length > 0 ? customersList : (customer ? [customer] : [])}
          onProjectUpdated={() => fetchProject()}
          currentUser={user}
        />
      )}
    </div>
  );
}
