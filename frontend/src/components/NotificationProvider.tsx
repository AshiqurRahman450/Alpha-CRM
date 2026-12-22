'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import toast, { Toaster } from 'react-hot-toast';
import { AlertTriangle, X, ArrowUpRight, IndianRupee } from 'lucide-react';
import { api, getStoredUser } from '../lib/api';

interface ShortfallToastItem {
  id: string;
  projectId: string;
  projectCode: string;
  customerName: string;
  paymentType: string;
  milestoneName: string;
  expectedPercent: number;
  expectedAmount: number;
  amountPaid: number;
  shortfallAmount: number;
  paymentDate: string;
}

function evaluatePaymentShortfall(p: any): ShortfallToastItem | null {
  if (!p || p.paymentStatus === 'FAILED') return null;
  const orderVal = Number(p.totalOrderValue) || 0;
  const paidNow = Number(p.amountPaid) || 0;
  if (orderVal <= 0 || paidNow <= 0) return null;

  const balanceAfter = Number(p.balanceAmount ?? Math.max(0, orderVal - paidNow));
  const cumulativePaidAfter = Math.max(paidNow, orderVal - balanceAfter);
  const priorPaid = Math.max(0, cumulativePaidAfter - paidNow);

  const expectedAdvance =
    p.advanceRequired && Number(p.advanceRequired) > 0
      ? Number(p.advanceRequired)
      : Math.round(orderVal * 0.3);
  const advPct = Math.round((expectedAdvance / orderVal) * 100) || 30;
  const prodPct = 40;
  const readinessPct = Math.max(0, 100 - advPct - prodPct) || 30;
  const expectedProduction = Math.round((orderVal * prodPct) / 100);

  const cumulativeProductionTarget = expectedAdvance + expectedProduction;
  const cumulativeReadinessTarget = orderVal;

  let milestoneName = 'Advance Payment';
  let expectedPercent = advPct;
  let expectedAmount = expectedAdvance;
  let cumulativeTarget = expectedAdvance;

  if (priorPaid < expectedAdvance) {
    milestoneName = 'Advance Payment';
    expectedPercent = advPct;
    expectedAmount = expectedAdvance - priorPaid;
    cumulativeTarget = expectedAdvance;
  } else if (priorPaid < cumulativeProductionTarget) {
    milestoneName = 'Production Payment';
    expectedPercent = prodPct;
    expectedAmount = cumulativeProductionTarget - priorPaid;
    cumulativeTarget = cumulativeProductionTarget;
  } else if (priorPaid < cumulativeReadinessTarget) {
    milestoneName = 'Readiness Payment';
    expectedPercent = readinessPct;
    expectedAmount = cumulativeReadinessTarget - priorPaid;
    cumulativeTarget = cumulativeReadinessTarget;
  } else {
    return null;
  }

  if (cumulativePaidAfter < cumulativeTarget) {
    const shortfallAmount = Math.max(1, Math.round(cumulativeTarget - cumulativePaidAfter));
    return {
      id: `${p._id || p.receiptNumber}_${paidNow}`,
      projectId: String(typeof p.projectId === 'object' ? p.projectId?._id : p.projectId || ''),
      projectCode: String(p.projectCode || 'PROJECT'),
      customerName: String(p.customerName || 'Customer'),
      paymentType: String(p.paymentType || 'Payment'),
      milestoneName,
      expectedPercent,
      expectedAmount,
      amountPaid: paidNow,
      shortfallAmount,
      paymentDate: p.updatedAt || p.paymentDate || p.createdAt || new Date().toISOString(),
    };
  }

  return null;
}

