'use client';

import React from 'react';
import {
  CheckCircle2,
  Circle,
  Clock,
  ArrowRight,
  PackageCheck,
  Truck,
  Wrench,
  CheckCheck,
  Sparkles,
  ClipboardCheck,
  AlertTriangle,
  X,
  Send,
  MessageSquare,
} from 'lucide-react';

import InstallationProgrammeTable from './InstallationProgrammeTable';

export const STAGES_ORDER = [
  { key: 'PAYMENT_RECEIVED', label: 'Advance Payment Received', icon: CheckCircle2 },
  { key: 'SITE_MEASUREMENT', label: 'Site Visit', icon: ClipboardCheck },
  { key: 'DESIGN', label: 'Drawing and Cabin', icon: Sparkles },
  { key: 'CUSTOMER_APPROVAL', label: 'Drawing and Cabin Design Approval', icon: CheckCircle2 },
  { key: 'ENGINEERING', label: 'Production Payment', icon: Wrench },
  { key: 'MANUFACTURING', label: 'Production in progress', icon: Wrench },
  { key: 'QUALITY_CHECK', label: 'Readiness Payment', icon: PackageCheck },
  { key: 'DISPATCH', label: 'Material ready to Dispatch', icon: Truck },
  { key: 'MATERIAL_IN_TRANSIT', label: 'Material in transit', icon: ArrowRight },
  { key: 'DELIVERY', label: 'Pre Site Visit', icon: ClipboardCheck },
  { key: 'MATERIAL_DELIVERY', label: 'Material Delivered', icon: Truck },
  { key: 'INSTALLATION', label: 'Installation in Progress', icon: Wrench },
  { key: 'INSTALLATION_DONE_PAYMENT_PENDING', label: 'Installation Done Payment Pending', icon: Clock },
  { key: 'TESTING', label: 'Handover', icon: CheckCircle2 },
  { key: 'COMPLETED', label: 'Project Completed', icon: CheckCheck },
];

export function formatProjectStatus(status: string): string {
  if (!status) return 'Unknown';
  if (status === 'PRODUCTION_IN_PROGRESS') return 'Production in progress';
  if (status === 'MATERIAL_DISPATCHED' || status === 'DISPATCH') return 'Material ready to Dispatch';
  if (status === 'MATERIAL_DELIVERY') return 'Material Delivered';
  const stage = STAGES_ORDER.find((s) => s.key === status);
  if (stage) return stage.label;
  return status.replace(/_/g, ' ');
}

export interface DispatchTransportData {
  transportMode: 'VRL' | 'INDIVIDUAL_VEHICLE';
  vrlLrNumber?: string;
  trackingNumber?: string;
  vehicleNumber?: string;
  transporterName?: string;
  transporterGstNumber?: string;
  transporterPanNumber?: string;
}

interface TimelineProps {
  currentStatus: string;
  onStatusChange?: (newStatus: string, trackingData?: string | DispatchTransportData, productionTimelineDays?: number) => Promise<void> | void;
  isEditable?: boolean;
  stageDates?: Record<string, { scheduleDate?: string | null; executedDate?: string | null; scheduleTime?: string | null }>;
  onDateChange?: (stageKey: string, type: 'scheduleDate' | 'executedDate', date: string, time?: string) => Promise<void> | void;
  onBulkDateChange?: (updates: { stageKey: string, scheduleDate?: string | null, executedDate?: string | null, time?: string | null }[]) => Promise<void> | void;
  currentUserRole?: string;
  customerCity?: string;
  projectId?: string;
  projectName?: string;
  projectCode?: string;
  customerName?: string;
  customerPhone?: string;
  whatsappGroupName?: string;
  vrlLrNumber?: string;
  trackingNumber?: string;
  transportMode?: 'VRL' | 'INDIVIDUAL_VEHICLE';
  vehicleNumber?: string;
  transporterName?: string;
  transporterGstNumber?: string;
  transporterPanNumber?: string;
  productionTimelineDays?: number;
  orderValue?: number;
  totalPaid?: number;
  advancePercentage?: number;
  productionPaymentPercent?: number;
  advanceAmount?: number;
  onHandoverDateChanged?: (newHandoverDate: string) => void;
  initiallyOpenInstallation?: boolean;
}

