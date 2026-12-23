'use client';

import React, { useEffect, useState } from 'react';
import {
  Building2,
  X,
  MapPin,
  Save,
  Loader2,
  IndianRupee,
  Layers,
  Truck,
  MessageSquare,
  Sparkles,
  Calendar,
  Clock,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { api } from '../lib/api';
import { formatProjectStatus, STAGES_ORDER } from './Timeline';
import { ProjectPricingBreakdown } from './ProjectPricingBreakdown';

interface EditProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: any;
  customers?: any[];
  onProjectUpdated: (updatedProject: any) => void;
  currentUser?: any;
}

const toLocalYmd = (raw?: string | Date | null): string => {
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
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default function EditProjectModal({
  isOpen,
  onClose,
  project,
  customers = [],
  onProjectUpdated,
  currentUser,
}: EditProjectModalProps) {
  const [formData, setFormData] = useState({
    customerId: '',
    projectName: '',
    orderDate: '',
    materialDeliveryTime: '',
    siteAddress: '',
    googleMapsLink: '',
    liftModel: 'AE 01 - Hydralic Home Series',
    liftType: 'Home Lift',
    numberOfFloors: 'G+1',
    shaftModel: '',
    liftBaseAmount: '0',
    liftDiscountAmount: '',
    liftNonCashAmount: '0',
    shaftBaseAmount: '0',
    shaftDiscountAmount: '',
    shaftNonCashAmount: '0',
    orderValue: 0,
    advanceAmount: '',
    advancePercentage: '30',
    productionPaymentPercent: '40',
    readinessNotificationPercent: '30',
    dispatchMaterialsPercent: '0',
    afterInstallationPercent: '0',
    projectStatus: 'PAYMENT_RECEIVED',
    projectExecutive: '',
    transportMode: 'VRL' as 'VRL' | 'INDIVIDUAL_VEHICLE',
    vrlLrNumber: '',
    trackingNumber: '',
    vehicleNumber: '',
    transporterName: '',
    transporterGstNumber: '',
    transporterPanNumber: '',
    updateFrequencyDays: '20',
    whatsappGroupId: '',
    sendWelcomeMessage: true,
    notes: '',
  });

  const [submitting, setSubmitting] = useState(false);

  const calcTotalAmount = (liftWithGst: string | number, shaftWithGst: string | number, shaftModel: string) => {
    const lift = Number(liftWithGst || 0);
    const shaft = shaftModel === 'Customer Scope' ? 0 : Number(shaftWithGst || 0);
    return Math.round(lift + shaft);
  };

  useEffect(() => {
    if (project && isOpen) {
      const cId = typeof project.customerId === 'object' && project.customerId !== null
        ? project.customerId._id
        : (project.customerId || '');

      const liftDisc = project.liftDiscountAmount ? String(project.liftDiscountAmount) : '';
      const liftWithGst = project.liftAmount ? String(project.liftAmount) : (project.liftNonCashAmount ? String(project.liftNonCashAmount) : '');
      const liftBase = project.liftBaseAmount ? String(project.liftBaseAmount) : (liftWithGst !== '' ? String(Math.round(Number(liftWithGst) / 1.18) + Number(liftDisc || 0)) : '');

      const shaftDisc = project.shaftDiscountAmount ? String(project.shaftDiscountAmount) : '';
      const shaftWithGst = project.shaftAmount ? String(project.shaftAmount) : (project.shaftNonCashAmount ? String(project.shaftNonCashAmount) : '');
      const shaftBase = project.shaftBaseAmount ? String(project.shaftBaseAmount) : (shaftWithGst !== '' ? String(Math.round(Number(shaftWithGst) / 1.18) + Number(shaftDisc || 0)) : '');

      const rawShaft = project.shaftModel || '';
      const resolvedShaft = rawShaft === 'No Shaft' ? 'Civil Shaft' : rawShaft;

      const ordVal = project.orderValue || calcTotalAmount(liftWithGst, shaftWithGst, resolvedShaft);

      const resolvedDeliveryTime =
        (project.materialDeliveryTime && String(project.materialDeliveryTime).trim()) ||
        (project.quotationDeliveryTime && String(project.quotationDeliveryTime).trim()) ||
        (Number(project.quotationDeliveryDays) > 0
          ? `${project.quotationDeliveryDays} days post confirmation on drawings and finishes.`
          : Number(project.materialDeliveryDays) > 0
          ? `${project.materialDeliveryDays} days post confirmation on drawings and finishes.`
          : Number(project.productionTimelineDays) > 0
          ? `${project.productionTimelineDays} days post confirmation on drawings and finishes.`
          : '');

      setFormData({
        customerId: cId,
        projectName: project.projectName || '',
        orderDate: toLocalYmd(project.orderDate || project.createdAt),
        materialDeliveryTime: resolvedDeliveryTime,
        siteAddress: project.siteAddress || '',
        googleMapsLink: project.googleMapsLink || '',
        liftModel: (project.liftModel === 'AE 01 Home Series' ? 'AE 01 - Hydralic Home Series' : project.liftModel) || 'AE 01 - Hydralic Home Series',
        liftType: project.liftType || 'Home Lift',
        numberOfFloors: project.numberOfFloors || 'G+1',
        shaftModel: resolvedShaft,
        liftBaseAmount: liftBase,
        liftDiscountAmount: liftDisc,
        liftNonCashAmount: liftWithGst,
        shaftBaseAmount: shaftBase,
        shaftDiscountAmount: shaftDisc,
        shaftNonCashAmount: shaftWithGst,
        orderValue: ordVal,
        advanceAmount: project.advanceAmount !== undefined ? String(project.advanceAmount) : '',
        advancePercentage: project.advancePercentage !== undefined ? String(project.advancePercentage) : '30',
        productionPaymentPercent: project.productionPaymentPercent !== undefined ? String(project.productionPaymentPercent) : '40',
        readinessNotificationPercent: project.readinessNotificationPercent !== undefined ? String(project.readinessNotificationPercent) : '30',
        dispatchMaterialsPercent: project.dispatchMaterialsPercent !== undefined ? String(project.dispatchMaterialsPercent) : '0',
        afterInstallationPercent: project.afterInstallationPercent !== undefined ? String(project.afterInstallationPercent) : '0',
        projectStatus: project.projectStatus || 'PAYMENT_RECEIVED',
        projectExecutive: project.projectExecutive || '',
        transportMode:
          project.transportMode === 'INDIVIDUAL_VEHICLE' || (project.vehicleNumber && !project.vrlLrNumber && !project.trackingNumber)
            ? 'INDIVIDUAL_VEHICLE'
            : 'VRL',
        vrlLrNumber: project.vrlLrNumber || project.trackingNumber || '',
        trackingNumber: project.trackingNumber || project.vrlLrNumber || '',
        vehicleNumber: project.vehicleNumber || '',
        transporterName: project.transporterName || '',
        transporterGstNumber: project.transporterGstNumber || '',
        transporterPanNumber: project.transporterPanNumber || '',
        updateFrequencyDays: String(project.updateFrequencyDays || 20),
        whatsappGroupId: project.whatsappGroupId || '',
        sendWelcomeMessage: project.whatsapp?.autoWelcomeEnabled !== undefined ? Boolean(project.whatsapp.autoWelcomeEnabled) : true,
        notes: project.notes || '',
      });
      if (project.whatsapp?.autoWelcomeEnabled === undefined) {
        api.getWhatsAppWelcomeSetting().then((res) => {
          if (res?.success && typeof res.autoWelcomeMessageEnabled === 'boolean') {
            setFormData((prev) => ({ ...prev, sendWelcomeMessage: res.autoWelcomeMessageEnabled }));
          }
        }).catch(() => {});
      }
    }
  }, [project, isOpen]);

  if (!isOpen || !project) return null;

  const updateField = (key: string, value: any) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
  };

  const handleAdvanceChange = (type: 'amount' | 'percent', val: string) => {
    const totalVal = calcTotalAmount(formData.liftNonCashAmount, formData.shaftNonCashAmount, formData.shaftModel);
    let newAmt = formData.advanceAmount;
    let newPct = formData.advancePercentage;

    if (type === 'amount') {
      newAmt = val;
      const numVal = Number(val) || 0;
      newPct = totalVal > 0 && val !== '' ? String(Math.round((numVal / totalVal) * 100)) : '';
    } else {
      newPct = val;
      const numPct = Number(val) || 0;
      newAmt = totalVal > 0 && val !== '' ? String(Math.round((totalVal * numPct) / 100)) : '';
    }

    const advNum = Number(newPct || 0);
    const prodNum = Number(formData.productionPaymentPercent || 0);
    const readyNum = Number(formData.readinessNotificationPercent || 0);
    const is100 = (advNum + prodNum + readyNum) >= 100;

    setFormData((prev) => ({
      ...prev,
      advanceAmount: newAmt,
      advancePercentage: newPct,
      dispatchMaterialsPercent: is100 ? '0' : prev.dispatchMaterialsPercent,
      afterInstallationPercent: is100 ? '0' : prev.afterInstallationPercent,
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentUser?.role === 'LOGISTICS' || currentUser?.role === 'LOGISTICS_TL') {
      try {
        setSubmitting(true);
        const isIndVehicle = formData.transportMode === 'INDIVIDUAL_VEHICLE';
        const logisticsPayload = {
          projectStatus: formData.projectStatus,
          projectExecutive: formData.projectExecutive ? formData.projectExecutive.trim() : '',
          transportMode: formData.transportMode,
          vrlLrNumber: isIndVehicle ? '' : (formData.vrlLrNumber ? formData.vrlLrNumber.trim() : ''),
          trackingNumber: isIndVehicle ? '' : (formData.vrlLrNumber ? formData.vrlLrNumber.trim() : ''),
          vehicleNumber: isIndVehicle ? formData.vehicleNumber.trim().toUpperCase() : '',
          transporterName: isIndVehicle ? formData.transporterName.trim() : '',
          transporterGstNumber: isIndVehicle ? formData.transporterGstNumber.trim().toUpperCase() : '',
          transporterPanNumber: isIndVehicle ? formData.transporterPanNumber.trim().toUpperCase() : '',
          notes: formData.notes ? formData.notes.trim() : '',
        };
        const res = await api.updateProject(project._id, logisticsPayload);
        toast.success(`Project ${project.projectId || ''} updated successfully!`);
        onProjectUpdated(res?.data || { ...project, ...logisticsPayload });
        onClose();
      } catch (err: any) {
        toast.error(err.message || 'Failed to update project');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!formData.projectName.trim()) {
      toast.error('Project Name is required');
      return;
    }
    if (!formData.siteAddress.trim()) {
      toast.error('Site Address is required');
      return;
    }

    try {
      setSubmitting(true);
      const computedLiftAmount = Number(formData.liftNonCashAmount || 0);
      const computedShaftAmount = formData.shaftModel === 'Customer Scope' ? 0 : Number(formData.shaftNonCashAmount || 0);
      const computedOrderValue = computedLiftAmount + computedShaftAmount;

      const trimmedDeliveryTime = formData.materialDeliveryTime ? formData.materialDeliveryTime.trim() : '';
      const deliveryDaysMatch = trimmedDeliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i);
      const parsedDeliveryDays = deliveryDaysMatch
        ? Number(deliveryDaysMatch[1])
        : /^\d+$/.test(trimmedDeliveryTime)
        ? Number(trimmedDeliveryTime)
        : undefined;

      const payload: any = {
        customerId: formData.customerId || undefined,
        projectName: formData.projectName.trim(),
        orderDate: formData.orderDate || undefined,
        materialDeliveryTime: trimmedDeliveryTime,
        ...(parsedDeliveryDays && parsedDeliveryDays > 0 ? { productionTimelineDays: parsedDeliveryDays } : {}),
        siteAddress: formData.siteAddress.trim(),
        googleMapsLink: formData.googleMapsLink ? formData.googleMapsLink.trim() : formData.siteAddress.trim(),
        liftModel: formData.liftModel,
        liftType: formData.liftType,
        numberOfFloors: formData.numberOfFloors,
        shaftModel: formData.shaftModel,
        liftAmount: computedLiftAmount,
        liftBaseAmount: Number(formData.liftBaseAmount || 0),
        liftDiscountAmount: Math.max(0, Number(formData.liftDiscountAmount || 0)),
        liftNonCashAmount: computedLiftAmount,
        shaftAmount: computedShaftAmount,
        shaftBaseAmount: Number(formData.shaftBaseAmount || 0),
        shaftDiscountAmount: formData.shaftModel === 'Customer Scope' ? 0 : Math.max(0, Number(formData.shaftDiscountAmount || 0)),
        shaftNonCashAmount: computedShaftAmount,
        orderValue: computedOrderValue,
        advanceAmount: Number(formData.advanceAmount || 0),
        advancePercentage: Number(formData.advancePercentage || 0),
        productionPaymentPercent: Number(formData.productionPaymentPercent || 0),
        readinessNotificationPercent: Number(formData.readinessNotificationPercent || 0),
        dispatchMaterialsPercent: Number(formData.dispatchMaterialsPercent || 0),
        afterInstallationPercent: Number(formData.afterInstallationPercent || 0),
        projectStatus: formData.projectStatus,
        projectExecutive: formData.projectExecutive ? formData.projectExecutive.trim() : undefined,
        transportMode: formData.transportMode,
        vrlLrNumber:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? ''
            : formData.vrlLrNumber
            ? formData.vrlLrNumber.trim()
            : undefined,
        trackingNumber:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? ''
            : formData.vrlLrNumber
            ? formData.vrlLrNumber.trim()
            : undefined,
        vehicleNumber:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? formData.vehicleNumber.trim().toUpperCase()
            : '',
        transporterName:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? formData.transporterName.trim()
            : '',
        transporterGstNumber:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? formData.transporterGstNumber.trim().toUpperCase()
            : '',
        transporterPanNumber:
          formData.transportMode === 'INDIVIDUAL_VEHICLE'
            ? formData.transporterPanNumber.trim().toUpperCase()
            : '',
        updateFrequencyDays: Number(formData.updateFrequencyDays || 20),
        whatsappGroupId: formData.whatsappGroupId ? formData.whatsappGroupId.trim() : undefined,
        sendWelcomeMessage: Boolean(formData.sendWelcomeMessage),
        notes: formData.notes ? formData.notes.trim() : undefined,
      };

      const res = await api.updateProject(project._id, payload);
      toast.success(`Project ${project.projectId || ''} updated successfully!`);
      onProjectUpdated(res?.data || { ...project, ...payload });
      onClose();
    } catch (err: any) {
      toast.error(err.message || 'Failed to update project');
    } finally {
      setSubmitting(false);
    }
  };

  const totalCalculated = calcTotalAmount(formData.liftNonCashAmount, formData.shaftNonCashAmount, formData.shaftModel);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden my-6 flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-[#0F2744] text-white p-5 flex items-center justify-between border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-400">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold tracking-tight">Edit Elevator Project</h3>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-400/30">
                  {project.projectId}
                </span>
              </div>
              <p className="text-[11px] text-slate-300">
                Update project specifications, pricing, payment schedule & current stage
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        {currentUser?.role === 'LOGISTICS' || currentUser?.role === 'LOGISTICS_TL' ? (
          <form onSubmit={handleSubmit} className="p-6 space-y-5 text-xs overflow-y-auto flex-1">
            <div className="bg-sky-50/70 border border-sky-200 p-4 rounded-2xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-sky-700 tracking-wider">Logistics Stage & Executive Update</span>
                <span className="font-mono text-xs font-bold text-sky-800 bg-white px-2 py-0.5 rounded border border-sky-300">
                  {project.projectId}
                </span>
              </div>
              <h4 className="text-base font-extrabold text-slate-900">{project.projectName}</h4>
              <p className="text-xs text-slate-600 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-slate-400" />
                <span>{project.siteAddress}</span>
              </p>
            </div>

            {/* Allowed Stages for Logistics */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-800">
                Project Pipeline Stage <span className="text-rose-500">*</span>
              </label>
              <select
                value={formData.projectStatus}
                onChange={(e) => updateField('projectStatus', e.target.value)}
                className="w-full p-3 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 bg-white font-bold text-slate-900"
              >
                <option value="DISPATCH">Material ready to Dispatch</option>
                <option value="MATERIAL_IN_TRANSIT">Material in transit</option>
                <option value="DELIVERY">Pre Site Visit</option>
                <option value="MATERIAL_DELIVERY">Material Delivered</option>
              </select>
              <p className="text-[11px] text-slate-400">
                Logistics role can update stages: Material ready to Dispatch, Material in transit, Pre sitevisit, and Material Delivered.
              </p>
            </div>

            {/* Project Executive */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-800">
                Project Executive
              </label>
              <input
                type="text"
                value={formData.projectExecutive}
                onChange={(e) => updateField('projectExecutive', e.target.value)}
                placeholder="e.g. Ramesh Kumar / Executive Name"
                className="w-full p-3 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-medium"
              />
              <p className="text-[11px] text-slate-400">
                Assign or update the Project Executive responsible for this elevator project.
              </p>
            </div>

            {/* Transport Mode & Tracking Details */}
            <div className="space-y-3 bg-slate-50 border border-slate-200 rounded-2xl p-3.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Truck className="w-4 h-4 text-sky-600" />
                  <span>Transport Mode</span>
                </label>
                <div className="inline-flex bg-white p-0.5 rounded-xl border border-slate-200 gap-1">
                  <button
                    type="button"
                    onClick={() => updateField('transportMode', 'VRL')}
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      formData.transportMode === 'VRL'
                        ? 'bg-amber-500 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    VRL
                  </button>
                  <button
                    type="button"
                    onClick={() => updateField('transportMode', 'INDIVIDUAL_VEHICLE')}
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      formData.transportMode === 'INDIVIDUAL_VEHICLE'
                        ? 'bg-sky-600 text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Individual Vehicle
                  </button>
                </div>
              </div>

              {formData.transportMode === 'VRL' ? (
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-slate-700">
                    VRL LR / Logistics Tracking Number
                  </label>
                  <input
                    type="text"
                    value={formData.vrlLrNumber}
                    onChange={(e) => updateField('vrlLrNumber', e.target.value)}
                    placeholder="e.g. VRL-9823412"
                    className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Vehicle Number
                    </label>
                    <input
                      type="text"
                      value={formData.vehicleNumber}
                      onChange={(e) => updateField('vehicleNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. TN 01 AB 1234"
                      className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Transporter Name
                    </label>
                    <input
                      type="text"
                      value={formData.transporterName}
                      onChange={(e) => updateField('transporterName', e.target.value)}
                      placeholder="e.g. Sri Murugan Transports"
                      className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-medium"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      GST Number <span className="text-[10px] font-normal text-slate-400">(If available)</span>
                    </label>
                    <input
                      type="text"
                      value={formData.transporterGstNumber}
                      onChange={(e) => updateField('transporterGstNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. 33AABCU9603R1ZM"
                      maxLength={15}
                      className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      PAN Number <span className="text-[10px] font-normal text-slate-400">(If available)</span>
                    </label>
                    <input
                      type="text"
                      value={formData.transporterPanNumber}
                      onChange={(e) => updateField('transporterPanNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. AABCU9603R"
                      maxLength={10}
                      className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-800">
                Logistics & Dispatch Notes
              </label>
              <textarea
                rows={3}
                value={formData.notes}
                onChange={(e) => updateField('notes', e.target.value)}
                placeholder="Add logistics, delivery, or pre-site visit notes..."
                className="w-full p-3 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 resize-none font-medium"
              />
            </div>

            {/* Action Buttons */}
            <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-xl font-bold transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl font-bold transition-all shadow-md flex items-center gap-1.5 disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>Save Changes</span>
              </button>
            </div>
          </form>
        ) : (
        <form onSubmit={handleSubmit} className="p-6 space-y-5 text-xs overflow-y-auto flex-1">
          {/* Customer, Project Info & Order Date */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Associated Customer: *
              </label>
              <select
                required
                value={formData.customerId}
                onChange={(e) => {
                  const selectedId = e.target.value;
                  const selectedCustomer = customers.find((c) => c._id === selectedId);
                  setFormData((prev) => ({
                    ...prev,
                    customerId: selectedId,
                    siteAddress: selectedCustomer?.address || prev.siteAddress,
                  }));
                }}
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none bg-white font-medium"
              >
                <option value="">-- Choose Customer --</option>
                {customers.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.fullName} ({c.customerId}) - {c.phoneNumber}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Project / Residence Name: *
              </label>
              <input
                type="text"
                required
                value={formData.projectName}
                onChange={(e) => updateField('projectName', e.target.value)}
                placeholder="e.g. Kumar Residence"
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Order Date:</span>
                </span>
                {project?.quotationOfferNo && (
                  <span
                    className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 truncate max-w-[130px]"
                    title={`Auto-filled from Quotation ${project.quotationOfferNo}`}
                  >
                    From Quotation
                  </span>
                )}
              </label>
              <input
                type="date"
                value={formData.orderDate}
                onChange={(e) => updateField('orderDate', e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:outline-none bg-white font-medium"
              />
            </div>
          </div>

          {/* Site Address */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center justify-between">
              <span>Site Address & Location: *</span>
              {formData.siteAddress && (formData.siteAddress.startsWith('http') || formData.siteAddress.includes('maps')) && (
                <a
                  href={formData.siteAddress}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[10px] text-sky-600 hover:text-sky-800 font-bold hover:underline inline-flex items-center gap-1"
                >
                  <MapPin className="w-3 h-3 text-rose-500" />
                  <span>Open in Maps</span>
                </a>
              )}
            </label>
            <input
              type="text"
              required
              value={formData.siteAddress}
              onChange={(e) => updateField('siteAddress', e.target.value)}
              placeholder="e.g. Plot 42, Palm Meadows, Whitefield, Bengaluru or Google Maps link"
              className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 focus:outline-none"
            />
            {(project?.billingAddress || project?.shippingAddress) && (
              <div className="mt-1.5 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[10.5px] text-slate-600 space-y-1">
                {project.billingAddress && (
                  <div>
                    <span className="font-bold text-slate-700">Billing Address:</span> {project.billingAddress}
                  </div>
                )}
                {project.shippingAddress && (
                  <div>
                    <span className="font-bold text-slate-700">Shipping Address:</span> {project.shippingAddress}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Time of Material Delivery (from Quotation Page 5, editable anytime) */}
          <div className="bg-amber-50/60 border border-amber-200/80 rounded-2xl p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-bold text-amber-950 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Time of Material Delivery:</span>
                {project?.quotationOfferNo && (
                  <span
                    className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300/80"
                    title={`Linked Quotation ${project.quotationOfferNo} — Page 5`}
                  >
                    Quotation Pg 5
                  </span>
                )}
              </label>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-semibold text-amber-800/80">Quick Select:</span>
                {[60, 90, 120].map((days) => {
                  const activeMatch = formData.materialDeliveryTime.match(/(\d+)\s*(?:working\s*)?days?/i);
                  const isActive = activeMatch ? Number(activeMatch[1]) === days : false;
                  return (
                    <button
                      key={days}
                      type="button"
                      onClick={() =>
                        updateField(
                          'materialDeliveryTime',
                          `${days} days post confirmation on drawings and finishes.`
                        )
                      }
                      className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold transition-all cursor-pointer ${
                        isActive
                          ? 'bg-amber-600 text-white shadow-2xs'
                          : 'bg-white hover:bg-amber-100 text-amber-900 border border-amber-300/80'
                      }`}
                    >
                      {days} Days
                    </button>
                  );
                })}
              </div>
            </div>
            <input
              type="text"
              value={formData.materialDeliveryTime}
              onChange={(e) => updateField('materialDeliveryTime', e.target.value)}
              placeholder="e.g. 120 days post confirmation on drawings and finishes."
              className="w-full p-2.5 text-xs bg-white border border-amber-300/90 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-medium text-slate-800"
            />
          </div>

          {/* Lift & Shaft Info */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/90 space-y-4">
            <h4 className="text-[11px] font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-sky-600" />
              <span>Elevator & Shaft Specifications</span>
            </h4>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-slate-700 mb-1">
                  Lift Model: *
                </label>
                <select
                  required
                  value={formData.liftModel}
                  onChange={(e) => updateField('liftModel', e.target.value)}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 bg-white"
                >
                  <option value="AE 01 - Hydralic Home Series">AE 01 - Hydralic Home Series</option>
                  {formData.liftModel === 'AE 01 Home Series' && (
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
                <label className="block text-[10px] font-bold text-slate-700 mb-1">
                  Floors: *
                </label>
                <select
                  required
                  value={formData.numberOfFloors}
                  onChange={(e) => updateField('numberOfFloors', e.target.value)}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 bg-white"
                >
                  <option value="G+1">G+1</option>
                  <option value="G+2">G+2</option>
                  <option value="G+3">G+3</option>
                  <option value="G+4">G+4</option>
                  <option value="G+5">G+5</option>
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-700 mb-1">
                  Elevator Price (Non GST) (₹):
                </label>
                <input
                  type="number"
                  placeholder="e.g. 1600000"
                  value={formData.liftBaseAmount || ''}
                  onChange={(e) => {
                    const base = e.target.value;
                    const elevatorPrice = Number(base || 0);
                    const discount = Number(formData.liftDiscountAmount || 0);
                    const netLift = Math.max(0, elevatorPrice - discount);
                    const withGst = base !== '' ? String(Math.round(netLift * 1.18)) : '';
                    const totalVal = calcTotalAmount(withGst, formData.shaftNonCashAmount, formData.shaftModel);
                    let advAmt = formData.advanceAmount;
                    if (formData.advancePercentage !== '' && totalVal > 0) {
                      advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                    }
                    setFormData((prev) => ({
                      ...prev,
                      liftBaseAmount: base,
                      liftNonCashAmount: withGst,
                      advanceAmount: advAmt,
                    }));
                  }}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold bg-white"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-700 mb-1 flex items-center justify-between gap-1">
                  <span>Discount Elevator Price (₹):</span>
                  {formData.liftDiscountAmount && Number(formData.liftDiscountAmount) > 0 && (
                    <span className="text-[9px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                      -₹{Number(formData.liftDiscountAmount).toLocaleString('en-IN')}
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  min="0"
                  placeholder="0"
                  value={formData.liftDiscountAmount || ''}
                  onChange={(e) => {
                    const disc = e.target.value;
                    const elevatorPrice = Number(formData.liftBaseAmount || 0);
                    const discount = Math.max(0, Number(disc || 0));
                    const netLift = Math.max(0, elevatorPrice - discount);
                    const withGst = formData.liftBaseAmount !== '' ? String(Math.round(netLift * 1.18)) : formData.liftNonCashAmount;
                    const totalVal = calcTotalAmount(withGst, formData.shaftNonCashAmount, formData.shaftModel);
                    let advAmt = formData.advanceAmount;
                    if (formData.advancePercentage !== '' && totalVal > 0) {
                      advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                    }
                    setFormData((prev) => ({
                      ...prev,
                      liftDiscountAmount: disc,
                      liftNonCashAmount: withGst,
                      advanceAmount: advAmt,
                    }));
                  }}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold text-slate-900 bg-white focus:ring-2 focus:ring-sky-500 focus:outline-none"
                />
                <span className="text-[10px] text-slate-500 mt-0.5 block">
                  {formData.liftDiscountAmount && Number(formData.liftDiscountAmount) > 0 && formData.liftBaseAmount
                    ? `Net: ₹${Math.max(0, Number(formData.liftBaseAmount) - Number(formData.liftDiscountAmount)).toLocaleString('en-IN')} • Total + 18% GST: ₹${formData.liftNonCashAmount ? Number(formData.liftNonCashAmount).toLocaleString('en-IN') : 0}`
                    : 'Enter discount amount to deduct before GST.'}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-700 mb-1">
                  Elevator Total (+18% GST) (₹): *
                </label>
                <input
                  type="number"
                  required
                  value={formData.liftNonCashAmount || ''}
                  onChange={(e) => {
                    const withGst = e.target.value;
                    const netLift = withGst !== '' ? Math.round(Number(withGst) / 1.18) : 0;
                    const discount = Number(formData.liftDiscountAmount || 0);
                    const base = withGst !== '' ? String(netLift + discount) : '';
                    const totalVal = calcTotalAmount(withGst, formData.shaftNonCashAmount, formData.shaftModel);
                    let advAmt = formData.advanceAmount;
                    if (formData.advancePercentage !== '' && totalVal > 0) {
                      advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                    }
                    setFormData((prev) => ({
                      ...prev,
                      liftNonCashAmount: withGst,
                      liftBaseAmount: base,
                      advanceAmount: advAmt,
                    }));
                  }}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold bg-white"
                />
              </div>
            </div>

            {/* Shaft Model & Pricing */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 pt-2">
              <div>
                <label className="block text-[10px] font-bold text-slate-700 mb-1">
                  Shaft Model: *
                </label>
                <select
                  required
                  value={formData.shaftModel === 'No Shaft' ? 'Civil Shaft' : formData.shaftModel}
                  onChange={(e) => {
                    const model = e.target.value;
                    const totalVal = calcTotalAmount(formData.liftNonCashAmount, formData.shaftNonCashAmount, model);
                    let advAmt = formData.advanceAmount;
                    if (formData.advancePercentage !== '' && totalVal > 0) {
                      advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                    }
                    setFormData((prev) => ({
                      ...prev,
                      shaftModel: model,
                      advanceAmount: advAmt,
                    }));
                  }}
                  className="w-full p-2 text-xs border border-slate-300 rounded-lg bg-white font-semibold text-slate-800"
                >
                  <option value="">-- Select Shaft Model --</option>
                  <option value="Customer Scope">Customer Scope</option>
                  <option value="Aluminium Shaft">Aluminium Shaft</option>
                  <option value="Glass Shaft">Glass Shaft</option>
                  <option value="ACP Shaft">ACP Shaft</option>
                  <option value="Civil Shaft">Civil Shaft</option>
                </select>
              </div>

              {formData.shaftModel !== 'Customer Scope' && (
                <>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 mb-1">
                      Shaft Price (Non GST) (₹):
                    </label>
                    <input
                      type="number"
                      placeholder="e.g. 400000"
                      value={formData.shaftBaseAmount || ''}
                      onChange={(e) => {
                        const base = e.target.value;
                        const shaftPrice = Number(base || 0);
                        const discount = Number(formData.shaftDiscountAmount || 0);
                        const netShaft = Math.max(0, shaftPrice - discount);
                        const withGst = base !== '' ? String(Math.round(netShaft * 1.18)) : '';
                        const totalVal = calcTotalAmount(formData.liftNonCashAmount, withGst, formData.shaftModel);
                        let advAmt = formData.advanceAmount;
                        if (formData.advancePercentage !== '' && totalVal > 0) {
                          advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                        }
                        setFormData((prev) => ({
                          ...prev,
                          shaftBaseAmount: base,
                          shaftNonCashAmount: withGst,
                          advanceAmount: advAmt,
                        }));
                      }}
                      className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold bg-white"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 mb-1 flex items-center justify-between gap-1">
                      <span>Discount Shaft Price (₹):</span>
                      {formData.shaftDiscountAmount && Number(formData.shaftDiscountAmount) > 0 && (
                        <span className="text-[9px] font-bold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded">
                          -₹{Number(formData.shaftDiscountAmount).toLocaleString('en-IN')}
                        </span>
                      )}
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="0"
                      value={formData.shaftDiscountAmount || ''}
                      onChange={(e) => {
                        const disc = e.target.value;
                        const shaftPrice = Number(formData.shaftBaseAmount || 0);
                        const discount = Math.max(0, Number(disc || 0));
                        const netShaft = Math.max(0, shaftPrice - discount);
                        const withGst = formData.shaftBaseAmount !== '' ? String(Math.round(netShaft * 1.18)) : formData.shaftNonCashAmount;
                        const totalVal = calcTotalAmount(formData.liftNonCashAmount, withGst, formData.shaftModel);
                        let advAmt = formData.advanceAmount;
                        if (formData.advancePercentage !== '' && totalVal > 0) {
                          advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                        }
                        setFormData((prev) => ({
                          ...prev,
                          shaftDiscountAmount: disc,
                          shaftNonCashAmount: withGst,
                          advanceAmount: advAmt,
                        }));
                      }}
                      className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold text-slate-900 bg-white focus:ring-2 focus:ring-sky-500 focus:outline-none"
                    />
                    <span className="text-[10px] text-slate-500 mt-0.5 block">
                      {formData.shaftDiscountAmount && Number(formData.shaftDiscountAmount) > 0 && formData.shaftBaseAmount
                        ? `Net: ₹${Math.max(0, Number(formData.shaftBaseAmount) - Number(formData.shaftDiscountAmount)).toLocaleString('en-IN')} • Total + 18% GST: ₹${formData.shaftNonCashAmount ? Number(formData.shaftNonCashAmount).toLocaleString('en-IN') : 0}`
                        : 'Enter discount amount to deduct before GST.'}
                    </span>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-700 mb-1">
                      Shaft Total (+18% GST) (₹):
                    </label>
                    <input
                      type="number"
                      value={formData.shaftNonCashAmount || ''}
                      onChange={(e) => {
                        const withGst = e.target.value;
                        const netShaft = withGst !== '' ? Math.round(Number(withGst) / 1.18) : 0;
                        const discount = Number(formData.shaftDiscountAmount || 0);
                        const base = withGst !== '' ? String(netShaft + discount) : '';
                        const totalVal = calcTotalAmount(formData.liftNonCashAmount, withGst, formData.shaftModel);
                        let advAmt = formData.advanceAmount;
                        if (formData.advancePercentage !== '' && totalVal > 0) {
                          advAmt = String(Math.round((totalVal * Number(formData.advancePercentage)) / 100));
                        }
                        setFormData((prev) => ({
                          ...prev,
                          shaftNonCashAmount: withGst,
                          shaftBaseAmount: base,
                          advanceAmount: advAmt,
                        }));
                      }}
                      className="w-full p-2 text-xs border border-slate-300 rounded-lg font-bold bg-white"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Total Value Banner */}
            <div className="p-3 bg-white rounded-xl border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-700">Total Project Value (Inc. GST):</span>
                <strong className="text-sm font-extrabold text-sky-700">
                  ₹{totalCalculated.toLocaleString('en-IN')}
                </strong>
              </div>
              <ProjectPricingBreakdown
                project={{
                  liftBaseAmount: Number(formData.liftBaseAmount || 0),
                  liftDiscountAmount: Number(formData.liftDiscountAmount || 0),
                  shaftBaseAmount: formData.shaftModel === 'Customer Scope' ? 0 : Number(formData.shaftBaseAmount || 0),
                  shaftDiscountAmount: formData.shaftModel === 'Customer Scope' ? 0 : Number(formData.shaftDiscountAmount || 0),
                  gstRate: Number(project?.gstRate ?? 18),
                }}
                variant="card"
              />
            </div>
          </div>

          {/* Current Stage & Tracking Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Current Pipeline Stage:
              </label>
              <select
                value={formData.projectStatus}
                onChange={(e) => updateField('projectStatus', e.target.value)}
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 bg-white font-semibold text-slate-800"
              >
                {STAGES_ORDER.map((stage) => (
                  <option key={stage.key} value={stage.key}>
                    {stage.label}
                  </option>
                ))}
                <option value="ON_HOLD">On Hold</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Project Executive:
              </label>
              <input
                type="text"
                value={formData.projectExecutive}
                onChange={(e) => updateField('projectExecutive', e.target.value)}
                placeholder="e.g. Executive Name"
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-medium"
              />
            </div>

            <div className="sm:col-span-2 bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                  <Truck className="w-3.5 h-3.5 text-sky-600" />
                  <span>Transport Mode:</span>
                </label>
                <div className="inline-flex bg-white p-0.5 rounded-lg border border-slate-200 gap-1">
                  <button
                    type="button"
                    onClick={() => updateField('transportMode', 'VRL')}
                    className={`px-2.5 py-1 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                      formData.transportMode === 'VRL'
                        ? 'bg-amber-500 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    VRL
                  </button>
                  <button
                    type="button"
                    onClick={() => updateField('transportMode', 'INDIVIDUAL_VEHICLE')}
                    className={`px-2.5 py-1 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                      formData.transportMode === 'INDIVIDUAL_VEHICLE'
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Individual Vehicle
                  </button>
                </div>
              </div>

              {formData.transportMode === 'VRL' ? (
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    VRL LR / Tracking No:
                  </label>
                  <input
                    type="text"
                    value={formData.vrlLrNumber}
                    onChange={(e) => updateField('vrlLrNumber', e.target.value)}
                    placeholder="e.g. VRL-9823412"
                    className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Vehicle Number:
                    </label>
                    <input
                      type="text"
                      value={formData.vehicleNumber}
                      onChange={(e) => updateField('vehicleNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. TN 01 AB 1234"
                      className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Transporter Name:
                    </label>
                    <input
                      type="text"
                      value={formData.transporterName}
                      onChange={(e) => updateField('transporterName', e.target.value)}
                      placeholder="e.g. Sri Murugan Transports"
                      className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-medium"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      GST Number <span className="text-[10px] font-normal text-slate-400">(If available)</span>:
                    </label>
                    <input
                      type="text"
                      value={formData.transporterGstNumber}
                      onChange={(e) => updateField('transporterGstNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. 33AABCU9603R1ZM"
                      maxLength={15}
                      className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      PAN Number <span className="text-[10px] font-normal text-slate-400">(If available)</span>:
                    </label>
                    <input
                      type="text"
                      value={formData.transporterPanNumber}
                      onChange={(e) => updateField('transporterPanNumber', e.target.value.toUpperCase())}
                      placeholder="e.g. AABCU9603R"
                      maxLength={10}
                      className="w-full p-2 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono uppercase"
                    />
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1 flex items-center gap-1">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                <span>WhatsApp Group ID:</span>
              </label>
              <input
                type="text"
                value={formData.whatsappGroupId}
                onChange={(e) => updateField('whatsappGroupId', e.target.value)}
                placeholder="e.g. https://chat.whatsapp.com/... or Group ID"
                className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500 font-mono"
              />
              <div className="mt-1.5 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50">
                <span className="text-[10px] font-bold text-slate-700">
                  Auto Welcome: <strong className={formData.sendWelcomeMessage ? 'text-emerald-700' : 'text-slate-500'}>{formData.sendWelcomeMessage ? 'ON' : 'OFF'}</strong>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={formData.sendWelcomeMessage}
                  onClick={() => updateField('sendWelcomeMessage', !formData.sendWelcomeMessage)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    formData.sendWelcomeMessage ? 'bg-emerald-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      formData.sendWelcomeMessage ? 'translate-x-[18px]' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              Project Notes & Instructions:
            </label>
            <textarea
              rows={2}
              value={formData.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder="e.g. Pit depth 1200mm, machine room at top..."
              className="w-full p-2.5 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-sky-500"
            />
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2.5 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition-all shadow-md shadow-sky-950/20 active:scale-95 flex items-center gap-2 disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>Save Project Changes</span>
                </>
              )}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