export default function NotificationProvider() {
  const pathname = usePathname();
  const router = useRouter();
  const activeToastIdsRef = useRef<Set<string>>(new Set());

  const getSeenStorageKey = (user: any) => {
    const uid = user?._id || user?.id || user?.email || user?.role || 'default';
    return `alpha_crm_shortfall_toasts_seen_v1_${uid}`;
  };

  const getSeenSet = (user: any): Set<string> => {
    if (typeof window === 'undefined') return new Set();
    try {
      const raw = localStorage.getItem(getSeenStorageKey(user));
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
      return new Set();
    }
  };

  const markAsSeen = (user: any, itemId: string) => {
    if (typeof window === 'undefined') return;
    try {
      const seen = getSeenSet(user);
      seen.add(itemId);
      localStorage.setItem(getSeenStorageKey(user), JSON.stringify(Array.from(seen).slice(-200)));
    } catch {}
  };

  const showShortfallToastForAdminAndCrm = (user: any, item: ShortfallToastItem) => {
    if (!user || (user.role !== 'ADMIN' && user.role !== 'CRM' && user.role !== 'TECHNICAL_MANAGER')) return;
    const seen = getSeenSet(user);
    if (seen.has(item.id) || activeToastIdsRef.current.has(item.id)) return;

    activeToastIdsRef.current.add(item.id);
    markAsSeen(user, item.id);

    toast.custom(
      (t) => (
        <div
          className={`${
            t.visible ? 'animate-enter' : 'animate-leave'
          } max-w-md w-full bg-white shadow-2xl rounded-2xl pointer-events-auto border-2 border-amber-400 overflow-hidden`}
        >
          <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 px-4 py-2.5 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-white shrink-0" />
              <span className="text-xs font-black tracking-tight">
                {item.milestoneName} Shortfall Alert (&lt; {item.expectedPercent}%)
              </span>
            </div>
            <button
              type="button"
              onClick={() => toast.dismiss(t.id)}
              className="p-0.5 rounded-lg bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-3.5 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-slate-900 text-xs">{item.customerName}</span>
              <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200">
                {item.projectCode} • {item.paymentType}
              </span>
            </div>

            <p className="text-[11px] text-amber-950 bg-amber-50 border border-amber-200 rounded-xl p-2.5 leading-snug font-medium">
              Recorded payment of{' '}
              <strong className="text-emerald-700">₹{item.amountPaid.toLocaleString('en-IN')}</strong> is{' '}
              <strong className="text-rose-600 font-black">
                ₹{item.shortfallAmount.toLocaleString('en-IN')} less
              </strong>{' '}
              than the expected <strong>{item.expectedPercent}% {item.milestoneName}</strong> (
              <strong>₹{item.expectedAmount.toLocaleString('en-IN')}</strong>).
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => toast.dismiss(t.id)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-[11px] cursor-pointer"
              >
                Dismiss
              </button>
              {item.projectId && (
                <button
                  type="button"
                  onClick={() => {
                    toast.dismiss(t.id);
                    router.push(`/projects/${item.projectId}`);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] flex items-center gap-1 shadow-xs cursor-pointer"
                >
                  <IndianRupee className="w-3 h-3" />
                  <span>View Project</span>
                  <ArrowUpRight className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      ),
      {
        id: `shortfall-${item.id}`,
        duration: 14000,
      }
    );
  };

  useEffect(() => {
    if (pathname === '/login') return;

    const checkRecentShortfallPayments = async () => {
      const user = getStoredUser();
      if (!user || (user.role !== 'ADMIN' && user.role !== 'CRM' && user.role !== 'TECHNICAL_MANAGER')) return;

      try {
        const res = await api.getPayments();
        const payments: any[] = Array.isArray(res?.data) ? res.data : [];
        const cutoffMs = Date.now() - 24 * 60 * 60 * 1000; // Last 24 hours

        let shownCount = 0;
        for (const p of payments) {
          const pDateMs = new Date(p.updatedAt || p.paymentDate || p.createdAt || 0).getTime();
          if (pDateMs < cutoffMs) continue;
          const shortfallItem = evaluatePaymentShortfall(p);
          if (shortfallItem) {
            const seen = getSeenSet(user);
            if (!seen.has(shortfallItem.id)) {
              showShortfallToastForAdminAndCrm(user, shortfallItem);
              shownCount++;
              if (shownCount >= 3) break;
            }
          }
        }
      } catch {
        // Silent ignore when unauthenticated or offline
      }
    };

    checkRecentShortfallPayments();
    const interval = setInterval(checkRecentShortfallPayments, 8000);

    const handleLiveRecorded = (ev: Event) => {
      const user = getStoredUser();
      if (!user || (user.role !== 'ADMIN' && user.role !== 'CRM' && user.role !== 'TECHNICAL_MANAGER')) return;
      const customEv = ev as CustomEvent;
      const detail = customEv.detail;
      if (detail?.payment) {
        const item = evaluatePaymentShortfall(detail.payment);
        if (item) {
          showShortfallToastForAdminAndCrm(user, item);
          return;
        }
      }
      if (detail?.shortfall && detail?.project) {
        const sf = detail.shortfall;
        const proj = detail.project;
        const item: ShortfallToastItem = {
          id: `${proj._id}_${Date.now()}`,
          projectId: String(proj._id || ''),
          projectCode: String(proj.projectId || 'PROJECT'),
          customerName: String(proj.customerId?.fullName || proj.projectName || 'Customer'),
          paymentType: 'Payment',
          milestoneName: sf.milestoneName || 'Advance Payment',
          expectedPercent: sf.expectedPercent || 30,
          expectedAmount: sf.expectedMilestoneAmount || sf.expectedAmount || 0,
          amountPaid: sf.enteredAmount || 0,
          shortfallAmount: sf.shortfallAmount || 0,
          paymentDate: new Date().toISOString(),
        };
        showShortfallToastForAdminAndCrm(user, item);
      }
    };

    window.addEventListener('alpha-payment-recorded', handleLiveRecorded);
    return () => {
      clearInterval(interval);
      window.removeEventListener('alpha-payment-recorded', handleLiveRecorded);
    };
  }, [pathname]);

  return <Toaster position="top-right" />;
}
