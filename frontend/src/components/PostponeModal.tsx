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
  onPostponed?: (newNextDate?: string) => void;
}

function formatLocalDateInput(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatLocalTimeInput(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${min}`;
}

function addDaysFromToday(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  return formatLocalDateInput(dt);
}

function formatTime12Hour(hhmm: string): string {
  const parts = hhmm.split(':').map(Number);
  if (parts.length !== 2 || parts.some(isNaN)) return hhmm;
  const [h, m] = parts;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
}

const TIME_PRESETS = [
  { label: '09:00 AM', value: '09:00' },
  { label: '11:00 AM', value: '11:00' },
  { label: '02:00 PM', value: '14:00' },
  { label: '04:00 PM', value: '16:00' },
  { label: '06:00 PM', value: '18:00' },
];

export default function PostponeModal({
  isOpen,
  onClose,
  project,
  onSuccess,
  onPostponed,
}: PostponeModalProps) {
  const [days, setDays] = useState<number | null>(null);
  const [hoursShift, setHoursShift] = useState<number | null>(null);
  const [postponeDate, setPostponeDate] = useState<string>(() => addDaysFromToday(1));
  const [postponeTime, setPostponeTime] = useState<string>('11:00');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const minDateStr = formatLocalDateInput(new Date());

  const getCurrentScheduledDate = (): Date | null => {
    const raw = project?.nextUpdateAt || project?.postponedUntil;
    if (!raw) return null;
    const dt = new Date(raw);
    return isNaN(dt.getTime()) ? null : dt;
  };

  useEffect(() => {
    if (isOpen && project) {
      const now = new Date();
      const currentSched = getCurrentScheduledDate();
      // If project is already scheduled in the future (e.g., Due Tomorrow at 9:00 AM),
      // default to +2 hours on that same date so time-based postponing is 1 click away.
      if (currentSched && currentSched.getTime() > now.getTime()) {
        const shifted = new Date(currentSched.getTime() + 2 * 60 * 60 * 1000);
        setHoursShift(2);
        setDays(null);
        setPostponeDate(formatLocalDateInput(shifted));
        setPostponeTime(formatLocalTimeInput(shifted));
      } else {
        setHoursShift(null);
        setDays(7);
        setPostponeDate(addDaysFromToday(7));
        setPostponeTime('09:00');
      }
      setReason('');
      setError(null);
    }
  }, [isOpen, project?._id]);

  if (!isOpen || !project) return null;

  const currentScheduledDt = getCurrentScheduledDate();

  const handleSelectPresetHours = (hrs: number) => {
    const now = new Date();
    const base =
      currentScheduledDt && currentScheduledDt.getTime() > now.getTime()
        ? currentScheduledDt
        : now;
    const shifted = new Date(base.getTime() + hrs * 60 * 60 * 1000);
    setHoursShift(hrs);
    setDays(null);
    setPostponeDate(formatLocalDateInput(shifted));
    setPostponeTime(formatLocalTimeInput(shifted));
    setError(null);
  };

  const handleSelectPresetDays = (d: number) => {
    setDays(d);
    setHoursShift(null);
    setPostponeDate(addDaysFromToday(d));
    setError(null);
  };

  const handleDateChange = (val: string) => {
    setPostponeDate(val);
    setDays(null);
    setHoursShift(null);
    setError(null);
  };

  const handleTimeChange = (val: string) => {
    setPostponeTime(val);
    setHoursShift(null);
    setError(null);
  };

  const handlePostpone = async () => {
    if (!postponeDate) {
      setError('Please select a postpone date');
      return;
    }
    if (!postponeTime) {
      setError('Please select a postpone time');
      return;
    }
    const dateParts = postponeDate.split('-').map(Number);
    const timeParts = postponeTime.split(':').map(Number);
    if (dateParts.length === 3 && timeParts.length === 2) {
      const targetDt = new Date(
        dateParts[0],
        dateParts[1] - 1,
        dateParts[2],
        timeParts[0],
        timeParts[1],
        0,
        0
      );
      if (targetDt.getTime() <= Date.now() + 60 * 1000) {
        setError('Please select a future date and time (at least 1 minute from now).');
        return;
      }
    }

    try {
      setLoading(true);
      setError(null);
      const res = await api.postponeWhatsAppUpdate({
        projectId: project._id,
        postponeDays: days || undefined,
        postponeHours: hoursShift || undefined,
        postponeDate,
        postponeTime,
        reason: reason.trim() || undefined,
      });
      toast.success(
        res?.message || `Postponed ${project.projectName} to ${postponeDate} ${formatTime12Hour(postponeTime)}`
      );
      if (onPostponed) {
        onPostponed(res?.nextUpdateAt);
      } else {
        onSuccess();
      }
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

  const formattedTargetTime = postponeTime ? formatTime12Hour(postponeTime) : '';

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
              <p className="text-[11px] text-slate-400">
                {project.projectName} {project.projectId ? `(${project.projectId})` : ''}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="p-3 bg-rose-50 text-rose-700 rounded-xl flex items-center gap-2 border border-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {currentScheduledDt && (
            <div className="p-2.5 bg-cyan-50/80 border border-cyan-200 rounded-xl flex items-center justify-between text-[11px]">
              <span className="font-semibold text-cyan-800">Currently Scheduled:</span>
              <span className="font-bold text-cyan-950 font-mono">
                {currentScheduledDt.toLocaleDateString('en-GB', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                })}{' '}
                •{' '}
                {currentScheduledDt.toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: true,
                })}
              </span>
            </div>
          )}

          {/* Quick Postpone By Time (+Hours) */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-cyan-600" />
              <span>Quick Time-Based Postpone:</span>
            </label>
            <div className="grid grid-cols-4 gap-2">
              {[1, 2, 4, 6].map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => handleSelectPresetHours(h)}
                  className={`py-2 text-center rounded-xl font-bold border transition-all cursor-pointer ${
                    hoursShift === h
                      ? 'bg-cyan-600 text-white border-cyan-600 shadow-sm'
                      : 'border-slate-200 text-slate-700 hover:bg-cyan-50 hover:border-cyan-200'
                  }`}
                >
                  +{h} {h === 1 ? 'Hr' : 'Hrs'}
                </button>
              ))}
            </div>
          </div>

          {/* Quick Postpone By Days */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1.5">
              Quick Postpone By Days:
            </label>
            <div className="grid grid-cols-4 gap-2">
              {[
                { d: 1, label: 'Tomorrow' },
                { d: 3, label: '3 Days' },
                { d: 7, label: '7 Days' },
                { d: 14, label: '14 Days' },
              ].map(({ d, label }) => (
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
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Exact Date & Time Inputs */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-amber-600" />
                <span>Date:</span>
              </label>
              <input
                type="date"
                min={minDateStr}
                value={postponeDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-sky-500 font-semibold text-slate-800 bg-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-amber-600" />
                <span>Time (IST):</span>
              </label>
              <input
                type="time"
                value={postponeTime}
                onChange={(e) => handleTimeChange(e.target.value)}
                className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-cyan-500 font-semibold text-slate-800 bg-white"
              />
            </div>
          </div>

          {/* Quick Time Slots */}
          <div>
            <span className="block text-[10px] font-semibold text-slate-500 mb-1.5">
              Quick Time Slots:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {TIME_PRESETS.map((slot) => (
                <button
                  key={slot.value}
                  type="button"
                  onClick={() => handleTimeChange(slot.value)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                    postponeTime === slot.value
                      ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-amber-50 hover:border-amber-200'
                  }`}
                >
                  {slot.label}
                </button>
              ))}
            </div>
          </div>

          {formattedTargetDate && formattedTargetTime && (
            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 font-medium">
              Only this project&apos;s update will be rescheduled to{' '}
              <strong>
                {formattedTargetDate} at {formattedTargetTime} IST
              </strong>
              .
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
              Reason / Internal CRM Memo:
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Customer requested follow-up in the afternoon."
              rows={2}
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
            disabled={loading || !postponeDate || !postponeTime}
            className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            {loading
              ? 'Postponing...'
              : formattedTargetDate && formattedTargetTime
              ? `Postpone to ${formattedTargetDate}, ${formattedTargetTime}`
              : 'Confirm Postpone'}
          </button>
        </div>
      </div>
    </div>
  );
}
