'use client';

import React, { useEffect, useState, useRef, useMemo } from 'react';
import Link from 'next/link';
import {
  Building2,
  Search,
  Filter,
  Plus,
  Send,
  MessageSquare,
  IndianRupee,
  Calendar,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  X,
  FileSpreadsheet,
  Handshake,
  Edit2,
  Upload,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Check,
} from 'lucide-react';
import { api, getStoredUser } from '../../lib/api';
import { formatProjectStatus, STAGES_ORDER } from '../../components/Timeline';
import EditProjectModal from '../../components/EditProjectModal';
import {
  getTlNameForUser,
  isProjectAssignedToTlUser,
  isCustomerAssignedToTlUser,
  normalizeTlValue,
  TL_NAMES,
} from '../../lib/constants';
import ExcelImportModal from '../../components/ExcelImportModal';
import { ProjectPricingBreakdown } from '../../components/ProjectPricingBreakdown';

export default function ProjectsPage() {
  const [projects, setProjects] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('');
  const [tlFilter, setTlFilter] = useState('');
  const [staffFilter, setStaffFilter] = useState('');
  const [modelFilter, setModelFilter] = useState('');

  // Calendar / Month Filter State (matching BDM Quotation Pipeline format)
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dateRangeFrom, setDateRangeFrom] = useState<string>('');
  const [dateRangeTo, setDateRangeTo] = useState<string>('');
  const [calendarMode, setCalendarMode] = useState<'date' | 'month' | 'range'>('date');
  const [isCalendarOpen, setIsCalendarOpen] = useState<boolean>(false);
  const [calendarViewYear, setCalendarViewYear] = useState<number>(() => new Date().getFullYear());
  const [calendarViewMonth, setCalendarViewMonth] = useState<number>(() => new Date().getMonth());
  const calendarContainerRef = useRef<HTMLDivElement>(null);
  const calendarQuickToggleRef = useRef<HTMLButtonElement>(null);

  // Date helpers for calendar & month filters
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

  const getProjectOrderYmd = (p: any): string => {
    const raw = p?.orderDate || p?.createdAt;
    if (!raw) return '';
    const str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    const dmy = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
    if (dmy) {
      let y = parseInt(dmy[3], 10);
      if (y < 100) y += 2000;
      return `${y}-${String(parseInt(dmy[2], 10)).padStart(2, '0')}-${String(parseInt(dmy[1], 10)).padStart(2, '0')}`;
    }
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    return toYmd(d.getFullYear(), d.getMonth(), d.getDate());
  };

  const formatShortOrderDate = (ymd: string) => {
    if (!ymd) return '—';
    const parts = ymd.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return ymd;
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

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

  const projectDateCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    projects.forEach((p) => {
      const ymd = getProjectOrderYmd(p);
      if (ymd) counts[ymd] = (counts[ymd] || 0) + 1;
    });
    return counts;
  }, [projects]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    projects.forEach((p) => {
      const ymd = getProjectOrderYmd(p);
      if (ymd && ymd.length >= 7) set.add(ymd.slice(0, 7));
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [projects]);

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

  // User role
  const [currentUser, setCurrentUser] = useState<any>(null);
  const fetchSeqRef = useRef<number>(0);

  useEffect(() => {
    const u = getStoredUser();
    if (u) setCurrentUser(u);
    api.getCurrentUser().then(res => {
      if (res?.user) {
        const prevTl = getTlNameForUser(u);
        const newTl = getTlNameForUser(res.user);
        setCurrentUser(res.user);
        if (newTl && newTl !== prevTl) {
          fetchProjects(res.user);
        }
      }
    }).catch(() => {});

    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const qStatus = sp.get('status');
      const qPayment = sp.get('paymentStatus');
      const qSearch = sp.get('search');
      if (qStatus) setStatusFilter(qStatus);
      if (qPayment) setPaymentFilter(qPayment);
      if (qSearch) setSearch(qSearch);
    }
  }, []);

  const isCrm = currentUser?.role === 'CRM' || currentUser?.role === 'TECHNICAL_MANAGER';
  const isLogisticsOrInspector =
    currentUser?.role === 'LOGISTICS' ||
    currentUser?.role === 'LOGISTICS_TL' ||
    currentUser?.role === 'SITE_INSPECTOR';

  const userRoleUpper = String(currentUser?.role || '').toUpperCase();
  const userNameLower = String(currentUser?.name || '').toLowerCase();
  const userEmailLower = String(currentUser?.email || '').toLowerCase();
  const isRestrictedFinancialCardRole =
    !currentUser ||
    userRoleUpper === 'CRM' ||
    userRoleUpper === 'TECHNICAL_MANAGER' ||
    userRoleUpper === 'BDM' ||
    userRoleUpper === 'LOGISTICS_TL' ||
    userRoleUpper === 'TECHNICAL_LEAD' ||
    userRoleUpper === 'TL' ||
    userRoleUpper === 'TEAM_LEAD' ||
    userRoleUpper === 'SITE_INSPECTOR' ||
    userNameLower.includes('kishore') ||
    userEmailLower.includes('kishore') ||
    Boolean(getTlNameForUser(currentUser));

  // Edit Project Modal State
  const [editingProject, setEditingProject] = useState<any>(null);
  const [isEditProjectOpen, setIsEditProjectOpen] = useState(false);

  // Import Excel Modal State
  const [isImportOpen, setIsImportOpen] = useState(false);

  // Add Project Modal State
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const customerDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (customerDropdownRef.current && !customerDropdownRef.current.contains(e.target as Node)) {
        setIsCustomerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredModalCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) => {
      const name = String(c.fullName || c.name || '').toLowerCase();
      const code = String(c.customerId || '').toLowerCase();
      const phone = String(c.phoneNumber || c.whatsappNumber || '').toLowerCase();
      const address = String(c.address || c.city || '').toLowerCase();
      return name.includes(q) || code.includes(q) || phone.includes(q) || address.includes(q);
    });
  }, [customers, customerSearch]);
  const [newProject, setNewProject] = useState({
    customerId: '',
    projectName: '',
    orderDate: todayYmd,
    siteAddress: '',
    liftModel: 'AE 01 - Hydralic Home Series',
    liftType: 'Home Lift',
    numberOfFloors: 'G+1',
    shaftModel: '',
    liftAmount: '0',
    shaftAmount: '0',
    liftBaseAmount: '',
    liftDiscountAmount: '',
    liftCashAmount: '0',
    liftNonCashAmount: '',
    shaftBaseAmount: '',
    shaftDiscountAmount: '',
    shaftCashAmount: '0',
    shaftNonCashAmount: '',
    advanceAmount: '',
    advancePercentage: '30',
    productionPaymentPercent: '40',
    readinessNotificationPercent: '30',
    dispatchMaterialsPercent: '0',
    afterInstallationPercent: '0',
    expectedDeliveryDate: '',
    updateFrequencyDays: '20',
    whatsappGroupId: '',
    sendWelcomeMessage: true,
    notes: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isExportMenuOpen]);

  const paymentFilterLabel =
    paymentFilter === 'ADVANCE_PAID'
      ? '30% Advance Paid'
      : paymentFilter === 'PARTIAL_PAID'
      ? 'Partially Paid'
      : paymentFilter === 'FULLY_PAID'
      ? 'Fully Paid'
      : '';

  const statusFilterLabel = statusFilter ? formatProjectStatus(statusFilter) : '';

  const availableTlOptions = useMemo(() => {
    const set = new Set<string>(TL_NAMES);
    projects.forEach((p) => {
      const cust = p.customerId && typeof p.customerId === 'object' ? p.customerId : {};
      const tlVal = normalizeTlValue(p.assignedTl || cust.assignedTl);
      if (tlVal) set.add(tlVal);
    });
    return Array.from(set);
  }, [projects]);

  const availableStaffOptions = useMemo(() => {
    const set = new Set<string>();
    projects.forEach((p) => {
      const cust = p.customerId && typeof p.customerId === 'object' ? p.customerId : {};
      const candidates = [p.assignedEmployee, p.projectExecutive, p.projectManager, cust.assignedEmployee];
      candidates.forEach((c) => {
        const val = String(c || '').trim();
        if (val && !['unassigned', 'none', 'null'].includes(val.toLowerCase())) {
          set.add(val);
        }
      });
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const availableModelOptions = useMemo(() => {
    const set = new Set<string>();
    projects.forEach((p) => {
      const m = String(p.liftModel || '').trim();
      if (m) set.add(m);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const hasAnyFilterActive = Boolean(
    hasDateFilterActive || statusFilter || paymentFilter || tlFilter || staffFilter || modelFilter || search.trim()
  );

  const hideFinancialCardAmounts = isRestrictedFinancialCardRole && !hasAnyFilterActive;

  const activeFilterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string }> = [];
    if (hasDateFilterActive) {
      const dateText = selectedDate
        ? formatLongDayDate(selectedDate)
        : dateRangeFrom && dateRangeTo
        ? `${formatFullDayDate(dateRangeFrom)} – ${formatFullDayDate(dateRangeTo)}`
        : dateRangeFrom
        ? `From ${formatFullDayDate(dateRangeFrom)}`
        : formatMonthName(selectedMonth);
      chips.push({ key: 'date', label: `Order Date: ${dateText}` });
    }
    if (statusFilterLabel) {
      chips.push({ key: 'status', label: `Stage: ${statusFilterLabel}` });
    }
    if (paymentFilterLabel) {
      chips.push({ key: 'payment', label: `Payment: ${paymentFilterLabel}` });
    }
    if (tlFilter) {
      chips.push({
        key: 'tl',
        label: `Assigned TL: ${tlFilter === 'UNASSIGNED' ? 'Unassigned' : tlFilter}`,
      });
    }
    if (staffFilter) {
      chips.push({
        key: 'staff',
        label: `Staff / BDM: ${staffFilter === 'UNASSIGNED' ? 'Unassigned' : staffFilter}`,
      });
    }
    if (modelFilter) {
      chips.push({ key: 'model', label: `Model: ${modelFilter}` });
    }
    if (search.trim()) {
      chips.push({ key: 'search', label: `Search: "${search.trim()}"` });
    }
    return chips;
  }, [
    hasDateFilterActive,
    selectedDate,
    dateRangeFrom,
    dateRangeTo,
    selectedMonth,
    statusFilterLabel,
    paymentFilterLabel,
    tlFilter,
    staffFilter,
    modelFilter,
    search,
  ]);

  const clearAllFilters = () => {
    clearAllDateFilters();
    setStatusFilter('');
    setPaymentFilter('');
    setTlFilter('');
    setStaffFilter('');
    setModelFilter('');
    setSearch('');
  };

  const handleExportExcel = async (
    mode: 'filtered' | 'allActive' | 'allIncludingHandover' = 'filtered'
  ) => {
    try {
      setIsExportMenuOpen(false);

      if (mode === 'filtered' && filteredProjects.length === 0) {
        alert('No projects match the current filters to export.');
        return;
      }

      setExporting(true);
      const slugify = (val: string) =>
        val
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 40);

      let exportParams: any = {};
      let filenameParts: string[] = ['Alpha_Elevators_MIS_Report'];

      if (mode === 'filtered') {
        const filteredIds = filteredProjects
          .map((p) => String(p._id || ''))
          .filter(Boolean);

        const summaryParts = [
          statusFilterLabel
            ? `Stage: ${statusFilterLabel}`
            : 'Scope: Active Projects (Pre-Handover)',
          ...(activeFilterChips
            .filter((c) => c.key !== 'status')
            .map((c) => c.label)),
        ];

        exportParams = {
          search: search.trim() || undefined,
          status: statusFilter || undefined,
          paymentStatus: paymentFilter || undefined,
          tl: tlFilter || undefined,
          employee: staffFilter && staffFilter !== 'UNASSIGNED' ? staffFilter : undefined,
          liftModel: modelFilter || undefined,
          excludeHandover: !statusFilter,
          projectIds: filteredIds,
          filterSummary: summaryParts.join(' | '),
        };

        if (selectedDate) {
          exportParams.fromDate = selectedDate;
          exportParams.toDate = selectedDate;
          filenameParts.push(selectedDate);
        } else if (dateRangeFrom || dateRangeTo) {
          if (dateRangeFrom) exportParams.fromDate = dateRangeFrom;
          if (dateRangeTo) exportParams.toDate = dateRangeTo;
          filenameParts.push(`${dateRangeFrom || 'Start'}_to_${dateRangeTo || 'End'}`);
        } else if (selectedMonth !== 'ALL') {
          exportParams.month = selectedMonth;
          filenameParts.push(slugify(formatMonthName(selectedMonth)));
        }
        if (statusFilterLabel) filenameParts.push(slugify(statusFilterLabel));
        if (paymentFilterLabel) filenameParts.push(slugify(paymentFilterLabel));
        if (tlFilter) filenameParts.push(slugify(tlFilter));
        if (staffFilter) filenameParts.push(slugify(staffFilter));
        if (modelFilter) filenameParts.push(slugify(modelFilter));
        if (search.trim()) filenameParts.push(slugify(search.trim()));
        if (filenameParts.length === 1) filenameParts.push('Active');
        filenameParts.push(`${filteredProjects.length}_Projects`);
      } else if (mode === 'allActive') {
        exportParams = {
          excludeHandover: true,
          filterSummary: 'Scope: All Active Projects (Pre-Handover)',
        };
        filenameParts = ['Alpha_Elevators_MIS_Report', 'All_Active'];
      } else {
        exportParams = {
          excludeHandover: false,
          filterSummary: 'Scope: All Projects (Active + Handover)',
        };
        filenameParts = ['Alpha_Elevators_MIS_Report', 'All_Active_And_Handover'];
      }

      const blob = await api.exportProjectsExcel(exportParams);

      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${filenameParts.filter(Boolean).join('_')}_${todayYmd}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(`Error exporting Excel: ${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  const fetchProjects = async (overrideUser?: any) => {
    const currentSeq = ++fetchSeqRef.current;
    try {
      setLoading(true);
      const activeUser = overrideUser || currentUser || (typeof window !== 'undefined' ? getStoredUser() : null);
      const [projRes, custRes] = await Promise.all([
        api.getProjects({
          status: statusFilter || undefined,
          paymentStatus: paymentFilter || undefined,
          excludeHandover: !statusFilter,
        }),
        api.getCustomers(),
      ]);

      if (currentSeq !== fetchSeqRef.current) return;

      let projList = projRes.data || [];
      let custList = custRes.data || [];
      if (getTlNameForUser(activeUser)) {
        projList = projList.filter((p: any) => isProjectAssignedToTlUser(p, activeUser));
        custList = custList.filter((c: any) => isCustomerAssignedToTlUser(c, activeUser));
      }
      setProjects(projList);
      setCustomers(custList);
    } catch (err: any) {
      if (currentSeq === fetchSeqRef.current) {
        console.error(err);
      }
    } finally {
      if (currentSeq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchProjects();
  }, [statusFilter, paymentFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
  };

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const targetMonthYm =
      selectedMonth === 'THIS_MONTH'
        ? currentYm
        : selectedMonth === 'LAST_MONTH'
        ? lastYm
        : /^\d{4}-\d{2}$/.test(selectedMonth)
        ? selectedMonth
        : '';

    return projects.filter((p) => {
      // 1. Calendar / Month filter based on project Order Date (fallback createdAt)
      if (selectedDate || dateRangeFrom || dateRangeTo || targetMonthYm) {
        const orderYmd = getProjectOrderYmd(p);
        if (!orderYmd) return false;
        if (selectedDate) {
          if (orderYmd !== selectedDate) return false;
        } else if (dateRangeFrom || dateRangeTo) {
          if (dateRangeFrom && orderYmd < dateRangeFrom) return false;
          if (dateRangeTo && orderYmd > dateRangeTo) return false;
        } else if (targetMonthYm) {
          if (orderYmd.slice(0, 7) !== targetMonthYm) return false;
        }
      }

      // 2. Assigned TL filter
      if (tlFilter) {
        const custObj = p.customerId && typeof p.customerId === 'object' ? p.customerId : {};
        const projTl = normalizeTlValue(p.assignedTl || custObj.assignedTl);
        if (tlFilter === 'UNASSIGNED') {
          if (projTl) return false;
        } else if (projTl !== tlFilter) {
          return false;
        }
      }

      // 3. BDM / Staff Executive filter
      if (staffFilter) {
        const custObj = p.customerId && typeof p.customerId === 'object' ? p.customerId : {};
        const staffValues = [p.assignedEmployee, p.projectExecutive, p.projectManager, custObj.assignedEmployee]
          .map((v) => String(v || '').trim())
          .filter((v) => v && !['unassigned', 'none', 'null'].includes(v.toLowerCase()));
        if (staffFilter === 'UNASSIGNED') {
          if (staffValues.length > 0) return false;
        } else if (!staffValues.some((v) => v.toLowerCase() === staffFilter.toLowerCase())) {
          return false;
        }
      }

      // 4. Lift Model filter
      if (modelFilter) {
        if (String(p.liftModel || '').trim() !== modelFilter) return false;
      }

      if (!q) return true;
      const customer = p.customerId || {};
      const customerName = String(customer.fullName || customer.name || p.customerName || '').toLowerCase();
      const customerCode = String(customer.customerId || p.customerCode || '').toLowerCase();
      const customerPhone = String(customer.phoneNumber || customer.whatsappNumber || '').toLowerCase();
      const projectName = String(p.projectName || '').toLowerCase();
      const projectCode = String(p.projectId || '').toLowerCase();
      const siteAddress = String(p.siteAddress || customer.address || customer.city || '').toLowerCase();
      const liftModel = String(p.liftModel || '').toLowerCase();
      const tracking = String(
        p.vrlLrNumber || p.trackingNumber || `${p.vehicleNumber || ''} ${p.transporterName || ''}`
      ).toLowerCase();
      const whatsappGroup = String(p.whatsappGroupId || p.whatsappGroupName || '').toLowerCase();
      const staffText = String(
        `${p.assignedTl || customer.assignedTl || ''} ${p.assignedEmployee || customer.assignedEmployee || ''} ${p.projectExecutive || ''}`
      ).toLowerCase();

      return (
        customerName.includes(q) ||
        projectName.includes(q) ||
        projectCode.includes(q) ||
        customerCode.includes(q) ||
        customerPhone.includes(q) ||
        siteAddress.includes(q) ||
        liftModel.includes(q) ||
        tracking.includes(q) ||
        whatsappGroup.includes(q) ||
        staffText.includes(q)
      );
    });
  }, [projects, search, selectedDate, dateRangeFrom, dateRangeTo, selectedMonth, currentYm, lastYm, tlFilter, staffFilter, modelFilter]);

  const projectMetrics = useMemo(() => {
    let totalOrderValue = 0;
    let totalPaid = 0;
    let totalBalance = 0;
    let fullyPaidCount = 0;
    let whatsappLinkedCount = 0;

    filteredProjects.forEach((p) => {
      const orderVal = Number(p.orderValue || 0);
      const paidVal = Number(p.totalPaid || 0);
      const balVal =
        p.balanceAmount !== undefined && p.balanceAmount !== null
          ? Number(p.balanceAmount)
          : Math.max(0, orderVal - paidVal);

      totalOrderValue += orderVal;
      totalPaid += paidVal;
      totalBalance += Math.max(0, balVal);
      if (p.paymentStatus === 'FULLY_PAID' || (orderVal > 0 && paidVal >= orderVal)) {
        fullyPaidCount += 1;
      }
      if (p.whatsappGroupId || p.whatsapp?.groupId) {
        whatsappLinkedCount += 1;
      }
    });

    return {
      count: filteredProjects.length,
      totalOrderValue,
      totalPaid,
      totalBalance,
      fullyPaidCount,
      whatsappLinkedCount,
    };
  }, [filteredProjects]);

  const filteredTotalOrderValue = projectMetrics.totalOrderValue;

  const calcTotalAmount = (liftWithGst: string | number, shaftWithGst: string | number, shaftModel: string) => {
    const lift = Number(liftWithGst || 0);
    const shaft = shaftModel === 'Customer Scope' ? 0 : Number(shaftWithGst || 0);
    return Math.round(lift + shaft);
  };

  useEffect(() => {
    if (!isAddOpen) return;
    api.getWhatsAppWelcomeSetting().then((res) => {
      if (res?.success && typeof res.autoWelcomeMessageEnabled === 'boolean') {
        setNewProject((prev) => ({ ...prev, sendWelcomeMessage: res.autoWelcomeMessageEnabled }));
      }
    }).catch(() => {});
  }, [isAddOpen]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      const computedLiftAmount = Number(newProject.liftNonCashAmount || 0);

      const computedShaftAmount = newProject.shaftModel === 'Customer Scope' ? 0 : Number(newProject.shaftNonCashAmount || 0);

      const computedOrderValue = computedLiftAmount + computedShaftAmount;

      const baseOrderDate = newProject.orderDate ? new Date(`${newProject.orderDate}T12:00:00`) : new Date();
      const defaultDelivery = new Date(isNaN(baseOrderDate.getTime()) ? Date.now() : baseOrderDate.getTime());
      defaultDelivery.setDate(defaultDelivery.getDate() + 120);
      const formattedDefaultDelivery = toYmd(
        defaultDelivery.getFullYear(),
        defaultDelivery.getMonth(),
        defaultDelivery.getDate()
      );

      await api.createProject({ 
        ...newProject, 
        orderDate: newProject.orderDate || undefined,
        expectedDeliveryDate: newProject.expectedDeliveryDate || formattedDefaultDelivery,
        dispatchMaterialsPercent: isCrm ? '0' : newProject.dispatchMaterialsPercent,
        afterInstallationPercent: isCrm ? '0' : newProject.afterInstallationPercent,
        liftAmount: computedLiftAmount,
        liftBaseAmount: newProject.liftBaseAmount ? Number(newProject.liftBaseAmount) : undefined,
        liftDiscountAmount: newProject.liftDiscountAmount ? Number(newProject.liftDiscountAmount) : undefined,
        shaftAmount: computedShaftAmount,
        shaftBaseAmount: newProject.shaftBaseAmount ? Number(newProject.shaftBaseAmount) : undefined,
        shaftDiscountAmount: newProject.shaftDiscountAmount ? Number(newProject.shaftDiscountAmount) : undefined,
        orderValue: computedOrderValue,
        advanceAmount: newProject.advanceAmount ? Number(newProject.advanceAmount) : undefined,
        advancePercentage: newProject.advancePercentage ? Number(newProject.advancePercentage) : undefined,
      });
      setIsAddOpen(false);
      setNewProject({
        customerId: '',
        projectName: '',
        orderDate: todayYmd,
        siteAddress: '',
        liftModel: 'AE 01 - Hydralic Home Series',
        liftType: 'Home Lift',
        numberOfFloors: 'G+1',
        shaftModel: '',
        liftAmount: '0',
        shaftAmount: '0',
        liftBaseAmount: '',
        liftDiscountAmount: '',
        liftCashAmount: '0',
        liftNonCashAmount: '',
        shaftBaseAmount: '',
        shaftDiscountAmount: '',
        shaftCashAmount: '0',
        shaftNonCashAmount: '',
        advanceAmount: '',
        advancePercentage: '30',
        productionPaymentPercent: '40',
        readinessNotificationPercent: '30',
        dispatchMaterialsPercent: '0',
        afterInstallationPercent: '0',
        expectedDeliveryDate: '',
        updateFrequencyDays: '20',
        whatsappGroupId: '',
        sendWelcomeMessage: true,
        notes: '',
      });
      fetchProjects();
    } catch (err: any) {
      alert(`Error creating project: ${err.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-slate-900 tracking-tight">Active Elevator Projects</h2>
          <p className="text-xs text-slate-500">
            Monitoring {filteredProjects.length} installation projects and Meta WhatsApp communication groups
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            onClick={() => setIsImportOpen(true)}
            className="px-4 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-xl text-xs font-bold transition-all shadow-sm active:scale-95 flex items-center gap-1.5 cursor-pointer"
            title="Import Customers and Projects from Excel spreadsheet (.xlsx, .xls)"
          >
            <Upload className="w-4 h-4 text-emerald-600" />
            <span>Import Excel</span>
          </button>

          {/* Filter-Wise Export Excel Split Button */}
          <div className="relative inline-flex items-stretch" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() => handleExportExcel('filtered')}
              disabled={exporting || loading || filteredProjects.length === 0}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white rounded-l-xl text-xs font-bold transition-all shadow-md shadow-emerald-950/20 active:scale-95 flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title={
                hasAnyFilterActive
                  ? `Export only the ${filteredProjects.length} filtered projects matching your active filters`
                  : `Export ${filteredProjects.length} active projects to Excel`
              }
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" />
              <span>
                {exporting
                  ? 'Exporting MIS...'
                  : hasAnyFilterActive
                  ? `Export Filtered MIS (${filteredProjects.length})`
                  : `Export MIS Excel (${filteredProjects.length})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setIsExportMenuOpen((prev) => !prev)}
              disabled={exporting || loading}
              className="px-2 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:bg-emerald-400 text-white rounded-r-xl border-l border-emerald-500/50 transition-all shadow-md shadow-emerald-950/20 flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
              title="More Excel export options"
              aria-label="More Excel export options"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExportMenuOpen ? 'rotate-180' : ''}`} />
            </button>

            {isExportMenuOpen && (
              <div className="absolute right-0 top-full mt-2 z-50 w-72 bg-white border border-slate-200 rounded-2xl shadow-2xl shadow-slate-900/20 p-2 space-y-1 text-xs animate-fade-in">
                <div className="px-2.5 py-1.5 border-b border-slate-100">
                  <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    MIS Report Excel Export
                  </div>
                </div>

                <button
                  type="button"
                  disabled={filteredProjects.length === 0}
                  onClick={() => handleExportExcel('filtered')}
                  className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-emerald-50 disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-800 flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>Filter-Wise MIS Report</span>
                    </span>
                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      {filteredProjects.length}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-slate-500 leading-snug">
                    {hasAnyFilterActive
                      ? activeFilterChips.map((c) => c.label).join(' • ')
                      : 'Final styled MIS workbook with Excel AutoFilter & live totals'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => handleExportExcel('allActive')}
                  className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">All Active Projects MIS</span>
                    <span className="text-[10px] font-bold text-slate-500">Pre-Handover</span>
                  </div>
                  <p className="text-[10.5px] text-slate-400">
                    Ignore current filters &amp; export full active MIS workbook
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => handleExportExcel('allIncludingHandover')}
                  className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">Complete MIS (Active + Handover)</span>
                  </div>
                  <p className="text-[10.5px] text-slate-400">
                    Final MIS + Executive Summary + Stage Matrix + Raw Data
                  </p>
                </button>
              </div>
            )}
          </div>

          {!isLogisticsOrInspector && (
            <button
              onClick={() => setIsAddOpen(true)}
              className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-sky-950/20 active:scale-95 flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>New Customer Project</span>
            </button>
          )}
        </div>
      </div>

      {/* Top KPI Count Cards (dynamically reflect active Month / Calendar & Filters) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Projects Count Card */}
        <div
          className={`rounded-2xl p-4 shadow-sm border transition-all space-y-1.5 ${
            hasDateFilterActive
              ? 'bg-gradient-to-br from-indigo-600 via-indigo-600 to-sky-600 border-indigo-500 text-white shadow-indigo-950/15'
              : 'bg-white border-slate-200 text-slate-900'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-[11px] font-bold uppercase tracking-wider ${
                hasDateFilterActive ? 'text-indigo-100' : 'text-slate-500'
              }`}
            >
              {hasDateFilterActive ? 'Month / Filter Count' : 'Active Projects'}
            </span>
            <div
              className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                hasDateFilterActive ? 'bg-white/15 text-white' : 'bg-indigo-50 text-indigo-600'
              }`}
            >
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-2xl sm:text-3xl font-black tracking-tight">
              {projectMetrics.count}
            </span>
            {hasDateFilterActive && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/20 text-white truncate max-w-[170px]">
                {activeCalendarSummaryLabel}
              </span>
            )}
          </div>
          <div
            className={`text-[11px] font-medium truncate ${
              hasDateFilterActive ? 'text-indigo-100/95' : 'text-slate-400'
            }`}
          >
            {hasDateFilterActive
              ? `Out of ${projects.length} total active projects`
              : 'Across all months & dates'}
          </div>
        </div>

        {/* Total Order Value Card */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Order Value
            </span>
            <div className="w-7 h-7 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
              <IndianRupee className="w-4 h-4" />
            </div>
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 truncate">
            {hideFinancialCardAmounts ? '-' : `₹${projectMetrics.totalOrderValue.toLocaleString('en-IN')}`}
          </div>
          <div className="text-[11px] text-slate-400 font-medium truncate">
            {hideFinancialCardAmounts
              ? 'Apply a filter to view amount'
              : hasDateFilterActive
              ? activeCalendarSummaryLabel
              : 'Combined contract value'}
          </div>
        </div>

        {/* Payment Collected Card */}
        <div className="bg-white border border-emerald-200/80 rounded-2xl p-4 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
              Payment Collected
            </span>
            <div className="w-7 h-7 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-xl sm:text-2xl font-black text-emerald-700 truncate">
            {hideFinancialCardAmounts ? '-' : `₹${projectMetrics.totalPaid.toLocaleString('en-IN')}`}
          </div>
          <div className="text-[11px] text-slate-500 font-medium truncate">
            {hideFinancialCardAmounts
              ? 'Apply a filter to view amount'
              : `${projectMetrics.fullyPaidCount} of ${projectMetrics.count} fully paid`}
          </div>
        </div>

        {/* Pending Balance Card */}
        <div className="bg-white border border-amber-200/80 rounded-2xl p-4 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
              Pending Balance
            </span>
            <div className="w-7 h-7 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <AlertCircle className="w-4 h-4" />
            </div>
          </div>
          <div className="text-xl sm:text-2xl font-black text-amber-700 truncate">
            {hideFinancialCardAmounts ? '-' : `₹${projectMetrics.totalBalance.toLocaleString('en-IN')}`}
          </div>
          <div className="text-[11px] text-slate-500 font-medium truncate">
            {hideFinancialCardAmounts
              ? 'Apply a filter to view amount'
              : `${projectMetrics.whatsappLinkedCount} / ${projectMetrics.count} WhatsApp linked`}
          </div>
        </div>
      </div>

      {/* Handover Customers Quick Link Banner */}
      <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50 border border-emerald-200/80 rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-100 border border-emerald-200 flex items-center justify-center text-emerald-700 flex-shrink-0">
            <Handshake className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-800">Handover Customers Segregated</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                New Section
              </span>
            </div>
            <p className="text-slate-500 text-[11px] mt-0.5">
              Testing/Handover & Completed projects are organized in their dedicated <strong>Handover Customers</strong> section.
            </p>
          </div>
        </div>
        <Link
          href="/handover"
          className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-sm shadow-emerald-950/20 transition-all whitespace-nowrap active:scale-95 flex-shrink-0"
        >
          <span>Open Handover Customers</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-3">
          <form onSubmit={handleSearchSubmit} className="flex-1 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search by customer name, project name, code (ALP-001), phone, site address..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-8 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none bg-white text-slate-700 font-medium"
            >
              <option value="">Active Execution Stages (Pre-Handover)</option>
              {STAGES_ORDER.filter((s) => s.key !== 'TESTING' && s.key !== 'COMPLETED').map((stage) => (
                <option key={stage.key} value={stage.key}>
                  {stage.label}
                </option>
              ))}
            </select>

            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none bg-white text-slate-700"
            >
              <option value="">All Payments</option>
              <option value="ADVANCE_PAID">30% Advance Paid</option>
              <option value="PARTIAL_PAID">Partially Paid</option>
              <option value="FULLY_PAID">Fully Paid</option>
            </select>

            {/* Interactive Calendar Filter Trigger (Month, Day & Date — BDM Pipeline format) */}
            <div className="relative" ref={calendarContainerRef}>
              <button
                type="button"
                onClick={() => setIsCalendarOpen((prev) => !prev)}
                className={`w-full lg:w-auto flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                  hasDateFilterActive
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm shadow-indigo-950/20'
                    : 'bg-white border-slate-200 text-slate-700 hover:border-indigo-400 hover:text-indigo-700'
                }`}
                title="Open Calendar Filter (Month, Day & Date)"
              >
                <span className="flex items-center gap-1.5">
                  <Calendar className={`w-3.5 h-3.5 shrink-0 ${hasDateFilterActive ? 'text-indigo-100' : 'text-indigo-600'}`} />
                  <span className="whitespace-nowrap">{activeCalendarSummaryLabel}</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${
                    hasDateFilterActive ? 'text-indigo-100' : 'text-slate-400'
                  } ${isCalendarOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {/* Calendar Popover showing Month, Day (Sun-Sat), and Date (1-31) */}
              {isCalendarOpen && (
                <div className="absolute left-0 lg:left-auto lg:right-0 top-full mt-2 z-50 w-[330px] sm:w-[360px] max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-2xl shadow-2xl shadow-slate-900/20 p-4 space-y-3.5 animate-fade-in">
                  {/* Calendar Top Header & Mode Switcher */}
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-indigo-600" />
                      <span className="text-xs font-black text-slate-900 tracking-tight">
                        Calendar Filter
                      </span>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[10px] font-bold">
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
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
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
                      className="p-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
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
                        className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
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
                        className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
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
                      className="p-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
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
                          idx === 0 || idx === 6 ? 'text-amber-600' : 'text-slate-500'
                        }`}
                      >
                        {wd}
                      </div>
                    ))}
                  </div>

                  {/* Calendar Dates Grid (1..31) */}
                  <div className="grid grid-cols-7 gap-1">
                    {calendarGridCells.map((cell) => {
                      const count = projectDateCounts[cell.ymd] || 0;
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
                          title={`${formatLongDayDate(cell.ymd)}${count > 0 ? ` — ${count} project(s)` : ''}`}
                          className={`relative h-9 rounded-xl flex flex-col items-center justify-center text-xs font-bold transition-all cursor-pointer ${
                            isSelectedSingle || isRangeStart || isRangeEnd
                              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/30 ring-2 ring-indigo-300'
                              : isInRange
                              ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                              : isInSelectedMonth
                              ? 'bg-indigo-50 text-indigo-900 border border-indigo-200/80 hover:bg-indigo-600 hover:text-white'
                              : cell.inCurrentMonth
                              ? 'bg-slate-50 text-slate-800 hover:bg-slate-100 border border-slate-200/70'
                              : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
                          } ${isToday && !isSelectedSingle && !isRangeStart && !isRangeEnd ? 'ring-1 ring-emerald-500' : ''}`}
                        >
                          <span className="leading-none">{cell.dayNum}</span>
                          {count > 0 && (
                            <span
                              className={`mt-0.5 text-[8px] leading-none font-black px-1 rounded-full ${
                                isSelectedSingle || isRangeStart || isRangeEnd
                                  ? 'bg-white/25 text-white'
                                  : 'bg-emerald-100 text-emerald-700'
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
                  <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-[11px] flex items-center justify-between gap-2">
                    <div className="truncate">
                      <span className="text-slate-500 mr-1">Selected:</span>
                      <strong className="text-indigo-800 font-bold">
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
                        className="text-rose-600 hover:text-rose-700 font-bold shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  {/* Quick Shortcuts Footer */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-100 text-[11px]">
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
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold cursor-pointer"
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
                        className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold cursor-pointer"
                      >
                        Full {MONTH_NAMES[calendarViewMonth].slice(0, 3)} {calendarViewYear}
                      </button>
                      <button
                        type="button"
                        onClick={clearAllDateFilters}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold cursor-pointer"
                      >
                        All Dates
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsCalendarOpen(false)}
                      className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Management & Staff Quick Filters Row (Assigned TL, BDM / Staff, Lift Model) */}
        <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-slate-100 text-xs">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mr-1 flex items-center gap-1">
            <Filter className="w-3.5 h-3.5 text-sky-600" />
            Management / Staff:
          </span>

          <select
            value={tlFilter}
            onChange={(e) => setTlFilter(e.target.value)}
            className={`px-3 py-1.5 text-xs border rounded-xl focus:outline-none bg-white font-medium cursor-pointer ${
              tlFilter ? 'border-indigo-400 text-indigo-800 bg-indigo-50/40' : 'border-slate-200 text-slate-700'
            }`}
            title="Filter by Assigned Team Lead"
          >
            <option value="">All Team Leads (TL)</option>
            {availableTlOptions.map((tl) => (
              <option key={tl} value={tl}>
                TL: {tl}
              </option>
            ))}
            <option value="UNASSIGNED">TL: Unassigned</option>
          </select>

          <select
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            className={`px-3 py-1.5 text-xs border rounded-xl focus:outline-none bg-white font-medium cursor-pointer ${
              staffFilter ? 'border-indigo-400 text-indigo-800 bg-indigo-50/40' : 'border-slate-200 text-slate-700'
            }`}
            title="Filter by BDM / Sales Staff / Project Executive"
          >
            <option value="">All BDM / Staff</option>
            {availableStaffOptions.map((st) => (
              <option key={st} value={st}>
                Staff: {st}
              </option>
            ))}
            <option value="UNASSIGNED">Staff: Unassigned</option>
          </select>

          <select
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            className={`px-3 py-1.5 text-xs border rounded-xl focus:outline-none bg-white font-medium cursor-pointer ${
              modelFilter ? 'border-indigo-400 text-indigo-800 bg-indigo-50/40' : 'border-slate-200 text-slate-700'
            }`}
            title="Filter by Lift Model"
          >
            <option value="">All Lift Models</option>
            {availableModelOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        {/* Month & Calendar Quick Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 text-xs">
          <span className="text-[11px] font-bold text-indigo-700 uppercase tracking-wider mr-1 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-indigo-600" />
            Calendar / Month:
          </span>
          <button
            type="button"
            onClick={clearAllDateFilters}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              !hasDateFilterActive
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-950/20'
                : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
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
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-950/20'
                : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <span className={`w-2 h-2 rounded-full animate-pulse ${selectedDate === todayYmd ? 'bg-emerald-200' : 'bg-emerald-500'}`}></span>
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
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-950/20'
                : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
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
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-950/20'
                : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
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
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <Calendar className="w-3.5 h-3.5 text-indigo-600" />
              <span>{isCalendarOpen ? 'Hide Calendar' : 'Open Calendar (Month / Day / Date)'}</span>
            </button>
            {hasDateFilterActive && (
              <button
                type="button"
                onClick={clearAllDateFilters}
                className="px-2 py-1.5 text-[11px] font-bold text-rose-600 hover:text-rose-700 bg-rose-50 border border-rose-200 rounded-xl transition-colors cursor-pointer"
                title="Clear calendar filter"
              >
                ✕ Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Active Filter Summary & Filter-Wise Export Banner */}
      {hasAnyFilterActive && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3.5 bg-gradient-to-r from-indigo-50 via-sky-50 to-emerald-50/70 border border-indigo-200/90 rounded-2xl text-xs shadow-sm">
          <div className="flex items-start sm:items-center gap-2.5 text-indigo-900">
            <div className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 border border-indigo-200 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
              <Filter className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-700">Active Filters:</span>
                {activeFilterChips.map((chip) => (
                  <span
                    key={chip.key}
                    className="px-2 py-0.5 rounded-lg bg-white text-indigo-900 border border-indigo-200/90 font-bold text-[11px]"
                  >
                    {chip.label}
                  </span>
                ))}
              </div>
              <div className="text-slate-600 text-[11px]">
                Showing <strong className="text-slate-900">{filteredProjects.length}</strong>{' '}
                {filteredProjects.length === 1 ? 'Project' : 'Projects'} • Order Value:{' '}
                <strong className="text-slate-900">₹{filteredTotalOrderValue.toLocaleString('en-IN')}</strong>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => handleExportExcel('filtered')}
              disabled={exporting || filteredProjects.length === 0}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title="Download Excel containing only these filtered projects"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exporting ? 'Exporting MIS...' : `Export Filtered MIS (${filteredProjects.length})`}</span>
            </button>
            <button
              type="button"
              onClick={clearAllFilters}
              className="px-3 py-1.5 bg-white hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-bold border border-indigo-200 transition-colors cursor-pointer"
            >
              ✕ Reset Filters
            </button>
          </div>
        </div>
      )}

      {/* Projects Table / Cards */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-xs text-slate-500">Loading projects...</div>
        ) : filteredProjects.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Building2 className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-xs font-bold text-slate-700">No matching projects found</p>
          </div>
        ) : (
          <div className="overflow-x-auto overflow-y-auto max-h-[65vh] xl:max-h-[72vh] custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-600 uppercase text-[10px] sticky top-0 z-10 shadow-xs">
                <tr>
                  <th className="py-3 px-4 font-bold">Project / Code</th>
                  <th className="py-3 px-4 font-bold">Customer</th>
                  <th className="py-3 px-4 font-bold">Order Date</th>
                  <th className="py-3 px-4 font-bold">Stage</th>
                  <th className="py-3 px-4 font-bold">Payment</th>
                  {isLogisticsOrInspector ? (
                    <th className="py-3 px-4 font-bold">VRL Tracking</th>
                  ) : (
                    <>
                      <th className="py-3 px-4 font-bold">WhatsApp Group</th>
                      <th className="py-3 px-4 font-bold">Next Update</th>
                    </>
                  )}
                  <th className="py-3 px-4 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProjects.map((p) => {
                  const customer = p.customerId || {};
                  return (
                    <tr key={p._id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-4 px-4">
                        <Link href={`/projects/${p._id}`} className="group">
                          <span className="font-extrabold text-slate-900 group-hover:text-sky-600 block text-xs">
                            {p.projectName}
                          </span>
                          <span className="text-[10px] text-slate-400 font-mono">{p.projectId} • {p.liftModel}</span>
                        </Link>
                      </td>

                      <td className="py-4 px-4">
                        <span className="font-semibold text-slate-800 block">{customer.fullName || 'Client'}</span>
                        <span className="text-[10px] text-slate-400">{customer.phoneNumber}</span>
                      </td>

                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 text-slate-700 font-semibold text-xs">
                          <Calendar className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                          <span>{formatShortOrderDate(getProjectOrderYmd(p))}</span>
                        </div>
                        {p.quotationOfferNo && (
                          <span
                            className="block text-[9.5px] text-indigo-600 font-mono mt-0.5 truncate max-w-[130px]"
                            title={`From Quotation ${p.quotationOfferNo}`}
                          >
                            {p.quotationOfferNo}
                          </span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                          {formatProjectStatus(p.projectStatus)}
                        </span>
                      </td>

                      <td className="py-4 px-4">
                        <div className="text-slate-800 font-bold">
                          ₹{p.totalPaid?.toLocaleString('en-IN')}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          of ₹{p.orderValue?.toLocaleString('en-IN')}
                        </div>
                        <ProjectPricingBreakdown project={p} variant="compact" className="mt-1" />
                        {p.paymentRequest?.status === 'REQUESTED' && (
                          <span className="mt-1 px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                            CRM Req: ₹{(p.paymentRequest.requestedAmount || 0).toLocaleString('en-IN')}
                          </span>
                        )}
                      </td>

                      {isLogisticsOrInspector ? (
                        <td className="py-4 px-4">
                          {p.transportMode === 'INDIVIDUAL_VEHICLE' && (p.vehicleNumber || p.transporterName) ? (
                            <div className="space-y-0.5">
                              <span className="font-mono text-xs font-bold text-sky-800 bg-sky-50 px-2 py-0.5 rounded border border-sky-200 inline-block">
                                {p.vehicleNumber || 'Individual Vehicle'}
                              </span>
                              {p.transporterName && (
                                <div className="text-[10px] text-slate-500 font-medium truncate max-w-[160px]">
                                  {p.transporterName}
                                </div>
                              )}
                            </div>
                          ) : p.vrlLrNumber || p.trackingNumber ? (
                            <span className="font-mono text-xs font-bold text-sky-700 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">
                              {p.vrlLrNumber || p.trackingNumber}
                            </span>
                          ) : (
                            <span className="text-slate-400 text-xs">No Tracking</span>
                          )}
                        </td>
                      ) : (
                        <>
                          <td className="py-4 px-4">
                            {p.whatsappGroupId ? (
                              <div className="flex items-center gap-1.5 text-emerald-700 font-semibold text-[11px]">
                                <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                                <span>{p.whatsappGroupId}</span>
                              </div>
                            ) : (
                              <span className="text-rose-600 text-[10px] font-semibold bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                                Unlinked
                              </span>
                            )}
                          </td>

                          <td className="py-4 px-4">
                            {p.nextUpdateAt ? (
                              <span className="text-slate-700 font-medium">
                                {new Date(p.nextUpdateAt).toLocaleDateString('en-GB')}
                              </span>
                            ) : (
                              <span className="text-slate-400">None</span>
                            )}
                            <span className="text-[10px] text-slate-400 block font-mono">
                              {Number(p.updateFrequencyDays) <= 0.025
                                ? 'Every 30m'
                                : Number(p.updateFrequencyDays) < 0.1
                                ? 'Every 1 hr'
                                : Number(p.updateFrequencyDays) >= 1.24 && Number(p.updateFrequencyDays) <= 1.26
                                ? 'Every 30 hrs'
                                : `Every ${p.updateFrequencyDays || 20}d`}
                            </span>
                          </td>
                        </>
                      )}

                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {!isLogisticsOrInspector && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProject(p);
                                setIsEditProjectOpen(true);
                              }}
                              className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 rounded-lg text-xs font-bold transition-all inline-flex items-center gap-1 cursor-pointer"
                              title="Edit project details"
                            >
                              <Edit2 className="w-3 h-3 text-amber-600" />
                              <span>Edit</span>
                            </button>
                          )}
                          <Link
                            href={`/projects/${p._id}`}
                            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition-all inline-flex items-center gap-1"
                          >
                            <span>Manage</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Project Modal */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-7xl w-full shadow-2xl border border-slate-200 overflow-hidden my-4 flex flex-col max-h-[90vh]">
            <div className="bg-[#0F2744] text-white p-5 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-bold">Create New Elevator Project</h3>
                <p className="text-[11px] text-slate-300">Configure elevator & shaft pricing and link WhatsApp group</p>
              </div>
              <button onClick={() => setIsAddOpen(false)} className="text-slate-400 hover:text-white p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="p-6 space-y-4 text-xs overflow-y-auto">
              {/* Customer & Project Info */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div ref={customerDropdownRef} className="relative">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Select Customer: *
                  </label>
                  {/* Hidden input for native required form validation */}
                  <input
                    type="text"
                    required
                    value={newProject.customerId}
                    onChange={() => {}}
                    className="sr-only"
                    tabIndex={-1}
                  />
                  <button
                    type="button"
                    onClick={() => setIsCustomerDropdownOpen((prev) => !prev)}
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none bg-white flex items-center justify-between text-left"
                  >
                    {(() => {
                      const selectedCustomer = customers.find((c) => c._id === newProject.customerId);
                      if (selectedCustomer) {
                        return (
                          <span className="font-semibold text-slate-800 truncate">
                            {selectedCustomer.fullName} ({selectedCustomer.customerId}) - {selectedCustomer.phoneNumber}
                          </span>
                        );
                      }
                      return <span className="text-slate-500">-- Choose Customer --</span>;
                    })()}
                    <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 ml-2 transition-transform ${isCustomerDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isCustomerDropdownOpen && (
                    <div className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
                      <div className="p-2 border-b border-slate-100 bg-slate-50/70">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                          <input
                            type="text"
                            autoFocus
                            placeholder="Search customer by name, code (CUST-001), phone..."
                            value={customerSearch}
                            onChange={(e) => setCustomerSearch(e.target.value)}
                            className="w-full pl-8 pr-7 py-1.5 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                          />
                          {customerSearch && (
                            <button
                              type="button"
                              onClick={() => setCustomerSearch('')}
                              className="absolute right-2 top-2 text-slate-400 hover:text-slate-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="max-h-56 overflow-y-auto divide-y divide-slate-50">
                        {filteredModalCustomers.length === 0 ? (
                          <div className="p-3 text-center text-xs text-slate-400">
                            No matching customers found
                          </div>
                        ) : (
                          filteredModalCustomers.map((c) => {
                            const isSelected = c._id === newProject.customerId;
                            return (
                              <button
                                type="button"
                                key={c._id}
                                onClick={() => {
                                  setNewProject({
                                    ...newProject,
                                    customerId: c._id,
                                    siteAddress: c.address ? c.address : newProject.siteAddress,
                                  });
                                  setIsCustomerDropdownOpen(false);
                                  setCustomerSearch('');
                                }}
                                className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between hover:bg-sky-50 transition-colors ${
                                  isSelected ? 'bg-sky-50/80 font-bold text-sky-900' : 'text-slate-700'
                                }`}
                              >
                                <div className="truncate pr-2">
                                  <span className="font-semibold text-slate-900">{c.fullName}</span>{' '}
                                  <span className="text-sky-700 font-mono text-[11px]">({c.customerId})</span>{' '}
                                  <span className="text-slate-500">- {c.phoneNumber}</span>
                                </div>
                                {isSelected && <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Project / Residence Name: *
                  </label>
                  <input
                    type="text"
                    required
                    value={newProject.projectName}
                    onChange={(e) => setNewProject({ ...newProject, projectName: e.target.value })}
                    placeholder="e.g. Kumar Residence"
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Site Address & Order Date */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Site Address: *
                  </label>
                  <input
                    type="text"
                    required
                    value={newProject.siteAddress}
                    onChange={(e) => setNewProject({ ...newProject, siteAddress: e.target.value })}
                    placeholder="e.g. Plot 42, Palm Meadows, Whitefield, Bengaluru"
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Order Date:</span>
                  </label>
                  <input
                    type="date"
                    value={newProject.orderDate}
                    onChange={(e) => setNewProject({ ...newProject, orderDate: e.target.value })}
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:outline-none bg-white font-medium"
                  />
                </div>
              </div>

              {/* Lift & Shaft Info */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Lift Model: *
                      </label>
                      <select
                        required
                        value={newProject.liftModel}
                        onChange={(e) => setNewProject({ ...newProject, liftModel: e.target.value })}
                        className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                      >
                        <option value="AE 01 - Hydralic Home Series">AE 01 - Hydralic Home Series</option>
                        {newProject.liftModel === 'AE 01 Home Series' && (
                          <option value="AE 01 Home Series">AE 01 Home Series (Legacy)</option>
                        )}
                        <option value="AE 02 Gearless Rope Home Series">AE 02 Gearless Rope Home Series</option>
                        <option value="AE 03 Gearless Belt Home series">AE 03 Gearless Belt Home series</option>
                        <option value="AE 03 Gearless Belt Home series EV">AE 03 Gearless Belt Home series EV</option>
                        <option value="Semi Home Lift">Semi Home Lift</option>
                        <option value="Alpha Circle Lift">Alpha Circle Lift</option>
                        <option value="Alpha Circle Max Lift">Alpha Circle Max Lift</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Floors: *
                      </label>
                      <select
                        required
                        value={newProject.numberOfFloors || 'G+1'}
                        onChange={(e) => setNewProject({ ...newProject, numberOfFloors: e.target.value })}
                        className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                      >
                        <option value="G+1">G+1</option>
                        <option value="G+2">G+2</option>
                        <option value="G+3">G+3</option>
                        <option value="G+4">G+4</option>
                        <option value="G+5">G+5</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Elevator Price (Non GST) (₹):
                      </label>
                      <input
                        type="number"
                        placeholder="e.g. 1600000"
                        value={newProject.liftBaseAmount || ''}
                        onChange={(e) => {
                          const base = e.target.value;
                          const elevatorPrice = Number(base || 0);
                          const discount = Number(newProject.liftDiscountAmount || 0);
                          const netLift = Math.max(0, elevatorPrice - discount);
                          const withGst = base !== '' ? String(Math.round(netLift * 1.18)) : '';
                          const totalVal = calcTotalAmount(withGst, newProject.shaftNonCashAmount, newProject.shaftModel);
                          let advAmt = newProject.advanceAmount;
                          if (newProject.advancePercentage !== '' && totalVal > 0) {
                            advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                          }
                          setNewProject({
                            ...newProject,
                            liftBaseAmount: base,
                            liftNonCashAmount: withGst,
                            advanceAmount: advAmt,
                          });
                        }}
                        className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                        <span>Discount Elevator Price (₹):</span>
                        {newProject.liftDiscountAmount && Number(newProject.liftDiscountAmount) > 0 && (
                          <span className="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                            -₹{Number(newProject.liftDiscountAmount).toLocaleString('en-IN')}
                          </span>
                        )}
                      </label>
                      <input
                        type="number"
                        placeholder="Optional discount"
                        value={newProject.liftDiscountAmount || ''}
                        onChange={(e) => {
                          const disc = e.target.value;
                          const elevatorPrice = Number(newProject.liftBaseAmount || 0);
                          const discount = Number(disc || 0);
                          const netLift = Math.max(0, elevatorPrice - discount);
                          const withGst = newProject.liftBaseAmount !== '' ? String(Math.round(netLift * 1.18)) : '';
                          const totalVal = calcTotalAmount(withGst, newProject.shaftNonCashAmount, newProject.shaftModel);
                          let advAmt = newProject.advanceAmount;
                          if (newProject.advancePercentage !== '' && totalVal > 0) {
                            advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                          }
                          setNewProject({
                            ...newProject,
                            liftDiscountAmount: disc,
                            liftNonCashAmount: withGst,
                            advanceAmount: advAmt,
                          });
                        }}
                        className="w-full p-2.5 text-xs border border-emerald-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold text-emerald-900 bg-emerald-50/20 placeholder:font-normal placeholder:text-slate-400"
                      />
                      {newProject.liftDiscountAmount && Number(newProject.liftDiscountAmount) > 0 && newProject.liftBaseAmount && (
                        <span className="text-[10px] text-slate-500 mt-0.5 block">
                          Net: ₹{Math.max(0, Number(newProject.liftBaseAmount) - Number(newProject.liftDiscountAmount)).toLocaleString('en-IN')} • Total + 18% GST: ₹{newProject.liftNonCashAmount ? Number(newProject.liftNonCashAmount).toLocaleString('en-IN') : 0}
                        </span>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Elevator Total (+18% GST) (₹): *
                      </label>
                      <input
                        type="number"
                        required
                        value={newProject.liftNonCashAmount || ''}
                        onChange={(e) => {
                          const withGst = e.target.value;
                          const netLift = withGst !== '' ? Math.round(Number(withGst) / 1.18) : 0;
                          const discount = Number(newProject.liftDiscountAmount || 0);
                          const base = withGst !== '' ? String(netLift + discount) : '';
                          const totalVal = calcTotalAmount(withGst, newProject.shaftNonCashAmount, newProject.shaftModel);
                          let advAmt = newProject.advanceAmount;
                          if (newProject.advancePercentage !== '' && totalVal > 0) {
                            advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                          }
                          setNewProject({
                            ...newProject,
                            liftNonCashAmount: withGst,
                            liftBaseAmount: base,
                            advanceAmount: advAmt,
                          });
                        }}
                        className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none font-bold"
                      />
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        Shaft Model: *
                      </label>
                      <select
                        required
                        value={newProject.shaftModel === 'No Shaft' ? 'Civil Shaft' : newProject.shaftModel}
                        onChange={(e) => {
                          const model = e.target.value;
                          const totalVal = calcTotalAmount(newProject.liftNonCashAmount, newProject.shaftNonCashAmount, model);
                          let advAmt = newProject.advanceAmount;
                          if (newProject.advancePercentage !== '' && totalVal > 0) {
                            advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                          }
                          setNewProject({
                            ...newProject,
                            shaftModel: model,
                            advanceAmount: advAmt,
                          });
                        }}
                        className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none font-semibold text-slate-800"
                      >
                        <option value="">-- Select Shaft Model --</option>
                        <option value="Customer Scope">Customer Scope</option>
                        <option value="Aluminium Shaft">Aluminium Shaft</option>
                        <option value="Glass Shaft">Glass Shaft</option>
                        <option value="ACP Shaft">ACP Shaft</option>
                        <option value="Civil Shaft">Civil Shaft</option>
                      </select>
                    </div>
                    {newProject.shaftModel !== 'Customer Scope' && (
                      <>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Shaft Price (Non GST) (₹):
                          </label>
                          <input
                            type="number"
                            placeholder="e.g. 400000"
                            value={newProject.shaftBaseAmount || ''}
                            onChange={(e) => {
                              const base = e.target.value;
                              const shaftPrice = Number(base || 0);
                              const discount = Number(newProject.shaftDiscountAmount || 0);
                              const netShaft = Math.max(0, shaftPrice - discount);
                              const withGst = base !== '' ? String(Math.round(netShaft * 1.18)) : '';
                              const totalVal = calcTotalAmount(newProject.liftNonCashAmount, withGst, newProject.shaftModel);
                              let advAmt = newProject.advanceAmount;
                              if (newProject.advancePercentage !== '' && totalVal > 0) {
                                advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                              }
                              setNewProject({
                                ...newProject,
                                shaftBaseAmount: base,
                                shaftNonCashAmount: withGst,
                                advanceAmount: advAmt,
                              });
                            }}
                            className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
                            <span>Discount Shaft Price (₹):</span>
                            {newProject.shaftDiscountAmount && Number(newProject.shaftDiscountAmount) > 0 && (
                              <span className="text-[9px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                                -₹{Number(newProject.shaftDiscountAmount).toLocaleString('en-IN')}
                              </span>
                            )}
                          </label>
                          <input
                            type="number"
                            placeholder="Optional discount"
                            value={newProject.shaftDiscountAmount || ''}
                            onChange={(e) => {
                              const disc = e.target.value;
                              const shaftPrice = Number(newProject.shaftBaseAmount || 0);
                              const discount = Number(disc || 0);
                              const netShaft = Math.max(0, shaftPrice - discount);
                              const withGst = newProject.shaftBaseAmount !== '' ? String(Math.round(netShaft * 1.18)) : '';
                              const totalVal = calcTotalAmount(newProject.liftNonCashAmount, withGst, newProject.shaftModel);
                              let advAmt = newProject.advanceAmount;
                              if (newProject.advancePercentage !== '' && totalVal > 0) {
                                advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                              }
                              setNewProject({
                                ...newProject,
                                shaftDiscountAmount: disc,
                                shaftNonCashAmount: withGst,
                                advanceAmount: advAmt,
                              });
                            }}
                            className="w-full p-2.5 text-xs border border-emerald-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none font-bold text-emerald-900 bg-emerald-50/20 placeholder:font-normal placeholder:text-slate-400"
                          />
                          {newProject.shaftDiscountAmount && Number(newProject.shaftDiscountAmount) > 0 && newProject.shaftBaseAmount && (
                            <span className="text-[10px] text-slate-500 mt-0.5 block">
                              Net: ₹{Math.max(0, Number(newProject.shaftBaseAmount) - Number(newProject.shaftDiscountAmount)).toLocaleString('en-IN')} • Total + 18% GST: ₹{newProject.shaftNonCashAmount ? Number(newProject.shaftNonCashAmount).toLocaleString('en-IN') : 0}
                            </span>
                          )}
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
                            Shaft Total (+18% GST) (₹):
                          </label>
                          <input
                            type="number"
                            required={newProject.shaftModel !== 'Customer Scope' && newProject.shaftModel !== ''}
                            value={newProject.shaftNonCashAmount || ''}
                            onChange={(e) => {
                              const withGst = e.target.value;
                              const netShaft = withGst !== '' ? Math.round(Number(withGst) / 1.18) : 0;
                              const discount = Number(newProject.shaftDiscountAmount || 0);
                              const base = withGst !== '' ? String(netShaft + discount) : '';
                              const totalVal = calcTotalAmount(newProject.liftNonCashAmount, withGst, newProject.shaftModel);
                              let advAmt = newProject.advanceAmount;
                              if (newProject.advancePercentage !== '' && totalVal > 0) {
                                advAmt = String(Math.round((totalVal * Number(newProject.advancePercentage)) / 100));
                              }
                              setNewProject({
                                ...newProject,
                                shaftNonCashAmount: withGst,
                                shaftBaseAmount: base,
                                advanceAmount: advAmt,
                              });
                            }}
                            className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none font-bold"
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Financial Summary */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Total Amount (Inc. GST) (₹):
                  </label>
                  <input
                    type="number"
                    readOnly
                    value={calcTotalAmount(newProject.liftNonCashAmount, newProject.shaftNonCashAmount, newProject.shaftModel)}
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl bg-slate-50 text-slate-500 font-bold cursor-not-allowed"
                  />
                  <ProjectPricingBreakdown
                    project={{
                      liftBaseAmount: Number(newProject.liftBaseAmount || 0),
                      liftDiscountAmount: Number(newProject.liftDiscountAmount || 0),
                      shaftBaseAmount: newProject.shaftModel === 'Customer Scope' ? 0 : Number(newProject.shaftBaseAmount || 0),
                      shaftDiscountAmount: newProject.shaftModel === 'Customer Scope' ? 0 : Number(newProject.shaftDiscountAmount || 0),
                      gstRate: 18,
                    }}
                    variant="card"
                  />
                </div>
              </div>

              {/* WhatsApp Automation */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    WhatsApp Group ID / Invite Link:
                  </label>
                  <input
                    type="text"
                    value={newProject.whatsappGroupId}
                    onChange={(e) => setNewProject({ ...newProject, whatsappGroupId: e.target.value })}
                    placeholder="e.g. https://chat.whatsapp.com/... or Group ID"
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                  />
                  <div className="mt-2 flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50">
                    <div>
                      <span className="text-[11px] font-bold text-slate-800 block">
                        Auto Welcome Message:{' '}
                        <strong className={newProject.sendWelcomeMessage ? 'text-emerald-700' : 'text-slate-500'}>
                          {newProject.sendWelcomeMessage ? 'ON' : 'OFF'}
                        </strong>
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        {newProject.sendWelcomeMessage
                          ? 'Sends welcome message automatically on connect'
                          : 'Off — connects without sending welcome message'}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={newProject.sendWelcomeMessage}
                      onClick={() =>
                        setNewProject((prev) => ({ ...prev, sendWelcomeMessage: !prev.sendWelcomeMessage }))
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        newProject.sendWelcomeMessage ? 'bg-emerald-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          newProject.sendWelcomeMessage ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    WhatsApp Update Cadence:
                  </label>
                  <select
                    value={newProject.updateFrequencyDays}
                    onChange={(e) => setNewProject({ ...newProject, updateFrequencyDays: e.target.value })}
                    className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
                  >
                    <option value="0.0208">Every 30 Minutes (30 mins once)</option>
                    <option value="0.0416">Every 1 Hour (1 hour once)</option>
                    <option value="1.25">Every 30 Hours (30 hours once)</option>
                    <option value="1">Every 1 Day (Daily)</option>
                    <option value="10">Every 10 Days</option>
                    <option value="15">Every 15 Days</option>
                    <option value="20">Every 20 Days (Standard)</option>
                    <option value="30">Every 30 Days</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 flex items-center justify-end space-x-2.5 border-t border-slate-100 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 rounded-xl text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 disabled:opacity-50"
                >
                  {submitting ? 'Creating...' : 'Create Project'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Project Modal */}
      {editingProject && (
        <EditProjectModal
          isOpen={isEditProjectOpen}
          onClose={() => {
            setIsEditProjectOpen(false);
            setEditingProject(null);
          }}
          project={editingProject}
          customers={customers}
          onProjectUpdated={() => fetchProjects()}
          currentUser={currentUser}
        />
      )}

      {/* Excel Import Modal */}
      <ExcelImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onSuccess={() => {
          fetchProjects();
        }}
        title="Import Elevator Projects & Customers"
      />
    </div>
  );
}
