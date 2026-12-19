'use client';

import React, { useState, useEffect } from 'react';
import { Clock, AlertCircle, X, Calendar } from 'lucide-react';
import toast from 'react-hot-toast';
import { api } from '../lib/api';

interface PostponeModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: any;
  onSuccess: () => void;
}

function formatLocalDateInput(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysFromToday(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  return formatLocalDateInput(dt);
}

export default function PostponeModal({
  isOpen,
  onClose,
  project,
  onSuccess,
}: PostponeModalProps) {
  const [days, setDays] = useState<number | null>(7);
  const [postponeDate, setPostponeDate] = useState<string>(() => addDaysFromToday(7));
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const minDateStr = addDaysFromToday(1);

  useEffect(() => {
    if (isOpen) {
      setDays(7);
      setPostponeDate(addDaysFromToday(7));
      setReason('');
      setError(null);
    }
  }, [isOpen, project?._id]);

  if (!isOpen || !project) return null;

  const handleSelectPresetDays = (d: number) => {
    setDays(d);
    setPostponeDate(addDaysFromToday(d));
    setError(null);
  };

  const handleDateChange = (val: string) => {
    setPostponeDate(val);
    setDays(null);
    setError(null);
  };

  const handlePostpone = async () => {
    if (!postponeDate) {
      setError('Please select a postpone date');
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await api.postponeWhatsAppUpdate({
        projectId: project._id,
        postponeDays: days || undefined,
        postponeDate,
        reason: reason.trim() || undefined,
      });
      toast.success(
        res?.message || `Postponed ${project.projectName} to ${postponeDate}`
      );
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to postpone update');
    } finally {
      setLoading(false);
    }
  };

  const formattedTargetDate = (() => {
    if (!postponeDate) return '';
    const parts = postponeDate.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return postponeDate;
    return new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  })();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-scale-up">
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold">Postpone WhatsApp Update</h3>
              <p className="text-[11px] text-slate-400">{project.projectName}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs">
          {error && (
            <div className="p-3 bg-rose-50 text-rose-700 rounded-xl flex items-center gap-2 border border-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-2">
              Quick Postpone By:
            </label>
            <div className="grid grid-cols-4 gap-2">
              {[3, 5, 7, 14].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => handleSelectPresetDays(d)}
                  className={`py-2 text-center rounded-xl font-bold border transition-all cursor-pointer ${
                    days === d
                      ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {d} Days
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-amber-600" />
              <span>Postpone Until Date (Only This Project):</span>
            </label>
            <input
              type="date"
              min={minDateStr}
              value={postponeDate}
              onChange={(e) => handleDateChange(e.target.value)}
              className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500 font-semibold text-slate-800 bg-white"
            />
            {formattedTargetDate && (
              <p className="text-[11px] text-amber-700 font-medium mt-1">
                This project&apos;s update will move out of Today&apos;s Actions and reappear on{' '}
                <strong>{formattedTargetDate}</strong>.
              </p>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Reason / Internal CRM Memo:
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Awaiting customer civil plastering work on elevator shaft."
              rows={3}
              className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>
        </div>

        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end space-x-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handlePostpone}
            disabled={loading || !postponeDate}
            className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            {loading
              ? 'Postponing...'
              : formattedTargetDate
              ? `Postpone to ${formattedTargetDate}`
              : `Postpone by ${days || 7} Days`}
          </button>
        </div>
      </div>
    </div>
  );
}