export default function Timeline({
  currentStatus,
  onStatusChange,
  isEditable = true,
  stageDates,
  onDateChange,
  onBulkDateChange,
  currentUserRole,
  customerCity,
  projectId,
  projectName,
  projectCode,
  customerName,
  customerPhone,
  whatsappGroupName,
  vrlLrNumber,
  trackingNumber,
  transportMode,
  vehicleNumber,
  transporterName,
  transporterGstNumber,
  transporterPanNumber,
  productionTimelineDays = 60,
  orderValue = 0,
  totalPaid = 0,
  advancePercentage = 30,
  productionPaymentPercent = 40,
  advanceAmount = 0,
  onHandoverDateChanged,
  initiallyOpenInstallation,
}: TimelineProps) {
  const isLogistics = currentUserRole === 'LOGISTICS';
  const isLogisticsTL = currentUserRole === 'LOGISTICS_TL' || currentUserRole === 'SITE_INSPECTOR';
  const isAnyLogistics = isLogistics || isLogisticsTL;
  const visibleStages = isLogistics
    ? STAGES_ORDER.slice(0, STAGES_ORDER.findIndex((s) => s.key === 'MATERIAL_DELIVERY') + 1)
    : STAGES_ORDER;

  const currentIndex = STAGES_ORDER.findIndex((s) => s.key === currentStatus);
  const rawVisibleCurrentIndex = visibleStages.findIndex((s) => s.key === currentStatus);
  const visibleCurrentIndex =
    rawVisibleCurrentIndex === -1 && currentIndex >= visibleStages.length
      ? visibleStages.length
      : rawVisibleCurrentIndex;
  const [showInstallationTable, setShowInstallationTable] = React.useState<boolean>(
    Boolean(!isLogistics && (initiallyOpenInstallation || currentUserRole === 'TECHNICAL_LEAD' || currentUserRole === 'TECHNICAL_MANAGER' || isLogisticsTL))
  );

  React.useEffect(() => {
    if (!isLogistics && (initiallyOpenInstallation || currentUserRole === 'TECHNICAL_LEAD' || currentUserRole === 'TECHNICAL_MANAGER' || isLogisticsTL)) {
      setShowInstallationTable(true);
    }
  }, [isLogistics, initiallyOpenInstallation, currentUserRole, isLogisticsTL]);
  const [showVrlAlertModal, setShowVrlAlertModal] = React.useState<boolean>(false);
  const [dispatchMode, setDispatchMode] = React.useState<'VRL' | 'INDIVIDUAL_VEHICLE'>('VRL');
  const [vrlTrackingInput, setVrlTrackingInput] = React.useState<string>('');
  const [vehicleNumberInput, setVehicleNumberInput] = React.useState<string>('');
  const [transporterNameInput, setTransporterNameInput] = React.useState<string>('');
  const [transporterGstInput, setTransporterGstInput] = React.useState<string>('');
  const [transporterPanInput, setTransporterPanInput] = React.useState<string>('');
  const [vrlInputError, setVrlInputError] = React.useState<string>('');
  const [isSubmittingDispatch, setIsSubmittingDispatch] = React.useState<boolean>(false);
  const [vrlTargetStage, setVrlTargetStage] = React.useState<string>('MATERIAL_IN_TRANSIT');

  // Drawing and Cabin Approved Modal State
  const [showDrawingApprovalModal, setShowDrawingApprovalModal] = React.useState<boolean>(false);
  const [productionDaysInput, setProductionDaysInput] = React.useState<string>(String(productionTimelineDays || 60));
  const [isSubmittingDrawingApproval, setIsSubmittingDrawingApproval] = React.useState<boolean>(false);

  // Site Visit Schedule Modal State
  const [showSiteVisitModal, setShowSiteVisitModal] = React.useState<boolean>(false);
  const [siteVisitDateInput, setSiteVisitDateInput] = React.useState<string>('');
  const [siteVisitTimeInput, setSiteVisitTimeInput] = React.useState<string>('11:00 AM');
  const [siteVisitInputError, setSiteVisitInputError] = React.useState<string>('');
  const [isSubmittingSiteVisit, setIsSubmittingSiteVisit] = React.useState<boolean>(false);

  // Payment Milestone Shortfall Alert Pop-up State (when Advance, Production, or Readiness payment is even ₹1 less than expected %)
  const [paymentShortfallModal, setPaymentShortfallModal] = React.useState<{
    stageKey: string;
    stageLabel: string;
    milestoneName: string;
    expectedPercent: number;
    expectedMilestoneAmount: number;
    cumulativeExpectedPercent: number;
    cumulativeExpectedAmount: number;
    collectedAmount: number;
    collectedPercent: number;
    shortfallAmount: number;
  } | null>(null);

  const getStagePaymentShortfall = (stageKey: string, stageLabel: string) => {
    const orderVal = Number(orderValue) || 0;
    if (orderVal <= 0) return null;
    if (!['PAYMENT_RECEIVED', 'ENGINEERING', 'QUALITY_CHECK'].includes(stageKey)) return null;

    const paid = Number(totalPaid) || 0;
    const advPct = Number(advancePercentage) > 0 ? Number(advancePercentage) : 30;
    const prodPct = Number(productionPaymentPercent) > 0 ? Number(productionPaymentPercent) : 40;
    const readinessPct = Math.max(0, 100 - advPct - prodPct) || 30;

    const expectedAdvance =
      advanceAmount && Number(advanceAmount) > 0
        ? Number(advanceAmount)
        : Math.round((orderVal * advPct) / 100);
    const expectedProduction = Math.round((orderVal * prodPct) / 100);
    const expectedReadiness = Math.max(0, orderVal - expectedAdvance - expectedProduction);

    let milestoneName = 'Advance Payment';
    let expectedPercent = advPct;
    let expectedMilestoneAmount = expectedAdvance;
    let cumulativeExpectedPercent = advPct;
    let cumulativeExpectedAmount = expectedAdvance;

    if (stageKey === 'PAYMENT_RECEIVED') {
      milestoneName = 'Advance Payment';
      expectedPercent = advPct;
      expectedMilestoneAmount = expectedAdvance;
      cumulativeExpectedPercent = advPct;
      cumulativeExpectedAmount = expectedAdvance;
    } else if (stageKey === 'ENGINEERING') {
      milestoneName = 'Production Payment';
      expectedPercent = prodPct;
      expectedMilestoneAmount = expectedProduction;
      cumulativeExpectedPercent = advPct + prodPct;
      cumulativeExpectedAmount = expectedAdvance + expectedProduction;
    } else if (stageKey === 'QUALITY_CHECK') {
      milestoneName = 'Readiness Payment';
      expectedPercent = readinessPct;
      expectedMilestoneAmount = expectedReadiness;
      cumulativeExpectedPercent = 100;
      cumulativeExpectedAmount = orderVal;
    }

    if (paid < cumulativeExpectedAmount) {
      const shortfallAmount = Math.max(1, Math.round(cumulativeExpectedAmount - paid));
      const collectedPercent = Number(((paid / orderVal) * 100).toFixed(2));
      return {
        stageKey,
        stageLabel,
        milestoneName,
        expectedPercent,
        expectedMilestoneAmount,
        cumulativeExpectedPercent,
        cumulativeExpectedAmount,
        collectedAmount: paid,
        collectedPercent,
        shortfallAmount,
      };
    }

    return null;
  };

  const lastTapRef = React.useRef<number>(0);

  React.useEffect(() => {
    if (productionTimelineDays) {
      setProductionDaysInput(String(productionTimelineDays));
    }
  }, [productionTimelineDays]);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showVrlAlertModal && !isSubmittingDispatch) {
          setShowVrlAlertModal(false);
        }
        if (showDrawingApprovalModal && !isSubmittingDrawingApproval) {
          setShowDrawingApprovalModal(false);
        }
        if (showSiteVisitModal && !isSubmittingSiteVisit) {
          setShowSiteVisitModal(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showVrlAlertModal, isSubmittingDispatch, showDrawingApprovalModal, isSubmittingDrawingApproval, showSiteVisitModal, isSubmittingSiteVisit]);

  const handleConfirmVrlDispatch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();

    let payload: DispatchTransportData;
    if (dispatchMode === 'INDIVIDUAL_VEHICLE') {
      const cleanVehicle = vehicleNumberInput.trim().toUpperCase();
      const cleanTransporter = transporterNameInput.trim();
      const cleanGst = transporterGstInput.trim().toUpperCase();
      const cleanPan = transporterPanInput.trim().toUpperCase();

      if (!cleanVehicle) {
        setVrlInputError('Please enter a valid Vehicle Number to proceed.');
        return;
      }
      if (!cleanTransporter) {
        setVrlInputError('Please enter the Transporter Name to proceed.');
        return;
      }

      payload = {
        transportMode: 'INDIVIDUAL_VEHICLE',
        vehicleNumber: cleanVehicle,
        transporterName: cleanTransporter,
        transporterGstNumber: cleanGst || '',
        transporterPanNumber: cleanPan || '',
        vrlLrNumber: '',
        trackingNumber: '',
      };
    } else {
      const trimmed = vrlTrackingInput.trim();
      if (!trimmed) {
        setVrlInputError('Please enter a valid VRL Tracking Number to proceed.');
        return;
      }
      payload = {
        transportMode: 'VRL',
        vrlLrNumber: trimmed,
        trackingNumber: trimmed,
      };
    }

    try {
      setIsSubmittingDispatch(true);
      setVrlInputError('');
      if (onStatusChange) {
        await onStatusChange(vrlTargetStage || 'MATERIAL_IN_TRANSIT', payload);
      }
      setShowVrlAlertModal(false);
    } catch (err: any) {
      setVrlInputError(err?.message || 'Failed to update Material in transit stage');
    } finally {
      setIsSubmittingDispatch(false);
    }
  };

  const handleConfirmDrawingApproval = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const parsedDays = parseInt(productionDaysInput, 10);
    const days = (!isNaN(parsedDays) && parsedDays > 0) ? parsedDays : 60;
    try {
      setIsSubmittingDrawingApproval(true);
      if (onStatusChange) {
        await onStatusChange('CUSTOMER_APPROVAL', undefined, days);
      }
      setShowDrawingApprovalModal(false);
    } catch (err: any) {
      console.error('Error updating Drawing and Cabin Design Approval:', err);
    } finally {
      setIsSubmittingDrawingApproval(false);
    }
  };

  const handleConfirmSiteVisitSchedule = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!siteVisitDateInput) {
      setSiteVisitInputError('Please select a valid site visit date.');
      return;
    }

    try {
      setIsSubmittingSiteVisit(true);
      setSiteVisitInputError('');
      await handleDateChangeLocal('SITE_MEASUREMENT', 'scheduleDate', siteVisitDateInput, siteVisitTimeInput);
      setShowSiteVisitModal(false);
    } catch (err: any) {
      setSiteVisitInputError(err?.message || 'Failed to schedule site visit');
    } finally {
      setIsSubmittingSiteVisit(false);
    }
  };

  const handleTouchEndStage = (stageKey: string, e: React.TouchEvent) => {
    if (stageKey === 'INSTALLATION') {
      const now = Date.now();
      if (now - lastTapRef.current < 350) {
        // Double tap detected!
        e.preventDefault();
        e.stopPropagation();
        setShowInstallationTable((prev) => !prev);
        lastTapRef.current = 0;
        return;
      }
      lastTapRef.current = now;
    }
  };

  const handleDateChangeLocal = async (key: string, type: 'scheduleDate' | 'executedDate', val: string, time?: string) => {
    if (!onDateChange) return;
    
    await onDateChange(key, type, val, time);

    // If user sets scheduleDate manually at Site Visit (SITE_MEASUREMENT),
    // automatically calculate and fix all balance milestone schedule dates from Site Visit.
    if (key === 'SITE_MEASUREMENT' && type === 'scheduleDate' && val) {
      const siteVisitDate = new Date(val);
      
      const addDays = (d: Date, days: number) => {
        const r = new Date(d);
        r.setDate(r.getDate() + days);
        return r.toISOString().split('T')[0];
      };
      
      const addMonths = (d: Date, months: number) => {
        const r = new Date(d);
        r.setMonth(r.getMonth() + months);
        return r.toISOString().split('T')[0];
      };

      const d2_design = addDays(siteVisitDate, 4);
      const d3_approval = addDays(new Date(d2_design), 4);
      const d4_production = addDays(new Date(d3_approval), 3);
      const d5_prodProgress = addDays(new Date(d4_production), 1);
      const d6_readiness = addMonths(new Date(d5_prodProgress), 1);
      const d7_dispatch = addDays(new Date(d6_readiness), 2);
      const d8_transit = addDays(new Date(d7_dispatch), 2);
      const d9_preSite = addDays(new Date(d8_transit), 2);
      const d10_delivery = addDays(new Date(d9_preSite), 2);
      const d11_install = addDays(new Date(d10_delivery), 3);
      const d12_installDonePay = addDays(new Date(d11_install), 25);
      const d13_handover = addMonths(new Date(d11_install), 1);

      const updates = [
        { key: 'DESIGN', val: d2_design },
        { key: 'CUSTOMER_APPROVAL', val: d3_approval },
        { key: 'ENGINEERING', val: d4_production },
        { key: 'MANUFACTURING', val: d5_prodProgress },
        { key: 'QUALITY_CHECK', val: d6_readiness },
        { key: 'DISPATCH', val: d7_dispatch },
        { key: 'MATERIAL_IN_TRANSIT', val: d8_transit },
        { key: 'DELIVERY', val: d9_preSite },
        { key: 'MATERIAL_DELIVERY', val: d10_delivery },
        { key: 'INSTALLATION', val: d11_install },
        { key: 'INSTALLATION_DONE_PAYMENT_PENDING', val: d12_installDonePay },
        { key: 'TESTING', val: d13_handover },
      ];

      const bulkUpdates = updates
        .map(u => ({ stageKey: u.key, scheduleDate: u.val }));

      if (bulkUpdates.length > 0) {
        if (onBulkDateChange) {
          await onBulkDateChange(bulkUpdates);
        } else {
          for (const update of bulkUpdates) {
            await onDateChange(update.stageKey, 'scheduleDate', update.scheduleDate);
          }
        }
      }
    }
  };

  return (
    <div className="w-full bg-white rounded-2xl p-6 border border-slate-200/90 shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-sm font-bold text-slate-900 tracking-tight">Project Execution Timeline</h3>
          <p className="text-xs text-slate-500">
            Current Stage: <span className="font-semibold text-sky-600">{formatProjectStatus(currentStatus)}</span>
          </p>
        </div>
        {isEditable && onStatusChange && (
          <div className="text-[11px] text-slate-400 font-medium">
            Click on any milestone to advance project stage
          </div>
        )}
      </div>

      <div className="relative overflow-x-auto pb-28 pt-2 scrollbar-thin scrollbar-thumb-slate-200">
        <div className="flex items-center min-w-[980px] justify-between">
          {visibleStages.map((stage, idx) => {
            const testingExecMs = stageDates?.TESTING?.executedDate
              ? new Date(stageDates.TESTING.executedDate).getTime()
              : 0;
            const installExecMs = stageDates?.INSTALLATION?.executedDate
              ? new Date(stageDates.INSTALLATION.executedDate).getTime()
              : 0;
            const installDonePayExecMs = stageDates?.INSTALLATION_DONE_PAYMENT_PENDING?.executedDate
              ? new Date(stageDates.INSTALLATION_DONE_PAYMENT_PENDING.executedDate).getTime()
              : 0;
            const prevBeforeTestingMs = Math.max(installExecMs, installDonePayExecMs);
            const isTestingDone =
              currentStatus === 'COMPLETED' ||
              (currentStatus === 'TESTING' &&
                testingExecMs > 0 &&
                !(prevBeforeTestingMs > 0 && prevBeforeTestingMs > testingExecMs + 1000));
            const isCompleted =
              idx < visibleCurrentIndex ||
              (stage.key === 'TESTING' && isTestingDone) ||
              (stage.key === 'COMPLETED' && currentStatus === 'COMPLETED');
            const isCurrent =
              idx === visibleCurrentIndex &&
              currentStatus !== 'COMPLETED' &&
              !(stage.key === 'TESTING' && isTestingDone);
            const isUpcoming = !isCompleted && !isCurrent;
            const dates = stageDates?.[stage.key];
            
            let canEditThisStage = isEditable;
            if (currentUserRole === 'BDM') {
              canEditThisStage = stage.key === 'CUSTOMER_APPROVAL';
            } else if (isAnyLogistics) {
              const LOGISTICS_ALLOWED = ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'];
              canEditThisStage = LOGISTICS_ALLOWED.includes(stage.key);
            }

            return (
              <div
                key={stage.key}
                onClick={() => {
                  if (canEditThisStage && onStatusChange) {
                    if (stage.key === 'SITE_MEASUREMENT') {
                      // Site Visit stage: open pop-up to schedule date and time & preview WhatsApp group message
                      const existingDate = dates?.scheduleDate 
                        ? new Date(dates.scheduleDate).toISOString().split('T')[0] 
                        : new Date().toISOString().split('T')[0];
                      setSiteVisitDateInput(existingDate);
                      setSiteVisitTimeInput(dates?.scheduleTime || '11:00 AM');
                      setSiteVisitInputError('');
                      setShowSiteVisitModal(true);
                      return;
                    }

                    if (stage.key === 'MATERIAL_IN_TRANSIT') {
                      // Material in transit stage: get VRL Tracking No or Individual Vehicle details through alert pop-up
                      const resolvedMode: 'VRL' | 'INDIVIDUAL_VEHICLE' =
                        transportMode === 'INDIVIDUAL_VEHICLE' || (vehicleNumber && !vrlLrNumber && !trackingNumber)
                          ? 'INDIVIDUAL_VEHICLE'
                          : 'VRL';
                      setVrlTargetStage('MATERIAL_IN_TRANSIT');
                      setDispatchMode(resolvedMode);
                      setVrlTrackingInput(vrlLrNumber || trackingNumber || '');
                      setVehicleNumberInput(vehicleNumber || '');
                      setTransporterNameInput(transporterName || '');
                      setTransporterGstInput(transporterGstNumber || '');
                      setTransporterPanInput(transporterPanNumber || '');
                      setVrlInputError('');
                      setShowVrlAlertModal(true);
                      return;
                    }

                    if (stage.key === 'CUSTOMER_APPROVAL') {
                      // Drawing and Cabin Approved stage: open pop-up to input delivery days & preview WhatsApp messages
                      setProductionDaysInput(String(productionTimelineDays || 60));
                      setShowDrawingApprovalModal(true);
                      return;
                    }

                    if (['PAYMENT_RECEIVED', 'ENGINEERING', 'QUALITY_CHECK'].includes(stage.key)) {
                      const shortfall = getStagePaymentShortfall(stage.key, stage.label);
                      if (shortfall) {
                        setPaymentShortfallModal(shortfall);
                        return;
                      }
                    }

                    const fullStageIdx = STAGES_ORDER.findIndex((s) => s.key === stage.key);
                    const nextStageObj =
                      stage.key !== 'TESTING' &&
                      fullStageIdx !== -1 &&
                      fullStageIdx + 1 < STAGES_ORDER.length
                        ? STAGES_ORDER[fullStageIdx + 1]
                        : null;
                    const confirmText = nextStageObj
                      ? `Mark "${stage.label}" as Done and move to "${nextStageObj.label}"?`
                      : `Mark "${stage.label}" as Done?`;
                    if (confirm(confirmText)) {
                      onStatusChange(stage.key);
                    }
                  }
                }}
                onDoubleClick={(e) => {
                  if (stage.key === 'INSTALLATION') {
                    e.stopPropagation();
                    setShowInstallationTable((prev) => !prev);
                  }
                }}
                onTouchEnd={(e) => handleTouchEndStage(stage.key, e)}
                className={`flex flex-col items-center group relative z-10 transition-transform ${
                  canEditThisStage ? 'cursor-pointer hover:scale-105' : 'cursor-not-allowed opacity-80'
                }`}
                style={{ width: `${100 / visibleStages.length}%` }}
              >
                {/* Node Circle */}
                <div
                  className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs transition-all shadow-sm ${
                    isCompleted
                      ? 'bg-emerald-600 text-white ring-4 ring-emerald-50'
                      : isCurrent
                      ? 'bg-sky-600 text-white ring-4 ring-sky-100 animate-pulse'
                      : 'bg-slate-100 text-slate-400 border border-slate-200 group-hover:bg-slate-200'
                  }`}
                >
                  {isCompleted ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : isCurrent ? (
                    <ArrowRight className="w-4 h-4" />
                  ) : (
                    <span className="text-[11px] font-semibold">{idx + 1}</span>
                  )}
                </div>

                {/* Stage Label */}
                <div className="mt-2 text-center relative z-20 bg-white px-1 rounded">
                  <div
                    className={`text-[11px] leading-tight font-semibold tracking-tight transition-colors ${
                      isCurrent
                        ? 'text-sky-600 font-bold'
                        : isCompleted
                        ? 'text-emerald-700 font-medium'
                        : 'text-slate-500'
                    }`}
                  >
                    {stage.label}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {isCompleted ? '✓ Done' : isCurrent ? '● Active' : '○ Pending'}
                  </div>

                  {/* Special Badge for Installation Start Date (Intermediate 11 Stages Programme) */}
                  {stage.key === 'INSTALLATION' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowInstallationTable((prev) => !prev);
                      }}
                      className={`mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black tracking-wide border shadow-2xs transition-all active:scale-95 ${
                        showInstallationTable
                          ? 'bg-amber-500 text-white border-amber-600 ring-2 ring-amber-200'
                          : 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200'
                      }`}
                      title="Double-tap or click to reveal 11-Stage Installation Programme (Installation in Progress ➔ Handover)"
                    >
                      <span>⚡ 11 Stages</span>
                      <span>{showInstallationTable ? '▲' : '▼'}</span>
                    </button>
                  )}
                </div>

                {/* Mindmap Hover Options */}
                <div className={`absolute top-[80px] left-1/2 -translate-x-1/2 w-48 opacity-0 group-hover:opacity-100 transition-opacity duration-300 z-50 flex flex-col items-center ${canEditThisStage ? 'pointer-events-none group-hover:pointer-events-auto' : 'pointer-events-none'}`}>
                  {/* Vertical stem */}
                  <div className="w-px h-6 bg-slate-300"></div>
                  {/* Horizontal branch */}
                  <div className="w-32 h-px bg-slate-300"></div>
                  {/* Left and Right drops */}
                  <div className="flex w-32 justify-between">
                    <div className="w-px h-3 bg-slate-300"></div>
                    <div className="w-px h-3 bg-slate-300"></div>
                  </div>
                  
                  {/* Data containers */}
                  <div className={`flex ${stage.key === 'PAYMENT_RECEIVED' ? 'w-24 justify-center' : 'w-40 justify-between'} -mt-0.5`}>
                    {stage.key !== 'PAYMENT_RECEIVED' && (
                    <div 
                      onClick={(e) => {
                        if (stage.key === 'SITE_MEASUREMENT' && isEditable && currentUserRole !== 'BDM' && !isAnyLogistics) {
                          e.stopPropagation();
                          const existingDate = dates?.scheduleDate ? new Date(dates.scheduleDate).toISOString().split('T')[0] : '';
                          setSiteVisitDateInput(existingDate || new Date().toISOString().split('T')[0]);
                          setSiteVisitTimeInput(dates?.scheduleTime || '11:00 AM');
                          setSiteVisitInputError('');
                          setShowSiteVisitModal(true);
                        }
                      }}
                      className={`flex flex-col items-center w-1/2 px-1 relative ${stage.key === 'SITE_MEASUREMENT' ? 'cursor-pointer hover:scale-105 transition-transform' : ''}`}
                    >
                      <span className="text-[9px] font-bold text-slate-500 uppercase z-10 pointer-events-none">Schedule</span>
                      <div className="relative w-full flex justify-center mt-0.5">
                        <div className={`text-[10px] px-1.5 py-0.5 rounded border shadow-sm whitespace-nowrap w-full text-center ${
                          dates?.scheduleDate 
                            ? 'bg-sky-50 border-sky-400 text-sky-700 shadow-sky-100 animate-pulse' 
                            : 'bg-white border-slate-200 text-slate-400'
                        }`}>
                          {dates?.scheduleDate ? new Date(dates.scheduleDate).toLocaleDateString('en-GB') : 'Not Set'}
                        </div>
                        {stage.key !== 'SITE_MEASUREMENT' && isEditable && (currentUserRole !== 'BDM' || stage.key === 'CUSTOMER_APPROVAL') && (!isAnyLogistics || ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'].includes(stage.key)) && onDateChange && (
                          <input 
                            type="date" 
                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-20"
                            onChange={(e) => handleDateChangeLocal(stage.key, 'scheduleDate', e.target.value)}
                            value={dates?.scheduleDate ? new Date(dates.scheduleDate).toISOString().split('T')[0] : ''}
                            onClick={(e) => e.stopPropagation()}
                          />
                        )}
                      </div>
                    </div>
                    )}
                    
                    <div
                      className={`flex flex-col items-center ${stage.key === 'PAYMENT_RECEIVED' ? 'w-full' : 'w-1/2'} px-1 relative`}
                      title={
                        stage.key === 'SITE_MEASUREMENT'
                          ? 'Site Visit is marked Done automatically once Technical Manager (Kishore) approves the QC Report'
                          : undefined
                      }
                    >
                      <span className="text-[9px] font-bold text-slate-500 uppercase z-10 pointer-events-none">Executed</span>
                      <div className="relative w-full flex justify-center mt-0.5">
                        <div className={`text-[10px] px-1.5 py-0.5 rounded border shadow-sm whitespace-nowrap w-full text-center ${
                          dates?.executedDate || isCompleted
                            ? 'bg-emerald-50 border-emerald-400 text-emerald-700 shadow-emerald-100 font-semibold' 
                            : 'bg-white border-slate-200 text-slate-400'
                        }`}>
                          {dates?.executedDate 
                            ? new Date(dates.executedDate).toLocaleDateString('en-GB') 
                            : isCompleted 
                              ? (dates?.scheduleDate ? new Date(dates.scheduleDate).toLocaleDateString('en-GB') : new Date().toLocaleDateString('en-GB'))
                              : (stage.key === 'SITE_MEASUREMENT' ? 'Pending QC' : 'Not Set')}
                        </div>
                        {stage.key !== 'SITE_MEASUREMENT' && isEditable && (currentUserRole !== 'BDM' || stage.key === 'CUSTOMER_APPROVAL') && (!isAnyLogistics || ['DISPATCH', 'MATERIAL_DISPATCHED', 'MATERIAL_IN_TRANSIT', 'DELIVERY', 'MATERIAL_DELIVERY'].includes(stage.key)) && onDateChange && (
                          <input 
                            type="date" 
                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-20"
                            onChange={(e) => handleDateChangeLocal(stage.key, 'executedDate', e.target.value)}
                            value={dates?.executedDate 
                              ? new Date(dates.executedDate).toISOString().split('T')[0] 
                              : (isCompleted 
                                  ? (dates?.scheduleDate ? new Date(dates.scheduleDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]) 
                                  : '')}
                            onClick={(e) => e.stopPropagation()}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Connecting Line */}
        <div className="absolute top-[26px] left-6 right-6 h-0.5 bg-slate-200 z-0">
          <div
            className="h-full bg-emerald-500 transition-all duration-500"
            style={{
              width: `${Math.max(0, Math.min(100, (visibleCurrentIndex / (visibleStages.length - 1)) * 100))}%`,
            }}
          />
        </div>
      </div>

      {/* Intermediate Stages Table between Installation in Progress and Handover */}
      {showInstallationTable && projectId && (
        <div className="mt-8 pt-6 border-t border-slate-200/90">
          <div className="flex items-center justify-between mb-4 px-1">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse"></span>
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Intermediate Stages: Installation in Progress ➔ Handover (11 Stages Programme)
              </h4>
            </div>
            <button
              type="button"
              onClick={() => setShowInstallationTable(false)}
              className="text-xs text-slate-400 hover:text-slate-700 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium transition-colors"
            >
              Hide 11 Stages ▲
            </button>
          </div>
          <InstallationProgrammeTable
            projectId={projectId}
            projectName={projectName}
            projectCode={projectCode}
            customerName={customerName}
            customerCity={customerCity}
            currentUserRole={currentUserRole}
            onHandoverDateChanged={onHandoverDateChanged}
          />
        </div>
      )}

      {/* VRL Tracking Number Alert Pop-up Modal for Expected Delivery stage */}
      {paymentShortfallModal && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPaymentShortfallModal(null);
          }}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full shadow-2xl border-2 border-amber-300 overflow-hidden animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 p-5 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="text-sm font-black tracking-tight">
                    {paymentShortfallModal.milestoneName} Less Than {paymentShortfallModal.expectedPercent}%
                  </h3>
                  <p className="text-[11px] text-amber-100 font-medium">
                    Payment Shortfall Alert • {paymentShortfallModal.stageLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPaymentShortfallModal(null)}
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 leading-relaxed font-medium">
                Collected payment for <strong>{paymentShortfallModal.milestoneName}</strong> is{' '}
                <strong className="text-rose-600 font-black">
                  ₹{paymentShortfallModal.shortfallAmount.toLocaleString('en-IN')} less
                </strong>{' '}
                than the expected <strong>{paymentShortfallModal.cumulativeExpectedPercent}%</strong> milestone target (
                <strong>₹{paymentShortfallModal.cumulativeExpectedAmount.toLocaleString('en-IN')}</strong>).
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">
                    Expected {paymentShortfallModal.milestoneName} ({paymentShortfallModal.expectedPercent}%):
                  </span>
                  <span className="font-bold text-slate-900">
                    ₹{paymentShortfallModal.expectedMilestoneAmount.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">
                    Cumulative Required ({paymentShortfallModal.cumulativeExpectedPercent}%):
                  </span>
                  <span className="font-bold text-slate-900">
                    ₹{paymentShortfallModal.cumulativeExpectedAmount.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500 font-medium">Collected So Far:</span>
                  <span className="font-bold text-emerald-700">
                    ₹{paymentShortfallModal.collectedAmount.toLocaleString('en-IN')} ({paymentShortfallModal.collectedPercent}%)
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                  <span className="text-rose-700 font-bold">Shortfall / Pending Difference:</span>
                  <span className="font-black text-rose-600 text-sm">
                    -₹{paymentShortfallModal.shortfallAmount.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPaymentShortfallModal(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetKey = paymentShortfallModal.stageKey;
                    setPaymentShortfallModal(null);
                    if (onStatusChange) {
                      onStatusChange(targetKey);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold shadow-md transition-all active:scale-95 cursor-pointer"
                >
                  Proceed &amp; Mark Stage Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showVrlAlertModal && (
        <div 
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isSubmittingDispatch) {
              setShowVrlAlertModal(false);
            }
          }}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="vrl-modal-title"
        >
          <div 
            className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-200/90 overflow-hidden transform transition-all animate-in zoom-in-95 duration-200 max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header with High-Visibility Alert Gradient */}
            <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 p-5 text-white relative shrink-0">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/20 backdrop-blur-md text-[11px] font-black tracking-wider uppercase">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Action Required: Material in transit</span>
                </div>
                <button
                  type="button"
                  disabled={isSubmittingDispatch}
                  onClick={() => setShowVrlAlertModal(false)}
                  className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white transition-colors cursor-pointer"
                  title="Close (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-3 mt-3">
                <div className="w-12 h-12 rounded-2xl bg-white/20 backdrop-blur-md flex items-center justify-center shrink-0 border border-white/30 shadow-inner">
                  <Truck className="w-6 h-6 text-white" />
                </div>
                <div>
                  <h3 id="vrl-modal-title" className="text-base font-extrabold text-white leading-snug">
                    {dispatchMode === 'INDIVIDUAL_VEHICLE'
                      ? 'Enter Individual Vehicle Details'
                      : 'Enter VRL Tracking Number'}
                  </h3>
                  <p className="text-xs text-amber-100 font-medium">
                    Material in Transit &amp; Official WhatsApp Template Message
                  </p>
                </div>
              </div>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleConfirmVrlDispatch} className="p-5 md:p-6 space-y-4 overflow-y-auto">
              {/* Project & Group metadata strip */}
              <div className="bg-slate-50 rounded-2xl p-3 border border-slate-200/80 flex items-center justify-between text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Project</span>
                  <span className="font-bold text-slate-800">{projectCode || projectName || 'Alpha Project'}</span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Target WhatsApp Group</span>
                  <span className="font-semibold text-emerald-700 flex items-center gap-1 justify-end">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                    {whatsappGroupName || 'Dedicated Project Group'}
                  </span>
                </div>
              </div>

              {/* Transport Mode Selector: VRL vs Individual Vehicle */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-800">
                  Select Dispatch Transport Mode:
                </label>
                <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-2xl border border-slate-200">
                  <button
                    type="button"
                    disabled={isSubmittingDispatch}
                    onClick={() => {
                      setDispatchMode('VRL');
                      setVrlInputError('');
                    }}
                    className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                      dispatchMode === 'VRL'
                        ? 'bg-amber-500 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                    }`}
                  >
                    <Truck className="w-4 h-4 shrink-0" />
                    <span>VRL</span>
                  </button>
                  <button
                    type="button"
                    disabled={isSubmittingDispatch}
                    onClick={() => {
                      setDispatchMode('INDIVIDUAL_VEHICLE');
                      setVrlInputError('');
                    }}
                    className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                      dispatchMode === 'INDIVIDUAL_VEHICLE'
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                    }`}
                  >
                    <PackageCheck className="w-4 h-4 shrink-0" />
                    <span>Individual Vehicle</span>
                  </button>
                </div>
              </div>

              {dispatchMode === 'VRL' ? (
                <>
                  {/* Informational context */}
                  <p className="text-xs text-slate-600 leading-relaxed">
                    When advancing to <strong className="text-slate-900">Material in transit</strong>, elevator materials are en route via <strong className="text-slate-900">VRL Logistics</strong>. Please enter the tracking number below to attach it to this project and dispatch the approved WhatsApp template to the group.
                  </p>

                  {/* Normal VRL Input Field */}
                  <div className="space-y-1.5">
                    <label htmlFor="vrl-tracking-input" className="block text-xs font-bold text-slate-800">
                      VRL Tracking / LR Number <span className="text-rose-500">*</span>
                    </label>
                    <div className="relative">
                      <input
                        id="vrl-tracking-input"
                        type="text"
                        autoFocus
                        value={vrlTrackingInput}
                        onChange={(e) => {
                          setVrlTrackingInput(e.target.value);
                          if (vrlInputError) setVrlInputError('');
                        }}
                        placeholder="e.g. VRL-BLR-987654 or 123456789"
                        className="w-full px-4 py-3 bg-white border border-slate-300 rounded-2xl text-slate-900 font-mono text-sm tracking-wide focus:outline-none focus:ring-2 focus:ring-amber-500/50 focus:border-amber-500 transition-all placeholder:text-slate-400 shadow-2xs"
                        disabled={isSubmittingDispatch}
                      />
                      {vrlTrackingInput && !isSubmittingDispatch && (
                        <button
                          type="button"
                          onClick={() => setVrlTrackingInput('')}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs px-1.5 py-0.5 rounded-md hover:bg-slate-100"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  {/* Individual Vehicle Informational context */}
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Enter the <strong className="text-slate-900">Individual Vehicle</strong> dispatch details below (GST Number and PAN Number are optional if available). These details will be attached to the project and included in the WhatsApp transit update.
                  </p>

                  {/* 4 Individual Fields */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-sky-50/50 border border-sky-200/80 rounded-2xl p-3.5">
                    <div className="space-y-1">
                      <label htmlFor="vehicle-number-input" className="block text-xs font-bold text-slate-800">
                        Vehicle Number <span className="text-rose-500">*</span>
                      </label>
                      <input
                        id="vehicle-number-input"
                        type="text"
                        autoFocus
                        value={vehicleNumberInput}
                        onChange={(e) => {
                          setVehicleNumberInput(e.target.value.toUpperCase());
                          if (vrlInputError) setVrlInputError('');
                        }}
                        placeholder="e.g. TN 01 AB 1234"
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 font-mono text-xs uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all placeholder:text-slate-400 placeholder:normal-case"
                        disabled={isSubmittingDispatch}
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="transporter-name-input" className="block text-xs font-bold text-slate-800">
                        Transporter Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        id="transporter-name-input"
                        type="text"
                        value={transporterNameInput}
                        onChange={(e) => {
                          setTransporterNameInput(e.target.value);
                          if (vrlInputError) setVrlInputError('');
                        }}
                        placeholder="e.g. Sri Murugan Transports"
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all placeholder:text-slate-400"
                        disabled={isSubmittingDispatch}
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="transporter-gst-input" className="flex items-center justify-between text-xs font-bold text-slate-800">
                        <span>GST Number</span>
                        <span className="text-[10px] font-semibold text-slate-400">If available</span>
                      </label>
                      <input
                        id="transporter-gst-input"
                        type="text"
                        value={transporterGstInput}
                        onChange={(e) => {
                          setTransporterGstInput(e.target.value.toUpperCase());
                          if (vrlInputError) setVrlInputError('');
                        }}
                        placeholder="e.g. 33AABCU9603R1ZM"
                        maxLength={15}
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 font-mono text-xs uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all placeholder:text-slate-400 placeholder:normal-case"
                        disabled={isSubmittingDispatch}
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="transporter-pan-input" className="flex items-center justify-between text-xs font-bold text-slate-800">
                        <span>PAN Number</span>
                        <span className="text-[10px] font-semibold text-slate-400">If available</span>
                      </label>
                      <input
                        id="transporter-pan-input"
                        type="text"
                        value={transporterPanInput}
                        onChange={(e) => {
                          setTransporterPanInput(e.target.value.toUpperCase());
                          if (vrlInputError) setVrlInputError('');
                        }}
                        placeholder="e.g. AABCU9603R"
                        maxLength={10}
                        className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 font-mono text-xs uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all placeholder:text-slate-400 placeholder:normal-case"
                        disabled={isSubmittingDispatch}
                      />
                    </div>
                  </div>
                </>
              )}

              {vrlInputError && (
                <p className="text-xs text-rose-600 font-semibold flex items-center gap-1.5 bg-rose-50 border border-rose-200/80 px-3 py-1.5 rounded-xl">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{vrlInputError}</span>
                </p>
              )}

              {/* WhatsApp Template Message Live Preview */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                    WhatsApp Template Preview
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">MATERIAL_IN_TRANSIT</span>
                </div>
                <div className="bg-emerald-50/70 border border-emerald-200/90 rounded-2xl p-3.5 text-xs text-slate-800 space-y-2 relative shadow-2xs font-sans">
                  {dispatchMode === 'VRL' ? (
                    <div className="text-emerald-950 leading-relaxed whitespace-pre-line">
                      Dear Sir/Madam,
                      {'\n\n'}Your elevator material is currently in transit via VRL Logistics.
                      {'\n'}VRL Tracking No.:{' '}
                      <span className="font-mono font-bold bg-amber-200/80 text-amber-950 px-1.5 py-0.5 rounded border border-amber-300 inline-block">
                        {vrlTrackingInput.trim() || '[Tracking Number]'}
                      </span>
                      {'\n'}The consignment is on schedule. Our site team will contact you shortly to coordinate the site arrival and unloading.
                      {'\n\n'}Regards,{'\n'}Alpha Elevators Team
                    </div>
                  ) : (
                    <div className="text-emerald-950 leading-relaxed whitespace-pre-line">
                      Dear Sir/Madam,
                      {'\n\n'}Your elevator material is currently in transit via Individual Vehicle.
                      {'\n'}Vehicle Number:{' '}
                      <span className="font-mono font-bold bg-sky-200/80 text-sky-950 px-1.5 py-0.5 rounded border border-sky-300 inline-block">
                        {vehicleNumberInput.trim() || '[Vehicle Number]'}
                      </span>
                      {'\n'}Transporter Name:{' '}
                      <span className="font-bold bg-sky-100 text-sky-950 px-1.5 py-0.5 rounded border border-sky-200 inline-block">
                        {transporterNameInput.trim() || '[Transporter Name]'}
                      </span>
                      {transporterGstInput.trim() && (
                        <>
                          {'\n'}GST Number:{' '}
                          <span className="font-mono font-bold bg-slate-200/80 text-slate-900 px-1.5 py-0.5 rounded inline-block">
                            {transporterGstInput.trim()}
                          </span>
                        </>
                      )}
                      {transporterPanInput.trim() && (
                        <>
                          {'\n'}PAN Number:{' '}
                          <span className="font-mono font-bold bg-slate-200/80 text-slate-900 px-1.5 py-0.5 rounded inline-block">
                            {transporterPanInput.trim()}
                          </span>
                        </>
                      )}
                      {'\n'}The consignment is on schedule. Our site team will contact you shortly to coordinate the site arrival and unloading.
                      {'\n\n'}Regards,{'\n'}Alpha Elevators Team
                    </div>
                  )}
                  <div className="text-[10px] text-emerald-700/80 text-right font-medium">
                    ✓✓ Automated Group Delivery
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSubmittingDispatch}
                  onClick={() => setShowVrlAlertModal(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingDispatch}
                  className="px-5 py-2.5 rounded-xl text-xs font-black text-white bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-600 hover:from-emerald-500 hover:to-teal-500 shadow-md shadow-emerald-600/20 active:scale-95 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingDispatch ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                      <span>Dispatching Update...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Confirm & Send to WhatsApp</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DRAWING AND CABIN DESIGN APPROVAL POP-UP MODAL */}
      {showDrawingApprovalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-2xl border border-slate-100 space-y-5 animate-in zoom-in-95 duration-200 max-h-[92vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-sky-600 to-indigo-600 text-white flex items-center justify-center shadow-md shadow-sky-500/20">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 tracking-tight">
                    Drawing and Cabin Approved
                  </h3>
                  <p className="text-xs text-slate-500">
                    Marks Drawing &amp; Cabin Approval as Done, moves stage to Production Payment &amp; dispatches WhatsApp notifications
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSubmittingDrawingApproval}
                onClick={() => setShowDrawingApprovalModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmDrawingApproval} className="space-y-4">
              {/* Days Input */}
              <div className="space-y-1.5">
                <label htmlFor="production-timeline-input" className="block text-xs font-bold text-slate-800">
                  Number of Days from Production Payment to Material Delivery <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    id="production-timeline-input"
                    type="number"
                    min="1"
                    max="365"
                    autoFocus
                    value={productionDaysInput}
                    onChange={(e) => setProductionDaysInput(e.target.value)}
                    placeholder="e.g. 60"
                    className="w-full px-4 py-3 bg-white border border-slate-300 rounded-2xl text-slate-900 font-bold text-sm tracking-wide focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all placeholder:text-slate-400 shadow-2xs"
                    disabled={isSubmittingDrawingApproval}
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 pointer-events-none">
                    days
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  This timeline will be dynamically mentioned in both the initial production payment notice and the 2-day reminder.
                </p>
              </div>

              {/* Message 1 Live Preview */}
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-sky-600" />
                    Message 1 (Sent Immediately to WhatsApp Group)
                  </span>
                  <span className="text-[10px] text-sky-600 font-bold bg-sky-50 px-2 py-0.5 rounded-full border border-sky-200">
                    Step 1
                  </span>
                </div>
                <div className="bg-sky-50/70 border border-sky-200/90 rounded-2xl p-3.5 text-xs text-slate-800 space-y-1 relative shadow-2xs">
                  <div className="text-slate-900 leading-relaxed font-sans">
                    Dear Sir/Madam,<br /><br />
                    This is a gentle reminder to kindly review and approves the elevator drawing and cabin design shared with you, so that we can proceed with the next stage without delay.<br /><br />
                    Regards,<br />
                    Alpha Elevators Team
                  </div>
                  <div className="text-[10px] text-sky-700 text-right font-medium">
                    ✓✓ Immediate Group Dispatch
                  </div>
                </div>
              </div>

              {/* Message 2 Live Preview */}
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                    Message 2 (Sent Immediately to WhatsApp Group)
                  </span>
                  <span className="text-[10px] text-emerald-600 font-bold bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                    Step 2
                  </span>
                </div>
                <div className="bg-emerald-50/70 border border-emerald-200/90 rounded-2xl p-3.5 text-xs text-slate-800 space-y-1 relative shadow-2xs">
                  <div className="text-slate-900 leading-relaxed font-sans">
                    Dear Sir/Madam,<br /><br />
                    Kindly release the production payment to initiate the production process. Please note that the production timeline is approximately{' '}
                    <span className="font-bold bg-emerald-200/90 text-emerald-950 px-1.5 py-0.5 rounded border border-emerald-300">
                      {productionDaysInput.trim() || '60'} days
                    </span>{' '}
                    from the date of payment and approval.<br /><br />
                    Regards,<br />
                    Alpha Elevators Team
                  </div>
                  <div className="text-[10px] text-emerald-700 text-right font-medium">
                    ✓✓ Immediate Group Dispatch
                  </div>
                </div>
              </div>

              {/* Message 3 Live Preview (After 2 days) */}
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-amber-600" />
                    Message 3 (Scheduled Automatically After 2 Days)
                  </span>
                  <span className="text-[10px] text-amber-700 font-bold bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                    In 48 Hours
                  </span>
                </div>
                <div className="bg-amber-50/70 border border-amber-200/90 rounded-2xl p-3.5 text-xs text-slate-800 space-y-1 relative shadow-2xs">
                  <div className="text-slate-900 leading-relaxed font-sans">
                    Dear Sir/Madam,<br /><br />
                    This is a gentle reminder to kindly release the production payment to initiate the production process.<br />
                    Please note that the production timeline is approximately{' '}
                    <span className="font-bold bg-amber-200/90 text-amber-950 px-1.5 py-0.5 rounded border border-amber-300">
                      {productionDaysInput.trim() || '60'} days
                    </span>{' '}
                    from the date of payment and approval. Kindly complete the payment at the earliest to avoid any delay in the production schedule.<br /><br />
                    Regards,<br />
                    Alpha Elevators Team
                  </div>
                  <div className="text-[10px] text-amber-800 text-right font-medium">
                    ⏱ Auto-scheduled • Skipped if production payment received
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSubmittingDrawingApproval}
                  onClick={() => setShowDrawingApprovalModal(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingDrawingApproval}
                  className="px-5 py-2.5 rounded-xl text-xs font-black text-white bg-gradient-to-r from-sky-600 via-indigo-600 to-sky-600 hover:from-sky-500 hover:to-indigo-500 shadow-md shadow-sky-600/20 active:scale-95 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingDrawingApproval ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                      <span>Dispatching WhatsApp Messages...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Confirm & Send WhatsApp Messages</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SITE VISIT SCHEDULE POP-UP MODAL */}
      {showSiteVisitModal && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isSubmittingSiteVisit) {
              setShowSiteVisitModal(false);
            }
          }}
          role="dialog"
          aria-modal="true"
        >
          <div 
            className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-100 overflow-hidden transform transition-all animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-gradient-to-r from-blue-600 via-sky-600 to-cyan-600 p-5 text-white relative">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/20 backdrop-blur-md text-[11px] font-black tracking-wider uppercase">
                  <ClipboardCheck className="w-3.5 h-3.5" />
                  <span>Action Required: Site Visit</span>
                </div>
                <button
                  type="button"
                  disabled={isSubmittingSiteVisit}
                  onClick={() => setShowSiteVisitModal(false)}
                  className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white transition-colors cursor-pointer"
                  title="Close (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-3 mt-3">
                <div className="w-12 h-12 rounded-2xl bg-white/20 backdrop-blur-md flex items-center justify-center shrink-0 border border-white/30 shadow-inner">
                  <ClipboardCheck className="w-6 h-6 text-white" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-white leading-snug">
                    Schedule Site Visit
                  </h3>
                  <p className="text-xs text-sky-100 font-medium">
                    Set measurement date & dispatch WhatsApp message to group
                  </p>
                </div>
              </div>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleConfirmSiteVisitSchedule} className="p-5 md:p-6 space-y-4">
              {/* Project & Group metadata */}
              <div className="bg-slate-50 rounded-2xl p-3 border border-slate-200/80 flex items-center justify-between text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Project</span>
                  <span className="font-bold text-slate-800">{projectCode || projectName || 'Alpha Project'}</span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-slate-400 uppercase font-bold block">Target WhatsApp Group</span>
                  <span className="font-semibold text-emerald-700 flex items-center gap-1 justify-end">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                    {whatsappGroupName || 'Dedicated Project Group'}
                  </span>
                </div>
              </div>

              {/* Informational context */}
              <div className="space-y-2">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Schedule the site visit for technical measurement and inspection. Confirming sets the schedule date &amp; time and dispatches the WhatsApp notification to the client group.
                </p>
                <div className="bg-amber-50 border border-amber-200/90 rounded-xl px-3 py-2 text-[11px] text-amber-900 font-semibold flex items-start gap-2">
                  <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Confirming this schedule will <strong>not</strong> mark Site Visit as Done. <strong>Site Visit</strong> is marked Done automatically only when <strong>Technical Manager (Kishore)</strong> approves the <strong>QC Site Inspection Report</strong>.
                  </span>
                </div>
              </div>

              {/* Date & Time Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="site-visit-date-input" className="block text-xs font-bold text-slate-800">
                    Site Visit Date <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="site-visit-date-input"
                    type="date"
                    required
                    value={siteVisitDateInput}
                    onChange={(e) => {
                      setSiteVisitDateInput(e.target.value);
                      if (siteVisitInputError) setSiteVisitInputError('');
                    }}
                    className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all shadow-2xs"
                    disabled={isSubmittingSiteVisit}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="site-visit-time-input" className="block text-xs font-bold text-slate-800">
                    Site Visit Time <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="site-visit-time-input"
                    type="text"
                    required
                    value={siteVisitTimeInput}
                    onChange={(e) => {
                      setSiteVisitTimeInput(e.target.value);
                      if (siteVisitInputError) setSiteVisitInputError('');
                    }}
                    placeholder="e.g. 11:00 AM"
                    className="w-full px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-slate-900 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-sky-500/50 focus:border-sky-500 transition-all shadow-2xs"
                    disabled={isSubmittingSiteVisit}
                  />
                </div>
              </div>

              {siteVisitInputError && (
                <p className="text-xs text-rose-600 font-semibold flex items-center gap-1.5 bg-rose-50 border border-rose-200/80 px-3 py-1.5 rounded-xl">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{siteVisitInputError}</span>
                </p>
              )}

              {/* WhatsApp Template Message Live Preview */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                    WhatsApp Template Preview
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">SITE_VISIT_SCHEDULE_PM</span>
                </div>
                <div className="bg-emerald-50/70 border border-emerald-200/90 rounded-2xl p-4 text-xs text-slate-800 space-y-2 relative shadow-2xs font-sans">
                  <div className="text-emerald-950 leading-relaxed whitespace-pre-line">
                    Dear Sir/Madam,
                    {'\n\n'}Your site visit has been scheduled for{' '}
                    <span className="font-bold bg-amber-200/80 text-amber-950 px-1.5 py-0.5 rounded border border-amber-300 inline-block">
                      {siteVisitDateInput ? new Date(siteVisitDateInput).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '[Date]'}
                    </span>{' '}
                    at{' '}
                    <span className="font-bold bg-amber-200/80 text-amber-950 px-1.5 py-0.5 rounded border border-amber-300 inline-block">
                      {siteVisitTimeInput.trim() || '[Time]'}
                    </span>
                    . Our technical team will visit the site for measurement and inspection.
                    {'\n'}Kindly ensure site accessibility during the scheduled time.
                    {'\n\n'}Regards,{'\n'}Alpha Elevators Team
                  </div>
                  <div className="text-[10px] text-emerald-700/80 text-right font-medium">
                    ✓✓ Automated Group Delivery
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSubmittingSiteVisit}
                  onClick={() => setShowSiteVisitModal(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingSiteVisit}
                  className="px-5 py-2.5 rounded-xl text-xs font-black text-white bg-gradient-to-r from-blue-600 via-sky-600 to-blue-600 hover:from-blue-500 hover:to-sky-500 shadow-md shadow-blue-600/20 active:scale-95 transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingSiteVisit ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                      <span>Scheduling & Notifying...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Confirm Schedule & Send to Group</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

