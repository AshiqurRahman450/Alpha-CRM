'use client';

import React from 'react';

export interface ProjectPricingInfo {
  liftBaseAmount?: number;
  liftDiscountAmount?: number;
  shaftBaseAmount?: number;
  shaftDiscountAmount?: number;
  gstRate?: number;
  orderValue?: number;
}

export function getProjectPricingBreakdown(project?: ProjectPricingInfo | null) {
  if (!project) return null;
  const liftDiscount = Math.max(0, Number(project.liftDiscountAmount || 0));
  const shaftDiscount = Math.max(0, Number(project.shaftDiscountAmount || 0));
  const totalDiscount = liftDiscount + shaftDiscount;
  if (totalDiscount <= 0) return null;

  const liftSpecial = Math.max(0, Number(project.liftBaseAmount || 0));
  const shaftSpecial = Math.max(0, Number(project.shaftBaseAmount || 0));
  const totalSpecial = liftSpecial + shaftSpecial;
  if (totalSpecial <= 0) return null;

  const netTotal = Math.max(0, totalSpecial - totalDiscount);
  const gstRate =
    project.gstRate !== undefined && project.gstRate !== null && !Number.isNaN(Number(project.gstRate))
      ? Number(project.gstRate)
      : 18;

  return {
    totalSpecial,
    totalDiscount,
    netTotal,
    gstRate,
  };
}

interface ProjectPricingBreakdownProps {
  project?: ProjectPricingInfo | null;
  variant?: 'card' | 'compact' | 'dark';
  className?: string;
}

export function ProjectPricingBreakdown({
  project,
  variant = 'compact',
  className = '',
}: ProjectPricingBreakdownProps) {
  const breakdown = getProjectPricingBreakdown(project);
  if (!breakdown) return null;

  const { totalSpecial, totalDiscount, netTotal, gstRate } = breakdown;

  if (variant === 'dark') {
    return (
      <div
        className={`rounded-lg bg-slate-950/60 border border-teal-500/30 px-2.5 py-1.5 text-[10.5px] leading-snug space-y-0.5 font-sans ${className}`}
      >
        <div className="text-slate-200">
          Special Price: Rs. {totalSpecial.toLocaleString('en-IN')}
        </div>
        <div className="text-rose-300">
          Discount Price: - Rs. {totalDiscount.toLocaleString('en-IN')}
        </div>
        <div className="font-bold text-amber-300">
          Total: Rs. {netTotal.toLocaleString('en-IN')} + {gstRate}% GST
        </div>
      </div>
    );
  }

  if (variant === 'card') {
    return (
      <div
        className={`rounded-xl bg-emerald-50/80 border border-emerald-200 px-3 py-2 text-[11px] leading-snug space-y-0.5 text-slate-700 font-sans ${className}`}
      >
        <div>Special Price: Rs. {totalSpecial.toLocaleString('en-IN')}</div>
        <div className="text-rose-700">
          Discount Price: - Rs. {totalDiscount.toLocaleString('en-IN')}
        </div>
        <div className="font-extrabold text-emerald-950">
          Total: Rs. {netTotal.toLocaleString('en-IN')} + {gstRate}% GST
        </div>
      </div>
    );
  }

  return (
    <div
      className={`rounded-lg bg-emerald-50/70 border border-emerald-200/80 px-2 py-1 text-[10px] leading-snug space-y-0.5 text-slate-700 font-sans font-normal ${className}`}
    >
      <div>Special Price: Rs. {totalSpecial.toLocaleString('en-IN')}</div>
      <div className="text-rose-700">
        Discount Price: - Rs. {totalDiscount.toLocaleString('en-IN')}
      </div>
      <div className="font-bold text-emerald-950">
        Total: Rs. {netTotal.toLocaleString('en-IN')} + {gstRate}% GST
      </div>
    </div>
  );
}
