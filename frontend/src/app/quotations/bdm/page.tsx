'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Briefcase,
  FileText,
  Search,
  Filter,
  Layers,
  ArrowRight,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  Clock,
  Send,
  Award,
  RefreshCw,
  ExternalLink,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  TrendingUp,
  AlertCircle,
  Building2,
  Phone,
  MapPin,
  User,
  ShieldCheck,
  Plus,
  Loader2,
  Sparkles,
  Check,
  Copy,
  DollarSign,
  ArrowUpRight,
  Eye,
  Calendar,
  X,
  Trash2,
} from 'lucide-react';
import { api, getStoredUser, isAshiqurRahmanUser } from '../../../lib/api';
import toast from 'react-hot-toast';

export default function BdmQuotationsPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [quotations, setQuotations] = useState<any[]>([]);
  const [availableBdms, setAvailableBdms] = useState<any[]>([]);
  const [metrics, setMetrics] = useState<any>({
    totalBaseQuotations: 0,
    totalStage1: 0,
    totalStage2: 0,
    totalStage3: 0,
    totalStage4: 0,
    totalCrmApproved: 0,
    totalPipelineValue: 0,
  });
  const [loading, setLoading] = useState<boolean>(true);

  // Filters
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedBdm, setSelectedBdm] = useState<string>('ALL');
  const [selectedStage, setSelectedStage] = useState<string>('ALL'); // 'ALL' | '1' | '2' | '3' | '4' | 'APPROVED'
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [selectedDate, setSelectedDate] = useState<string>(''); // Single calendar date YYYY-MM-DD
  const [dateRangeFrom, setDateRangeFrom] = useState<string>(''); // Range start YYYY-MM-DD
  const [dateRangeTo, setDateRangeTo] = useState<string>(''); // Range end YYYY-MM-DD
  const [calendarMode, setCalendarMode] = useState<'date' | 'month' | 'range'>('date');
  const [isCalendarOpen, setIsCalendarOpen] = useState<boolean>(false);
  const [calendarViewYear, setCalendarViewYear] = useState<number>(() => new Date().getFullYear());
  const [calendarViewMonth, setCalendarViewMonth] = useState<number>(() => new Date().getMonth()); // 0..11
  const [quotationDateCounts, setQuotationDateCounts] = useState<Record<string, number>>({});
  const [availableMonths, setAvailableMonths] = useState<string[]>([]);
  const [viewMyOnly, setViewMyOnly] = useState<boolean>(false);
  const calendarContainerRef = useRef<HTMLDivElement>(null);
  const calendarQuickToggleRef = useRef<HTMLButtonElement>(null);

  // WhatsApp Send Modal State
  const [showWhatsAppModal, setShowWhatsAppModal] = useState<boolean>(false);
  const [waOfferNo, setWaOfferNo] = useState<string>('');
  const [waStage, setWaStage] = useState<number>(1);
  const [waCustomerName, setWaCustomerName] = useState<string>('');
  const [waPhone, setWaPhone] = useState<string>('');
  const [isSendingWa, setIsSendingWa] = useState<boolean>(false);

  // CRM Approve State
  const [approvingOfferNo, setApprovingOfferNo] = useState<string | null>(null);

  // Delete Quotation State (Ashiqur Rahman only)
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const canDeleteQuotation = isAshiqurRahmanUser(currentUser);

  // Date helper variables for calendar & month filters
  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const now = new Date();
  const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastYm = `${lastMonthDate.getFullYear()}-${String(lastMonthDate.getMonth() + 1).padStart(2, '0')}`;
  const currentMonthLabel = now.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  const lastMonthLabel = lastMonthDate.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  const toYmd = (y: number, mZeroIdx: number, d: number) =>
    `${y}-${String(mZeroIdx + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  const formatFullDayDate = (ymd: string) => {
    if (!ymd) return '';
    const parts = ymd.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return ymd;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString('en-IN', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const formatLongDayDate = (ymd: string) => {
    if (!ymd) return '';
    const parts = ymd.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return ymd;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString('en-IN', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
  };

  const formatMonthName = (ym: string) => {
    if (!ym || ym === 'ALL') return 'All Months';
    if (ym === 'THIS_MONTH') return `This Month (${currentMonthLabel})`;
    if (ym === 'LAST_MONTH') return `Last Month (${lastMonthLabel})`;
    try {
      const [y, m] = ym.split('-');
      const d = new Date(parseInt(y, 10), parseInt(m, 10) - 1, 1);
      return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    } catch {
      return ym;
    }
  };

  const hasDateFilterActive =
    Boolean(selectedDate) || Boolean(dateRangeFrom) || Boolean(dateRangeTo) || selectedMonth !== 'ALL';

  const activeCalendarSummaryLabel = useMemo(() => {
    if (selectedDate) return formatFullDayDate(selectedDate);
    if (dateRangeFrom && dateRangeTo) {
      return dateRangeFrom === dateRangeTo
        ? formatFullDayDate(dateRangeFrom)
        : `${formatFullDayDate(dateRangeFrom)} – ${formatFullDayDate(dateRangeTo)}`;
    }
    if (dateRangeFrom) return `From ${formatFullDayDate(dateRangeFrom)}`;
    if (selectedMonth !== 'ALL') return formatMonthName(selectedMonth);
    return 'All Months & Dates';
  }, [selectedDate, dateRangeFrom, dateRangeTo, selectedMonth]);

  const clearAllDateFilters = () => {
    setSelectedDate('');
    setDateRangeFrom('');
    setDateRangeTo('');
    setSelectedMonth('ALL');
  };

  const selectWholeMonth = (ymValue: string) => {
    setSelectedDate('');
    setDateRangeFrom('');
    setDateRangeTo('');
    setSelectedMonth(ymValue);
    if (ymValue === 'THIS_MONTH') {
      setCalendarViewYear(now.getFullYear());
      setCalendarViewMonth(now.getMonth());
    } else if (ymValue === 'LAST_MONTH') {
      setCalendarViewYear(lastMonthDate.getFullYear());
      setCalendarViewMonth(lastMonthDate.getMonth());
    } else if (/^\d{4}-\d{2}$/.test(ymValue)) {
      const [y, m] = ymValue.split('-').map(Number);
      setCalendarViewYear(y);
      setCalendarViewMonth(m - 1);
    }
  };

  const handleCalendarDayClick = (ymd: string) => {
    const parts = ymd.split('-').map(Number);
    if (parts.length === 3 && !parts.some(isNaN)) {
      setCalendarViewYear(parts[0]);
      setCalendarViewMonth(parts[1] - 1);
    }

    if (calendarMode === 'range') {
      setSelectedDate('');
      setSelectedMonth('ALL');
      if (!dateRangeFrom || (dateRangeFrom && dateRangeTo)) {
        setDateRangeFrom(ymd);
        setDateRangeTo('');
      } else if (ymd < dateRangeFrom) {
        setDateRangeTo(dateRangeFrom);
        setDateRangeFrom(ymd);
      } else {
        setDateRangeTo(ymd);
      }
      return;
    }

    // Single Date mode (also works if clicked while in Month mode to drill down to exact Day & Date!)
    setDateRangeFrom('');
    setDateRangeTo('');
    setSelectedMonth('ALL');
    setCalendarMode('date');
    setSelectedDate((prev) => (prev === ymd ? '' : ymd));
  };

  const handlePrevCalendarMonth = () => {
    const nextYear = calendarViewMonth === 0 ? calendarViewYear - 1 : calendarViewYear;
    const nextMonth = calendarViewMonth === 0 ? 11 : calendarViewMonth - 1;
    setCalendarViewYear(nextYear);
    setCalendarViewMonth(nextMonth);
    if (calendarMode === 'month') {
      selectWholeMonth(`${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`);
    }
  };

  const handleNextCalendarMonth = () => {
    const nextYear = calendarViewMonth === 11 ? calendarViewYear + 1 : calendarViewYear;
    const nextMonth = calendarViewMonth === 11 ? 0 : calendarViewMonth + 1;
    setCalendarViewYear(nextYear);
    setCalendarViewMonth(nextMonth);
    if (calendarMode === 'month') {
      selectWholeMonth(`${nextYear}-${String(nextMonth + 1).padStart(2, '0')}`);
    }
  };

  const calendarGridCells = useMemo(() => {
    const firstDayOfWeek = new Date(calendarViewYear, calendarViewMonth, 1).getDay();
    const daysInMonth = new Date(calendarViewYear, calendarViewMonth + 1, 0).getDate();
    const daysInPrevMonth = new Date(calendarViewYear, calendarViewMonth, 0).getDate();
    const cells: Array<{
      ymd: string;
      dayNum: number;
      inCurrentMonth: boolean;
      weekdayIdx: number;
    }> = [];

    for (let i = firstDayOfWeek - 1; i >= 0; i--) {
      const prevDay = daysInPrevMonth - i;
      const d = new Date(calendarViewYear, calendarViewMonth - 1, prevDay);
      cells.push({
        ymd: toYmd(d.getFullYear(), d.getMonth(), d.getDate()),
        dayNum: prevDay,
        inCurrentMonth: false,
        weekdayIdx: d.getDay(),
      });
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(calendarViewYear, calendarViewMonth, day);
      cells.push({
        ymd: toYmd(calendarViewYear, calendarViewMonth, day),
        dayNum: day,
        inCurrentMonth: true,
        weekdayIdx: d.getDay(),
      });
    }

    const remaining = cells.length % 7 === 0 ? 0 : 7 - (cells.length % 7);
    for (let nextDay = 1; nextDay <= remaining; nextDay++) {
      const d = new Date(calendarViewYear, calendarViewMonth + 1, nextDay);
      cells.push({
        ymd: toYmd(d.getFullYear(), d.getMonth(), d.getDate()),
        dayNum: nextDay,
        inCurrentMonth: false,
        weekdayIdx: d.getDay(),
      });
    }

    return cells;
  }, [calendarViewYear, calendarViewMonth]);

  const activeMonthYmForHighlight = useMemo(() => {
    if (selectedDate || dateRangeFrom || dateRangeTo) return '';
    if (selectedMonth === 'THIS_MONTH') return currentYm;
    if (selectedMonth === 'LAST_MONTH') return lastYm;
    if (/^\d{4}-\d{2}$/.test(selectedMonth)) return selectedMonth;
    return '';
  }, [selectedMonth, selectedDate, dateRangeFrom, dateRangeTo, currentYm, lastYm]);

  const calendarYearOptions = useMemo(() => {
    const baseYear = now.getFullYear();
    const set = new Set<number>([baseYear - 2, baseYear - 1, baseYear, baseYear + 1, baseYear + 2, calendarViewYear]);
    availableMonths.forEach((ym) => {
      const y = parseInt(ym.split('-')[0], 10);
      if (!isNaN(y)) set.add(y);
    });
    return Array.from(set).sort((a, b) => b - a);
  }, [availableMonths, calendarViewYear]);

  // Close calendar popover on outside click
  useEffect(() => {
    if (!isCalendarOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const inContainer = calendarContainerRef.current?.contains(target);
      const inQuickToggle = calendarQuickToggleRef.current?.contains(target);
      if (!inContainer && !inQuickToggle) {
        setIsCalendarOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isCalendarOpen]);

  const isBdmRole =
    String(currentUser?.role || '').toUpperCase() === 'BDM' ||
    /^balaji@/i.test(String(currentUser?.email || '').trim());

  // Load user on mount
  useEffect(() => {
    const user = getStoredUser();
    setCurrentUser(user);
    if (user?.role === 'BDM' || /^balaji@/i.test(String(user?.email || '').trim())) {
      setViewMyOnly(true);
      setSelectedBdm(user.name || 'ALL');
    }
    api
      .getCurrentUser()
      .then((res: any) => {
        if (res?.user) {
          setCurrentUser(res.user);
          if (res.user.role === 'BDM' || /^balaji@/i.test(String(res.user.email || '').trim())) {
            setViewMyOnly(true);
            setSelectedBdm(res.user.name || 'ALL');
          }
        }
      })
      .catch(() => {});
  }, []);

  // Fetch quotations list
  const fetchQuotations = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (searchTerm.trim()) params.search = searchTerm.trim();
      // Strictly enforce BDM isolation: never send other BDM filters or `all=true` for BDM role
      if (!isBdmRole && selectedBdm !== 'ALL') {
        params.bdmName = selectedBdm;
      }
      if (selectedDate) {
        params.fromDate = selectedDate;
        params.toDate = selectedDate;
      } else if (dateRangeFrom || dateRangeTo) {
        if (dateRangeFrom) params.fromDate = dateRangeFrom;
        if (dateRangeTo) params.toDate = dateRangeTo;
        else if (dateRangeFrom) params.toDate = dateRangeFrom;
      } else if (selectedMonth !== 'ALL') {
        params.month = selectedMonth;
      }
      if (selectedStage !== 'ALL' && selectedStage !== 'APPROVED') {
        params.stage = Number(selectedStage);
      }
      if (selectedStatus !== 'ALL') params.status = selectedStatus;

      const res = await api.quotations.getBdmStageWiseQuotations(params);
      if (res?.success) {
        setQuotations(res.data || []);
        if (res.metrics) setMetrics(res.metrics);
        if (res.availableBdms) setAvailableBdms(res.availableBdms);
        if (res.availableMonths) setAvailableMonths(res.availableMonths);
        if (res.quotationDateCounts) {
          setQuotationDateCounts(res.quotationDateCounts);
        } else if (Array.isArray(res.data) && !hasDateFilterActive) {
          const fallbackCounts: Record<string, number> = {};
          res.data.forEach((q: any) => {
            const dt = q.createdAt || q.updatedAt;
            if (!dt) return;
            const d = new Date(dt);
            if (isNaN(d.getTime())) return;
            const k = toYmd(d.getFullYear(), d.getMonth(), d.getDate());
            fallbackCounts[k] = (fallbackCounts[k] || 0) + 1;
          });
          setQuotationDateCounts(fallbackCounts);
        }
      } else {
        toast.error(res?.message || 'Failed to load BDM quotations');
      }
    } catch (err: any) {
      console.error('Fetch quotations error:', err);
      toast.error(err.message || 'Error loading quotations pipeline');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQuotations();
  }, [searchTerm, selectedBdm, selectedStage, selectedStatus, selectedMonth, selectedDate, dateRangeFrom, dateRangeTo, viewMyOnly]);

  // Client-side stage filter for 'APPROVED'
  const filteredQuotations = useMemo(() => {
    if (selectedStage === 'APPROVED') {
      return quotations.filter(
        (q) => q.latestStatus === 'CRM_APPROVED' || q.stages?.stage4?.status === 'CRM_APPROVED' || q.stages?.stage3?.status === 'CRM_APPROVED'
      );
    }
    return quotations;
  }, [quotations, selectedStage]);

  // Handle CRM Approval right from the pipeline
  const handleCrmApprove = async (offerNo: string) => {
    setApprovingOfferNo(offerNo);
    try {
      const isBdm = currentUser?.role === 'BDM';
      if (isBdm) {
        const res = await api.quotations.requestApproval({
          offerNo,
          bdmId: currentUser?.id || currentUser?._id,
          bdmName: currentUser?.name,
          bdmPhone: currentUser?.phone,
        });
        if (res?.success) {
          toast.success('Approval request sent to CRM & Admin on Reminders!');
          fetchQuotations();
        } else {
          toast.error(res?.message || 'Failed to request approval');
        }
      } else {
        const res = await api.quotations.crmApprove({ offerNo });
        if (res?.success) {
          if (res.requestSent) {
            toast.success('Approval request sent to CRM & Admin on Reminders!');
          } else {
            toast.success(
              `Quotation Approved! New Customer ${res.customer?.customerId} and Project ${res.project?.projectId} created in CRM.`,
              { duration: 6000 }
            );
          }
          fetchQuotations();
        } else {
          toast.error(res?.message || 'Failed to approve quotation');
        }
      }
    } catch (err: any) {
      toast.error(err.message || 'Error processing approval');
    } finally {
      setApprovingOfferNo(null);
    }
  };

  // Delete entire quotation group (all stages) — strictly Ashiqur Rahman only
  const handleDeleteQuotationGroup = async (baseOfferNo: string, customerName: string) => {
    if (!canDeleteQuotation) return;
    if (
      !confirm(
        `Delete quotation ${baseOfferNo} (${customerName}) and all of its stages? This action cannot be undone.`
      )
    ) {
      return;
    }
    setDeletingKey(`base:${baseOfferNo}`);
    try {
      const res = await api.quotations.deleteByBaseOfferNo(baseOfferNo);
      if (res?.success) {
        toast.success(res.message || `Deleted quotation ${baseOfferNo}`);
        fetchQuotations();
      } else {
        toast.error(res?.message || 'Failed to delete quotation');
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete quotation');
    } finally {
      setDeletingKey(null);
    }
  };

  // Delete a single quotation stage — strictly Ashiqur Rahman only
  const handleDeleteQuotationStage = async (stageId: string, offerNo: string, stageNum: number) => {
    if (!canDeleteQuotation || !stageId) return;
    if (!confirm(`Delete Stage ${stageNum} (${offerNo})? This action cannot be undone.`)) {
      return;
    }
    setDeletingKey(`stage:${stageId}`);
    try {
      const res = await api.quotations.deleteStage(stageId);
      if (res?.success) {
        toast.success(res.message || `Deleted Stage ${stageNum} (${offerNo})`);
        fetchQuotations();
      } else {
        toast.error(res?.message || 'Failed to delete quotation stage');
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete quotation stage');
    } finally {
      setDeletingKey(null);
    }
  };

  // Handle WhatsApp Send Dispatch
  const handleSendWhatsAppSubmit = async () => {
    if (!waPhone || waPhone.replace(/\D/g, '').length < 10) {
      toast.error('Please enter a valid 10-digit WhatsApp number');
      return;
    }

    setIsSendingWa(true);
    try {
      const res = await api.quotations.sendWhatsApp({
        offerNo: waOfferNo,
        stage: waStage,
        customerPhone: waPhone,
        customerName: waCustomerName,
      });

      if (res?.success) {
        toast.success(`Quotation PDF dispatched to ${waPhone} via WhatsApp!`);
        setShowWhatsAppModal(false);
        fetchQuotations();
      } else {
        toast.error(res?.message || 'Failed to send WhatsApp quotation');
      }
    } catch (err: any) {
      toast.error(err.message || 'Error sending WhatsApp quotation');
    } finally {
      setIsSendingWa(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`Copied "${text}" to clipboard`);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans pb-16">
      {/* Top Banner & Breadcrumb */}
      <div className="border-b border-slate-800/80 bg-slate-900/60 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-sky-600 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-sky-900/40">
              <Briefcase className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-lg font-black text-white tracking-tight">
                  BDM Quotations Pipeline
                </h1>
                <span className="text-[10px] font-mono font-bold bg-sky-500/20 text-sky-300 px-2.5 py-0.5 rounded-full border border-sky-500/30">
                  Stage-Wise View
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Manage and track customer quotes across Stage 1 (Initial: -1), Stage 2 (Negotiation: -2), Stage 3 (Negotiation 2: -3), and Stage 4 (Final & CRM: -4).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={fetchQuotations}
              disabled={loading}
              className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer border border-slate-700/80"
              title="Refresh Pipeline"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            <Link
              href="/quotations"
              className="px-4 py-2 bg-gradient-to-r from-teal-500 to-emerald-600 hover:from-teal-400 hover:to-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-md shadow-teal-950/50 active:scale-95 transition-all"
            >
              <Plus className="w-4 h-4" />
              <span>Create Quotation</span>
            </Link>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 w-full">
        {/* KPI Metrics Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {/* Total Quotations */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-slate-400 text-[11px] font-bold">
              <span>Total Quotes</span>
              <FileText className="w-3.5 h-3.5 text-sky-400" />
            </div>
            <div className="text-xl sm:text-2xl font-black text-white">
              {metrics.totalBaseQuotations || 0}
            </div>
            <div className="text-[10px] text-slate-500">
              {isBdmRole ? 'Your created quotations' : 'Across all customers'}
            </div>
          </div>

          {/* Stage 1 Count */}
          <div className="bg-slate-900/90 border border-blue-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-blue-300 text-[11px] font-bold">
              <span>Stage 1 (Initial)</span>
              <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse"></span>
            </div>
            <div className="text-xl sm:text-2xl font-black text-blue-400">
              {metrics.totalStage1 || 0}
            </div>
            <div className="text-[10px] text-slate-500">Initial Proposals (-1)</div>
          </div>

          {/* Stage 2 Count */}
          <div className="bg-slate-900/90 border border-amber-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-amber-300 text-[11px] font-bold">
              <span>Stage 2 (Neg.)</span>
              <span className="w-2 h-2 rounded-full bg-amber-400"></span>
            </div>
            <div className="text-xl sm:text-2xl font-black text-amber-400">
              {metrics.totalStage2 || 0}
            </div>
            <div className="text-[10px] text-slate-500">Under Negotiation (-2)</div>
          </div>

          {/* Stage 3 Count */}
          <div className="bg-slate-900/90 border border-indigo-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-indigo-300 text-[11px] font-bold">
              <span>Stage 3 (Neg. 2)</span>
              <span className="w-2 h-2 rounded-full bg-indigo-400"></span>
            </div>
            <div className="text-xl sm:text-2xl font-black text-indigo-400">
              {metrics.totalStage3 || 0}
            </div>
            <div className="text-[10px] text-slate-500">Negotiation 2 (-3)</div>
          </div>

          {/* Stage 4 Count */}
          <div className="bg-slate-900/90 border border-teal-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-teal-300 text-[11px] font-bold">
              <span>Stage 4 (Final)</span>
              <span className="w-2 h-2 rounded-full bg-teal-400"></span>
            </div>
            <div className="text-xl sm:text-2xl font-black text-teal-400">
              {metrics.totalStage4 || 0}
            </div>
            <div className="text-[10px] text-slate-500">Commercial Finalized (-4)</div>
          </div>

          {/* CRM Approved */}
          <div className="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-emerald-300 text-[11px] font-bold">
              <span>CRM Approved</span>
              <Award className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <div className="text-xl sm:text-2xl font-black text-emerald-400">
              {metrics.totalCrmApproved || 0}
            </div>
            <div className="text-[10px] text-slate-500">Converted to Customers & Projects</div>
          </div>

          {/* Pipeline Value */}
          <div className="bg-gradient-to-br from-slate-900 to-indigo-950/60 border border-indigo-500/30 rounded-2xl p-3.5 shadow-sm space-y-1">
            <div className="flex items-center justify-between text-indigo-300 text-[11px] font-bold">
              <span>Pipeline Value</span>
              <DollarSign className="w-3.5 h-3.5 text-indigo-400" />
            </div>
            <div className="text-lg sm:text-xl font-black text-indigo-300 truncate">
              ₹{(metrics.totalPipelineValue || 0).toLocaleString('en-IN')}
            </div>
            <div className="text-[10px] text-slate-500">Active contract total</div>
          </div>
        </div>

        {/* Filters & Search Toolbar */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by customer name, phone, city, offer code..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white text-xs font-bold"
                >
                  ✕
                </button>
              )}
            </div>

            {/* BDM Selector Dropdown (Hidden for BDM role — strictly scoped to own quotations only) */}
            {isBdmRole ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-sky-600/15 border border-sky-500/40 text-xs font-bold text-sky-200 whitespace-nowrap">
                <User className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>My Quotations Only{currentUser?.name ? ` (${currentUser.name})` : ''}</span>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-slate-400 whitespace-nowrap flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-sky-400" />
                  <span>BDM Rep:</span>
                </label>
                <select
                  value={selectedBdm}
                  onChange={(e) => setSelectedBdm(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">All BDM Representatives</option>
                  {availableBdms.map((b) => (
                    <option key={b._id} value={b.name}>
                      {b.name} ({b.phone || 'BDM'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Status Dropdown */}
            <div className="flex items-center gap-2">
              <label className="text-xs font-bold text-slate-400 whitespace-nowrap">
                Status:
              </label>
              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-sky-500 cursor-pointer"
              >
                <option value="ALL">All Statuses</option>
                <option value="DRAFT">Draft</option>
                <option value="SENT_TO_CUSTOMER">Sent to Customer (WhatsApp)</option>
                <option value="FINALIZED">Finalized</option>
                <option value="CRM_APPROVED">CRM Approved ✅</option>
              </select>
            </div>

            {/* Interactive Calendar Filter Trigger (Month, Day & Date) */}
            <div className="relative" ref={calendarContainerRef}>
              <button
                type="button"
                onClick={() => setIsCalendarOpen((prev) => !prev)}
                className={`w-full lg:w-auto flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  hasDateFilterActive
                    ? 'bg-indigo-600/25 border-indigo-400/60 text-indigo-100 shadow-sm shadow-indigo-950/50'
                    : 'bg-slate-950 border-slate-800 text-slate-200 hover:border-indigo-500/60 hover:text-white'
                }`}
                title="Open Calendar Filter (Month, Day & Date)"
              >
                <span className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="whitespace-nowrap">{activeCalendarSummaryLabel}</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    isCalendarOpen ? 'rotate-180 text-indigo-300' : ''
                  }`}
                />
              </button>

              {/* Calendar Popover showing Month, Day (Sun-Sat), and Date (1-31) */}
              {isCalendarOpen && (
                <div className="absolute left-0 lg:left-auto lg:right-0 top-full mt-2 z-50 w-[330px] sm:w-[360px] max-w-[calc(100vw-2rem)] bg-slate-900 border border-slate-700/90 rounded-2xl shadow-2xl shadow-black/70 p-4 space-y-3.5 animate-fade-in">
                  {/* Calendar Top Header & Mode Switcher */}
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-indigo-400" />
                      <span className="text-xs font-black text-white tracking-tight">
                        Calendar Filter
                      </span>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800 text-[10px] font-bold">
                      {[
                        { id: 'date', label: 'Day / Date' },
                        { id: 'month', label: 'Month' },
                        { id: 'range', label: 'Range' },
                      ].map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            const nextMode = mode.id as 'date' | 'month' | 'range';
                            setCalendarMode(nextMode);
                            if (nextMode === 'month') {
                              selectWholeMonth(
                                `${calendarViewYear}-${String(calendarViewMonth + 1).padStart(2, '0')}`
                              );
                            }
                          }}
                          className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                            calendarMode === mode.id
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Month & Year Navigation Controls */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handlePrevCalendarMonth}
                      className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition-colors cursor-pointer"
                      title="Previous Month"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <div className="flex items-center gap-1.5 flex-1 justify-center">
                      <select
                        value={calendarViewMonth}
                        onChange={(e) => {
                          const mIdx = Number(e.target.value);
                          setCalendarViewMonth(mIdx);
                          if (calendarMode === 'month') {
                            selectWholeMonth(`${calendarViewYear}-${String(mIdx + 1).padStart(2, '0')}`);
                          }
                        }}
                        className="bg-slate-950 border border-slate-700/80 rounded-lg px-2 py-1 text-xs font-bold text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        {MONTH_NAMES.map((mName, idx) => (
                          <option key={mName} value={idx}>
                            {mName}
                          </option>
                        ))}
                      </select>

                      <select
                        value={calendarViewYear}
                        onChange={(e) => {
                          const yr = Number(e.target.value);
                          setCalendarViewYear(yr);
                          if (calendarMode === 'month') {
                            selectWholeMonth(`${yr}-${String(calendarViewMonth + 1).padStart(2, '0')}`);
                          }
                        }}
                        className="bg-slate-950 border border-slate-700/80 rounded-lg px-2 py-1 text-xs font-bold text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        {calendarYearOptions.map((yr) => (
                          <option key={yr} value={yr}>
                            {yr}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      onClick={handleNextCalendarMonth}
                      className="p-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition-colors cursor-pointer"
                      title="Next Month"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Weekday (Day) Column Headers */}
                  <div className="grid grid-cols-7 gap-1 text-center">
                    {WEEKDAY_NAMES.map((wd, idx) => (
                      <div
                        key={wd}
                        className={`text-[10px] font-extrabold uppercase tracking-wider py-1 ${
                          idx === 0 || idx === 6 ? 'text-amber-400/90' : 'text-slate-400'
                        }`}
                      >
                        {wd}
                      </div>
                    ))}
                  </div>

                  {/* Calendar Dates Grid (1..31) */}
                  <div className="grid grid-cols-7 gap-1">
                    {calendarGridCells.map((cell) => {
                      const count = quotationDateCounts[cell.ymd] || 0;
                      const isToday = cell.ymd === todayYmd;
                      const isSelectedSingle = selectedDate === cell.ymd;
                      const isRangeStart = Boolean(dateRangeFrom) && cell.ymd === dateRangeFrom;
                      const isRangeEnd = Boolean(dateRangeTo) && cell.ymd === dateRangeTo;
                      const isInRange =
                        Boolean(dateRangeFrom && dateRangeTo) &&
                        cell.ymd > dateRangeFrom &&
                        cell.ymd < dateRangeTo;
                      const cellYm = cell.ymd.slice(0, 7);
                      const isInSelectedMonth =
                        Boolean(activeMonthYmForHighlight) && cell.inCurrentMonth && cellYm === activeMonthYmForHighlight;

                      return (
                        <button
                          key={cell.ymd}
                          type="button"
                          onClick={() => handleCalendarDayClick(cell.ymd)}
                          title={`${formatLongDayDate(cell.ymd)}${count > 0 ? ` — ${count} quotation(s)` : ''}`}
                          className={`relative h-9 rounded-xl flex flex-col items-center justify-center text-xs font-bold transition-all cursor-pointer ${
                            isSelectedSingle || isRangeStart || isRangeEnd
                              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/60 ring-2 ring-indigo-400/70'
                              : isInRange
                              ? 'bg-indigo-500/25 text-indigo-100 border border-indigo-500/40'
                              : isInSelectedMonth
                              ? 'bg-indigo-950/60 text-indigo-100 border border-indigo-700/40 hover:bg-indigo-600 hover:text-white'
                              : cell.inCurrentMonth
                              ? 'bg-slate-950/80 text-slate-200 hover:bg-slate-800 hover:text-white border border-slate-800/70'
                              : 'text-slate-600 hover:text-slate-400 hover:bg-slate-800/40'
                          } ${isToday && !isSelectedSingle && !isRangeStart && !isRangeEnd ? 'ring-1 ring-emerald-400/80' : ''}`}
                        >
                          <span className="leading-none">{cell.dayNum}</span>
                          {count > 0 && (
                            <span
                              className={`mt-0.5 text-[8px] leading-none font-black px-1 rounded-full ${
                                isSelectedSingle || isRangeStart || isRangeEnd
                                  ? 'bg-white/25 text-white'
                                  : 'bg-emerald-500/25 text-emerald-300'
                              }`}
                            >
                              {count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Selection Info (Shows Month, Day & Date) */}
                  <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-[11px] flex items-center justify-between gap-2">
                    <div className="truncate">
                      <span className="text-slate-400 mr-1">Selected:</span>
                      <strong className="text-indigo-200 font-bold">
                        {selectedDate
                          ? formatLongDayDate(selectedDate)
                          : dateRangeFrom && dateRangeTo
                          ? `${formatFullDayDate(dateRangeFrom)} → ${formatFullDayDate(dateRangeTo)}`
                          : dateRangeFrom
                          ? `${formatFullDayDate(dateRangeFrom)} → Pick end date`
                          : selectedMonth !== 'ALL'
                          ? `${formatMonthName(selectedMonth)} (Full Month)`
                          : 'All Months & Dates'}
                      </strong>
                    </div>
                    {hasDateFilterActive && (
                      <button
                        type="button"
                        onClick={clearAllDateFilters}
                        className="text-rose-400 hover:text-rose-300 font-bold shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  {/* Quick Shortcuts Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-800 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCalendarMode('date');
                          setCalendarViewYear(now.getFullYear());
                          setCalendarViewMonth(now.getMonth());
                          setDateRangeFrom('');
                          setDateRangeTo('');
                          setSelectedMonth('ALL');
                          setSelectedDate(todayYmd);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-bold cursor-pointer"
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCalendarMode('month');
                          selectWholeMonth(
                            `${calendarViewYear}-${String(calendarViewMonth + 1).padStart(2, '0')}`
                          );
                        }}
                        className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 font-bold cursor-pointer"
                      >
                        Full {MONTH_NAMES[calendarViewMonth].slice(0, 3)} {calendarViewYear}
                      </button>
                      <button
                        type="button"
                        onClick={clearAllDateFilters}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold cursor-pointer"
                      >
                        All Dates
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsCalendarOpen(false)}
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Stage Filter Pills */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/60 text-xs">
            <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mr-1">
              Filter Stage:
            </span>
            {[
              { id: 'ALL', label: 'All Quotations' },
              { id: '1', label: 'Stage 1: Initial Offer (-1)' },
              { id: '2', label: 'Stage 2: Negotiation (-2)' },
              { id: '3', label: 'Stage 3: Negotiation 2 (-3)' },
              { id: '4', label: 'Stage 4: Final Commercial (-4)' },
              { id: 'APPROVED', label: 'CRM Approved Projects' },
            ].map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setSelectedStage(st.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  selectedStage === st.id
                    ? 'bg-sky-600 text-white shadow-md shadow-sky-950/50'
                    : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          {/* Month & Calendar Quick Pills */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/60 text-xs">
            <span className="text-[11px] font-bold text-indigo-300 uppercase tracking-wider mr-1 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-indigo-400" />
              Calendar / Month:
            </span>
            <button
              type="button"
              onClick={clearAllDateFilters}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                !hasDateFilterActive
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50'
                  : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
              }`}
            >
              All Dates
            </button>
            <button
              type="button"
              onClick={() => {
                setCalendarMode('date');
                setCalendarViewYear(now.getFullYear());
                setCalendarViewMonth(now.getMonth());
                setDateRangeFrom('');
                setDateRangeTo('');
                setSelectedMonth('ALL');
                setSelectedDate(todayYmd);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                selectedDate === todayYmd
                  ? 'bg-emerald-600 text-white shadow-md shadow-emerald-950/50'
                  : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              Today ({formatFullDayDate(todayYmd)})
            </button>
            <button
              type="button"
              onClick={() => {
                setCalendarMode('month');
                selectWholeMonth('THIS_MONTH');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                !selectedDate && !dateRangeFrom && (selectedMonth === 'THIS_MONTH' || selectedMonth === currentYm)
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50'
                  : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
              }`}
            >
              This Month ({currentMonthLabel})
            </button>
            <button
              type="button"
              onClick={() => {
                setCalendarMode('month');
                selectWholeMonth('LAST_MONTH');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                !selectedDate && !dateRangeFrom && (selectedMonth === 'LAST_MONTH' || selectedMonth === lastYm)
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50'
                  : 'bg-slate-950 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
              }`}
            >
              Last Month ({lastMonthLabel})
            </button>

            {/* Open Interactive Calendar Button */}
            <div className="flex items-center gap-1.5 sm:ml-auto">
              <button
                ref={calendarQuickToggleRef}
                type="button"
                onClick={() => setIsCalendarOpen((prev) => !prev)}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-500/40 flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5 text-indigo-300" />
                <span>{isCalendarOpen ? 'Hide Calendar' : 'Open Calendar (Month / Day / Date)'}</span>
              </button>
              {hasDateFilterActive && (
                <button
                  type="button"
                  onClick={clearAllDateFilters}
                  className="px-2 py-1.5 text-[11px] font-bold text-rose-400 hover:text-rose-300 bg-rose-950/40 border border-rose-800/50 rounded-xl transition-colors cursor-pointer"
                  title="Clear calendar filter"
                >
                  ✕ Clear
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Active Calendar / Month Filter Badge Banner */}
        {hasDateFilterActive && (
          <div className="flex items-center justify-between p-3.5 bg-gradient-to-r from-indigo-950/60 to-slate-900 border border-indigo-500/30 rounded-2xl text-xs shadow-sm">
            <div className="flex items-center gap-2.5 text-indigo-200">
              <div className="w-7 h-7 rounded-lg bg-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0">
                <Calendar className="w-4 h-4" />
              </div>
              <div>
                <span>
                  Calendar Filter:{' '}
                  <strong className="text-white font-black">
                    {selectedDate
                      ? formatLongDayDate(selectedDate)
                      : dateRangeFrom && dateRangeTo
                      ? `${formatFullDayDate(dateRangeFrom)} – ${formatFullDayDate(dateRangeTo)}`
                      : dateRangeFrom
                      ? `From ${formatFullDayDate(dateRangeFrom)}`
                      : formatMonthName(selectedMonth)}
                  </strong>
                </span>
                <span className="text-slate-400 text-[11px] ml-2">
                  ({filteredQuotations.length} {filteredQuotations.length === 1 ? 'Quotation' : 'Quotations'} • Pipeline: ₹{(metrics.totalPipelineValue || 0).toLocaleString('en-IN')})
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={clearAllDateFilters}
              className="px-3 py-1.5 bg-indigo-900/60 hover:bg-indigo-800 text-indigo-200 rounded-xl text-xs font-bold border border-indigo-700/60 transition-colors cursor-pointer"
            >
              ✕ Reset Filter
            </button>
          </div>
        )}

        {/* Customer Quotation Stage Cards List */}
        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center space-y-3 text-slate-400">
            <Loader2 className="w-8 h-8 animate-spin text-sky-500" />
            <p className="text-xs font-semibold">Loading stage-wise quotations...</p>
          </div>
        ) : filteredQuotations.length === 0 ? (
          <div className="py-16 bg-slate-900/60 border border-dashed border-slate-800 rounded-3xl text-center space-y-4 p-8">
            <div className="w-14 h-14 bg-slate-800 rounded-2xl flex items-center justify-center mx-auto text-slate-500">
              <Briefcase className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-white">No Quotations Found</h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                No quotations match your current search or filter criteria. Create your first customer quotation in the studio!
              </p>
            </div>
            <Link
              href="/quotations"
              className="inline-flex items-center gap-2 px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-sky-900/40"
            >
              <Plus className="w-4 h-4" />
              <span>Create Quotation Now</span>
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredQuotations.map((item) => {
              const s1 = item.stages?.stage1;
              const s2 = item.stages?.stage2;
              const s3 = item.stages?.stage3;
              const s4 = item.stages?.stage4;
              const isApproved = item.latestStatus === 'CRM_APPROVED' || s4?.status === 'CRM_APPROVED' || s3?.status === 'CRM_APPROVED';

              return (
                <div
                  key={item.baseOfferNo}
                  className={`bg-slate-900/90 border rounded-2xl p-4 sm:p-5 transition-all shadow-sm space-y-4 hover:border-slate-700 ${
                    isApproved
                      ? 'border-emerald-500/40 shadow-emerald-950/20'
                      : item.highestStage === 4
                      ? 'border-teal-500/30'
                      : item.highestStage === 3
                      ? 'border-indigo-500/30'
                      : item.highestStage === 2
                      ? 'border-amber-500/30'
                      : 'border-slate-800'
                  }`}
                >
                  {/* Card Header: Customer Info & Base Code */}
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm sm:text-base font-black text-white">
                          {item.customerName || 'Valued Customer'}
                        </span>
                        {item.customerCity && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 bg-slate-800 px-2.5 py-0.5 rounded-full">
                            <MapPin className="w-3 h-3 text-sky-400" />
                            {item.customerCity}
                          </span>
                        )}
                        {/* Current Highest Stage Pill */}
                        <span
                          className={`text-[10px] font-bold font-mono px-2.5 py-0.5 rounded-full border ${
                            isApproved
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : item.highestStage === 4
                              ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                              : item.highestStage === 3
                              ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40'
                              : item.highestStage === 2
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                              : 'bg-blue-500/20 text-blue-300 border-blue-500/40'
                          }`}
                        >
                          {isApproved
                            ? 'CRM Approved ✅'
                            : item.highestStage === 4
                            ? 'Stage 4: Final Commercial'
                            : item.highestStage === 3
                            ? 'Stage 3: Negotiation 2'
                            : item.highestStage === 2
                            ? 'Stage 2: Negotiation Active'
                            : 'Stage 1: Initial Offer'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                        {/* Phone with WhatsApp link */}
                        {item.customerPhone ? (
                          <a
                            href={`https://wa.me/${item.customerPhone.replace(/\D/g, '')}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-medium"
                          >
                            <Phone className="w-3 h-3" />
                            <span>{item.customerPhone}</span>
                          </a>
                        ) : (
                          <span className="text-slate-500">No phone provided</span>
                        )}

                        {/* Model & Stops info */}
                        <span className="text-slate-600">•</span>
                        <span>
                          Model: <strong className="text-slate-200">{item.elevatorModel}</strong> ({item.noOfStops})
                        </span>

                        {/* BDM Representative */}
                        <span className="text-slate-600">•</span>
                        <span className="inline-flex items-center gap-1 text-sky-400">
                          <User className="w-3 h-3" />
                          <span>BDM: {item.bdmName}</span>
                        </span>

                        {/* Date Created / Updated (Day, Date, Month, Year) */}
                        <span className="text-slate-600">•</span>
                        <span className="inline-flex items-center gap-1 text-indigo-300 font-medium bg-indigo-950/40 px-2 py-0.5 rounded-md border border-indigo-800/40">
                          <Calendar className="w-3 h-3 text-indigo-400" />
                          <span>
                            {new Date(item.createdAt || item.updatedAt).toLocaleDateString('en-IN', {
                              weekday: 'short',
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        </span>
                      </div>
                    </div>

                    {/* Base Offer Code & Actions */}
                    <div className="flex items-center gap-2 self-start md:self-auto">
                      <div
                        onClick={() => copyToClipboard(item.baseOfferNo)}
                        className="bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800 text-xs font-mono font-bold text-slate-300 flex items-center gap-2 cursor-pointer hover:border-slate-700"
                        title="Click to copy base offer code"
                      >
                        <span>{item.baseOfferNo}</span>
                        <Copy className="w-3 h-3 text-slate-500" />
                      </div>

                      {/* Export Excel Button */}
                      <a
                        href={api.quotations.getExportExcelUrl(item.baseOfferNo)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-2 bg-emerald-950/60 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-800/80 rounded-xl transition-colors cursor-pointer"
                        title="Download Stage 1 vs 2 vs 3 vs 4 Comparison Excel (.xlsx)"
                      >
                        <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                      </a>

                      {/* Delete Quotation Group Button (Ashiqur Rahman only) */}
                      {canDeleteQuotation && (
                        <button
                          type="button"
                          onClick={() => handleDeleteQuotationGroup(item.baseOfferNo, item.customerName)}
                          disabled={deletingKey === `base:${item.baseOfferNo}`}
                          className="p-2 bg-rose-950/70 hover:bg-rose-900/90 text-rose-300 border border-rose-800/80 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                          title="Delete this quotation and all its stages (Ashiqur Rahman only)"
                        >
                          {deletingKey === `base:${item.baseOfferNo}` ? (
                            <Loader2 className="w-4 h-4 animate-spin text-rose-300" />
                          ) : (
                            <Trash2 className="w-4 h-4 text-rose-400" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 4-STAGE VISUAL PROGRESS PIPELINE */}
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                    {/* STAGE 1: INITIAL OFFER */}
                    <div
                      className={`p-3.5 rounded-xl border space-y-2.5 transition-all ${
                        s1
                          ? 'bg-blue-950/20 border-blue-500/30'
                          : 'bg-slate-950/40 border-slate-800/80 opacity-60'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-black flex items-center justify-center">
                            1
                          </span>
                          <span className="text-xs font-bold text-white">Stage 1: Initial</span>
                        </div>
                        {s1 ? (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30">
                            {s1.status}
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">Not Created</span>
                        )}
                      </div>

                      {s1 ? (
                        <div className="space-y-1.5 text-xs">
                          <div className="text-[11px] font-mono font-bold text-blue-200">
                            {s1.offerNo}
                          </div>
                          <div className="text-sm font-extrabold text-white">
                            ₹{s1.grandTotal.toLocaleString('en-IN')}{' '}
                            <span className="text-[10px] text-slate-400 font-normal">
                              (Incl. 18% GST)
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Saved:{' '}
                            {new Date(s1.updatedAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </div>

                          <div className="pt-2 flex items-center gap-1.5">
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s1.offerNo)}&stage=1`}
                              className="flex-1 py-1 px-2.5 bg-blue-600/80 hover:bg-blue-600 text-white rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Studio</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setWaOfferNo(s1.offerNo);
                                setWaStage(1);
                                setWaCustomerName(item.customerName);
                                setWaPhone(item.customerPhone || '');
                                setShowWhatsAppModal(true);
                              }}
                              className="p-1 px-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                              title="Send Stage 1 PDF via WhatsApp"
                            >
                              <Send className="w-3 h-3" />
                            </button>
                            {canDeleteQuotation && s1._id && (
                              <button
                                type="button"
                                onClick={() => handleDeleteQuotationStage(s1._id, s1.offerNo, 1)}
                                disabled={deletingKey === `stage:${s1._id}`}
                                className="p-1 px-2 bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/70 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                title="Delete Stage 1 (Ashiqur Rahman only)"
                              >
                                {deletingKey === `stage:${s1._id}` ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 text-center">
                          <Link
                            href={`/quotations?offerNo=${encodeURIComponent(item.baseOfferNo)}-1&stage=1`}
                            className="text-xs text-sky-400 hover:underline font-semibold"
                          >
                            + Start Stage 1
                          </Link>
                        </div>
                      )}
                    </div>

                    {/* STAGE 2: NEGOTIATION */}
                    <div
                      className={`p-3.5 rounded-xl border space-y-2.5 transition-all ${
                        s2
                          ? 'bg-amber-950/20 border-amber-500/30'
                          : 'bg-slate-950/40 border-slate-800/80'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="w-5 h-5 rounded-full bg-amber-600 text-white text-[10px] font-black flex items-center justify-center">
                            2
                          </span>
                          <span className="text-xs font-bold text-white">Stage 2: Neg.</span>
                        </div>
                        {s2 ? (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            {s2.status}
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">Pending</span>
                        )}
                      </div>

                      {s2 ? (
                        <div className="space-y-1.5 text-xs">
                          <div className="text-[11px] font-mono font-bold text-amber-200">
                            {s2.offerNo}
                          </div>
                          <div className="flex items-center justify-between">
                            <div className="text-sm font-extrabold text-white">
                              ₹{s2.grandTotal.toLocaleString('en-IN')}
                            </div>
                            {/* Price difference vs Stage 1 */}
                            {s1 && (
                              <span
                                className={`text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
                                  s2.grandTotal < s1.grandTotal
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : s2.grandTotal > s1.grandTotal
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {s2.grandTotal === s1.grandTotal
                                  ? 'No variance'
                                  : s2.grandTotal < s1.grandTotal
                                  ? `-₹${(s1.grandTotal - s2.grandTotal).toLocaleString('en-IN')}`
                                  : `+₹${(s2.grandTotal - s1.grandTotal).toLocaleString('en-IN')}`}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Updated:{' '}
                            {new Date(s2.updatedAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </div>

                          <div className="pt-2 flex items-center gap-1.5">
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s2.offerNo)}&stage=2`}
                              className="flex-1 py-1 px-2.5 bg-amber-600/80 hover:bg-amber-600 text-white rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Studio</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setWaOfferNo(s2.offerNo);
                                setWaStage(2);
                                setWaCustomerName(item.customerName);
                                setWaPhone(item.customerPhone || '');
                                setShowWhatsAppModal(true);
                              }}
                              className="p-1 px-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                              title="Send Stage 2 PDF via WhatsApp"
                            >
                              <Send className="w-3 h-3" />
                            </button>
                            {canDeleteQuotation && s2._id && (
                              <button
                                type="button"
                                onClick={() => handleDeleteQuotationStage(s2._id, s2.offerNo, 2)}
                                disabled={deletingKey === `stage:${s2._id}`}
                                className="p-1 px-2 bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/70 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                title="Delete Stage 2 (Ashiqur Rahman only)"
                              >
                                {deletingKey === `stage:${s2._id}` ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 text-center">
                          {s1 ? (
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s1.offerNo)}&stage=2`}
                              className="text-xs text-amber-400 hover:text-amber-300 font-bold inline-flex items-center gap-1 bg-amber-950/40 border border-amber-800/80 px-2.5 py-1 rounded-lg"
                            >
                              <span>+ Start Negotiation (-2)</span>
                              <ArrowRight className="w-3 h-3" />
                            </Link>
                          ) : (
                            <span className="text-[11px] text-slate-500">Requires Stage 1</span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* STAGE 3: NEGOTIATION 2 */}
                    <div
                      className={`p-3.5 rounded-xl border space-y-2.5 transition-all ${
                        s3
                          ? 'bg-indigo-950/20 border-indigo-500/30'
                          : 'bg-slate-950/40 border-slate-800/80'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-black flex items-center justify-center">
                            3
                          </span>
                          <span className="text-xs font-bold text-white">Stage 3: Neg. 2</span>
                        </div>
                        {s3 ? (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                            {s3.status}
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">Pending</span>
                        )}
                      </div>

                      {s3 ? (
                        <div className="space-y-1.5 text-xs">
                          <div className="text-[11px] font-mono font-bold text-indigo-200">
                            {s3.offerNo}
                          </div>
                          <div className="flex items-center justify-between">
                            <div className="text-sm font-extrabold text-white">
                              ₹{s3.grandTotal.toLocaleString('en-IN')}
                            </div>
                            {/* Price difference vs Stage 2 */}
                            {s2 && (
                              <span
                                className={`text-[10px] font-bold font-mono px-1.5 py-0.5 rounded ${
                                  s3.grandTotal < s2.grandTotal
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : s3.grandTotal > s2.grandTotal
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-800 text-slate-400'
                                }`}
                              >
                                {s3.grandTotal === s2.grandTotal
                                  ? 'No variance'
                                  : s3.grandTotal < s2.grandTotal
                                  ? `-₹${(s2.grandTotal - s3.grandTotal).toLocaleString('en-IN')}`
                                  : `+₹${(s3.grandTotal - s2.grandTotal).toLocaleString('en-IN')}`}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            Updated:{' '}
                            {new Date(s3.updatedAt).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </div>

                          <div className="pt-2 flex items-center gap-1.5">
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s3.offerNo)}&stage=3`}
                              className="flex-1 py-1 px-2.5 bg-indigo-600/80 hover:bg-indigo-600 text-white rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Studio</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                setWaOfferNo(s3.offerNo);
                                setWaStage(3);
                                setWaCustomerName(item.customerName);
                                setWaPhone(item.customerPhone || '');
                                setShowWhatsAppModal(true);
                              }}
                              className="p-1 px-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                              title="Send Stage 3 PDF via WhatsApp"
                            >
                              <Send className="w-3 h-3" />
                            </button>
                            {canDeleteQuotation && s3._id && (
                              <button
                                type="button"
                                onClick={() => handleDeleteQuotationStage(s3._id, s3.offerNo, 3)}
                                disabled={deletingKey === `stage:${s3._id}`}
                                className="p-1 px-2 bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/70 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                title="Delete Stage 3 (Ashiqur Rahman only)"
                              >
                                {deletingKey === `stage:${s3._id}` ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 text-center">
                          {s2 ? (
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s2.offerNo)}&stage=3`}
                              className="text-xs text-indigo-400 hover:text-indigo-300 font-bold inline-flex items-center gap-1 bg-indigo-950/40 border border-indigo-800/80 px-2.5 py-1 rounded-lg"
                            >
                              <span>+ Start Neg. 2 (-3)</span>
                              <ArrowRight className="w-3 h-3" />
                            </Link>
                          ) : (
                            <span className="text-[11px] text-slate-500">Requires Stage 2</span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* STAGE 4: FINAL & CRM APPROVAL */}
                    <div
                      className={`p-3.5 rounded-xl border space-y-2.5 transition-all ${
                        s4
                          ? isApproved
                            ? 'bg-emerald-950/30 border-emerald-500/50 shadow-inner'
                            : 'bg-teal-950/20 border-teal-500/30'
                          : 'bg-slate-950/40 border-slate-800/80'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="w-5 h-5 rounded-full bg-teal-600 text-white text-[10px] font-black flex items-center justify-center">
                            4
                          </span>
                          <span className="text-xs font-bold text-white">Stage 4: Final CRM</span>
                        </div>
                        {s4 ? (
                          <span
                            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${
                              isApproved
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                : 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                            }`}
                          >
                            {isApproved ? 'CRM_APPROVED ✅' : s4.status}
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">Pending</span>
                        )}
                      </div>

                      {s4 ? (
                        <div className="space-y-1.5 text-xs">
                          <div className="text-[11px] font-mono font-bold text-teal-200">
                            {s4.offerNo}
                          </div>
                          <div className="text-sm font-extrabold text-white">
                            ₹{s4.grandTotal.toLocaleString('en-IN')}{' '}
                            <span className="text-[10px] text-slate-400 font-normal">
                              (Contract Value)
                            </span>
                          </div>
                          {Number((s4 as any).totalDiscount || 0) > 0 && Number((s4 as any).totalSpecial || 0) > 0 && (
                            <div className="rounded-lg bg-slate-950/60 border border-teal-500/30 px-2.5 py-1.5 text-[10.5px] leading-snug space-y-0.5">
                              <div className="text-slate-200">
                                Special Price: Rs. {Number((s4 as any).totalSpecial).toLocaleString('en-IN')}
                              </div>
                              <div className="text-rose-300">
                                Discount Price: - Rs. {Number((s4 as any).totalDiscount).toLocaleString('en-IN')}
                              </div>
                              <div className="font-bold text-amber-300">
                                Total: Rs. {Number((s4 as any).subtotal || Math.max(0, Number((s4 as any).totalSpecial) - Number((s4 as any).totalDiscount))).toLocaleString('en-IN')} + {Number((s4 as any).gstRate ?? 18)}% GST
                              </div>
                            </div>
                          )}

                          {/* Linked Customer & Project IDs if approved */}
                          {item.createdCustomerCode || item.createdProjectCode ? (
                            <div className="p-1.5 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-[10px] font-mono text-emerald-300 flex items-center justify-between">
                              <span>Customer: {item.createdCustomerCode || 'CUST'}</span>
                              <span>Project: {item.createdProjectCode || 'ALP'}</span>
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400">
                              Finalized:{' '}
                              {new Date(s4.updatedAt).toLocaleDateString('en-IN', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </div>
                          )}

                          <div className="pt-2 flex items-center gap-1.5">
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s4.offerNo)}&stage=4`}
                              className="flex-1 py-1 px-2.5 bg-teal-600/80 hover:bg-teal-600 text-white rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all"
                            >
                              <FileText className="w-3 h-3" />
                              <span>Studio</span>
                            </Link>

                            {!isApproved && (
                              s4.status === 'APPROVAL_REQUESTED' && currentUser?.role === 'BDM' ? (
                                <span className="py-1 px-2 bg-amber-950/60 text-amber-300 border border-amber-800/80 rounded-lg text-[10px] font-black flex items-center gap-1">
                                  <span>⏳ Awaiting CRM</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={approvingOfferNo === s4.offerNo}
                                  onClick={() => handleCrmApprove(s4.offerNo)}
                                  className={`py-1 px-2.5 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                                    currentUser?.role === 'BDM'
                                      ? 'bg-sky-700 hover:bg-sky-600'
                                      : 'bg-emerald-700 hover:bg-emerald-600'
                                  }`}
                                  title={
                                    currentUser?.role === 'BDM'
                                      ? 'Submit request for CRM Approval'
                                      : 'CRM Role: Approve and Auto-create Customer and Project'
                                  }
                                >
                                  {approvingOfferNo === s4.offerNo ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : currentUser?.role === 'BDM' ? (
                                    <Send className="w-3 h-3" />
                                  ) : (
                                    <Award className="w-3 h-3" />
                                  )}
                                  <span>{currentUser?.role === 'BDM' ? 'Request Approval' : 'Approve'}</span>
                                </button>
                              )
                            )}
                            {canDeleteQuotation && s4._id && (
                              <button
                                type="button"
                                onClick={() => handleDeleteQuotationStage(s4._id, s4.offerNo, 4)}
                                disabled={deletingKey === `stage:${s4._id}`}
                                className="p-1 px-2 bg-rose-950/70 hover:bg-rose-900 text-rose-300 border border-rose-800/70 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                                title="Delete Stage 4 (Ashiqur Rahman only)"
                              >
                                {deletingKey === `stage:${s4._id}` ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 text-center">
                          {s3 ? (
                            <Link
                              href={`/quotations?offerNo=${encodeURIComponent(s3.offerNo)}&stage=4`}
                              className="text-xs text-teal-400 hover:text-teal-300 font-bold inline-flex items-center gap-1 bg-teal-950/40 border border-teal-800/80 px-2.5 py-1 rounded-lg"
                            >
                              <span>+ Finalize Stage 4 (-4)</span>
                              <ArrowRight className="w-3 h-3" />
                            </Link>
                          ) : (
                            <span className="text-[11px] text-slate-500">Requires Stage 3</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* WhatsApp Send Modal */}
      {showWhatsAppModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">
                  Send Stage {waStage} PDF via WhatsApp
                </h3>
              </div>
              <button
                onClick={() => setShowWhatsAppModal(false)}
                className="text-slate-400 hover:text-white text-xs font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Customer Name:</label>
                <div className="font-bold text-white bg-slate-950 px-3 py-2 rounded-xl border border-slate-800">
                  {waCustomerName}
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Offer Number:</label>
                <div className="font-mono font-bold text-sky-400 bg-slate-950 px-3 py-2 rounded-xl border border-slate-800">
                  {waOfferNo}
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Customer WhatsApp Number:</label>
                <input
                  type="text"
                  value={waPhone}
                  onChange={(e) => setWaPhone(e.target.value)}
                  placeholder="e.g. 98401 23456"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="p-3 bg-emerald-950/40 border border-emerald-500/30 rounded-xl text-[11px] text-emerald-300">
                The official Stage {waStage} proposal document will be generated and attached directly to the WhatsApp message sent to the customer.
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowWhatsAppModal(false)}
                className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSendingWa}
                onClick={handleSendWhatsAppSubmit}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-md shadow-emerald-950/50 disabled:opacity-50 cursor-pointer"
              >
                {isSendingWa ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Sending PDF...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>Send PDF to WhatsApp</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

