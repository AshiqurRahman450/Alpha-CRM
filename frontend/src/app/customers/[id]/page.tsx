'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Users,
  Building2,
  Phone,
  Mail,
  MapPin,
  MessageSquare,
  IndianRupee,
  Calendar,
  CheckCircle2,
  XCircle,
  ChevronLeft,
  ArrowRight,
  FileText,
  Upload,
  Trash2,
  ExternalLink,
  Bell,
  Edit2,
  UserCheck,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { api, getApiBaseUrl } from '../../../lib/api';
import { ProjectPricingBreakdown } from '../../../components/ProjectPricingBreakdown';

const resolveUploadUrl = (url?: string) => {
  if (!url) return '#';
  if (url.startsWith('data:') || url.startsWith('http://') || url.startsWith('https://')) {
    return url;
  }
  const base = getApiBaseUrl().replace(/\/+$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
};
import { formatProjectStatus } from '../../../components/Timeline';
import InstallationProgrammeTable from '../../../components/InstallationProgrammeTable';
import { DEFAULT_BDMS, normalizeTlValue, getTlNameForUser, isCustomerAssignedToTlUser } from '../../../lib/constants';
import EditCustomerModal from '../../../components/EditCustomerModal';

const PROJECT_STAGE_NEXT_WORK: Record<
  string,
  { currentLabel: string; nextWork: string; description: string }
> = {
  PAYMENT_RECEIVED: {
    currentLabel: 'Advance Payment Received',
    nextWork: 'Schedule Site Visit (PM)',
    description: 'Coordinate with customer to schedule site visit for shaft measurements.',
  },
  SITE_MEASUREMENT: {
    currentLabel: 'Site Visit',
    nextWork: 'Prepare Drawing & Cabin Design',
    description: 'Draft civil shaft layout and cabin design options for client review.',
  },
  DESIGN: {
    currentLabel: 'Drawing and Cabin',
    nextWork: 'Obtain Client Design Approval',
    description: 'Share elevator drawings & cabin finish options with customer for approval.',
  },
  CUSTOMER_APPROVAL: {
    currentLabel: 'Drawing and Cabin Design Approval',
    nextWork: 'Collect Production Payment',
    description: 'Request production payment milestone from customer before manufacturing.',
  },
  ENGINEERING: {
    currentLabel: 'Production Payment',
    nextWork: 'Initiate Production in Progress',
    description: 'Release approved engineering drawings to factory for fabrication and parts manufacturing.',
  },
  MANUFACTURING: {
    currentLabel: 'Production in progress',
    nextWork: 'Collect Readiness Payment',
    description: 'Factory manufacturing underway. Collect readiness payment before dispatch.',
  },
  PRODUCTION_IN_PROGRESS: {
    currentLabel: 'Production in progress',
    nextWork: 'Collect Readiness Payment',
    description: 'Factory manufacturing underway. Collect readiness payment before dispatch.',
  },
  QUALITY_CHECK: {
    currentLabel: 'Readiness Payment',
    nextWork: 'Dispatch Elevator Materials',
    description: 'Quality check completed and readiness payment cleared. Prepare materials for dispatch.',
  },
  DISPATCH: {
    currentLabel: 'Material ready to Dispatch',
    nextWork: 'Track Material in Transit',
    description: 'Materials dispatched via logistics. Track consignment in transit to destination.',
  },
  MATERIAL_DISPATCHED: {
    currentLabel: 'Material ready to Dispatch',
    nextWork: 'Track Material in Transit',
    description: 'Materials dispatched via logistics. Track consignment in transit to destination.',
  },
  MATERIAL_IN_TRANSIT: {
    currentLabel: 'Material in transit',
    nextWork: 'Conduct Pre Site Visit',
    description: 'Consignment in transit. Conduct pre site visit to verify hoistway readiness before material arrival.',
  },
  DELIVERY: {
    currentLabel: 'Pre Site Visit',
    nextWork: 'Confirm Material Delivery at Site',
    description: 'Pre site visit conducted. Unload and inspect elevator components delivered on site.',
  },
  MATERIAL_DELIVERY: {
    currentLabel: 'Material Delivered',
    nextWork: 'Commence Elevator Installation',
    description: 'Elevator components delivered at site. Deploy engineering crew for installation programme.',
  },
  INSTALLATION: {
    currentLabel: 'Installation in Progress',
    nextWork: 'Mark Installation Done & Collect Pending Payment',
    description: 'On-site erection underway. Complete installation work and move to pending payment collection.',
  },
  INSTALLATION_DONE_PAYMENT_PENDING: {
    currentLabel: 'Installation Done Payment Pending',
    nextWork: 'Collect Pending Payment & Proceed to Handover',
    description: 'Installation completed. Collect remaining balance payment to proceed with elevator handover.',
  },
  TESTING: {
    currentLabel: 'Handover',
    nextWork: 'Complete Final Handover & Sign-off',
    description: 'Elevator ready for handover. Complete final handover formalities and issue warranty certificate.',
  },
  COMPLETED: {
    currentLabel: 'Project Completed',
    nextWork: 'Project Completed (AMC Active)',
    description: 'Project fully commissioned and operational.',
  },
};

export default function CustomerDetailPage() {
  const params = useParams();
  const router = useRouter();
  const customerId = params.id as string;

  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);

  const [bdms, setBdms] = useState<any[]>(DEFAULT_BDMS);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);

  const fetchCustomer = async (showSpinner = false) => {
    try {
      if (showSpinner || !data) setLoading(true);
      setError(null);
      const res = await api.getCustomerById(customerId);
      setData(res.data);
      if (res.data?.projects?.length > 0 && !expandedProjectId) {
        setExpandedProjectId(res.data.projects[0]._id);
      }
      
      try {
        const userRes = await api.getCurrentUser();
        setCurrentUser(userRes?.user);
      } catch (err) {
        console.warn('Notice loading current user profile:', err);
      }

      try {
        const bdmRes = await api.getBDMs();
        if (bdmRes?.data && bdmRes.data.length > 0) {
          setBdms(bdmRes.data);
        }
      } catch (err) {
        console.warn('Notice loading BDMs list:', err);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load customer');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (customerId) fetchCustomer(true);
  }, [customerId]);

  const [assigningTl, setAssigningTl] = useState(false);

  const handleAssignTl = async (rawTlName: string) => {
    if (!data?.customer) return;
    const tlName = normalizeTlValue(rawTlName);
    try {
      setAssigningTl(true);
      setData((prev: any) =>
        prev
          ? {
              ...prev,
              customer: { ...prev.customer, assignedTl: tlName || null },
              projects: (prev.projects || []).map((p: any) => ({
                ...p,
                assignedTl: tlName || null,
              })),
            }
          : prev
      );
      const res = await api.assignCustomerTL(data.customer._id, tlName || null);
      if (res?.success) {
        toast.success(tlName ? `Customer assigned to TL ${tlName}` : 'Customer unassigned from TL');
      }
      if (
        getTlNameForUser(currentUser) &&
        !isCustomerAssignedToTlUser({ ...data.customer, assignedTl: tlName || null }, currentUser)
      ) {
        router.push(data.customer.isOldCustomer ? '/old-customers' : '/customers');
        return;
      }
      await fetchCustomer(false);
    } catch (err: any) {
      toast.error(`Error assigning TL: ${err.message}`);
      await fetchCustomer(false);
    } finally {
      setAssigningTl(false);
    }
  };

  const handleToggleOptIn = async () => {
    if (!data?.customer) return;
    try {
      const nextOptIn = !data.customer.whatsappOptIn;
      await api.toggleCustomerOptIn(data.customer._id, nextOptIn);
      fetchCustomer();
    } catch (err: any) {
      alert(`Error toggling opt-in: ${err.message}`);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !data?.customer) return;

    try {
      setUploadingDoc(true);
      await api.uploadCustomerDocument(data.customer._id, file);
      fetchCustomer();
    } catch (err: any) {
      alert(`Error uploading document: ${err.message}`);
    } finally {
      setUploadingDoc(false);
      // Reset input
      e.target.value = '';
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    if (!data?.customer) return;
    if (!confirm('Are you sure you want to remove this document?')) return;
    try {
      await api.deleteCustomerDocument(data.customer._id, docId);
      fetchCustomer();
    } catch (err: any) {
      alert(`Error deleting document: ${err.message}`);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!data?.customer) return;
    const code = data.customer.customerId || 'this customer';
    const name = data.customer.fullName || '';
    if (
      !confirm(
        `Are you sure you want to delete customer [${code}] ${name}?\n\nAll subsequent customer IDs will automatically shift down (e.g. CUST-003 becomes CUST-002) to maintain continuous numbering without gaps.`
      )
    ) {
      return;
    }
    try {
      setLoading(true);
      const res = await api.deleteCustomer(data.customer._id);
      if (res?.success) {
        alert(res.message || `Customer ${code} deleted and remaining IDs resequenced!`);
        router.push(data.customer.isOldCustomer ? '/old-customers' : '/customers');
      } else {
        alert(res?.message || 'Failed to delete customer');
      }
    } catch (err: any) {
      alert(`Error deleting customer: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="w-8 h-8 border-4 border-sky-600 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (error || !data?.customer) {
    return (
      <div className="p-6 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-sm">
        <p>{error || 'Customer not found'}</p>
        <Link href="/customers" className="text-xs text-sky-600 font-bold underline mt-2 block">
          &larr; Back to Customers
        </Link>
      </div>
    );
  }

  const { customer, projects = [], payments = [], messages = [] } = data;
  const isLogisticsRole = currentUser?.role === 'LOGISTICS' || currentUser?.role === 'LOGISTICS_TL';

  return (
    <div className="space-y-6 animate-fade-in pb-12">
      <Link
        href={customer.isOldCustomer || customer.customerId?.startsWith('OLD-CUST-') ? '/old-customers' : '/customers'}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800 transition-colors"
      >
        <ChevronLeft className="w-4 h-4" />
        <span>Back to {customer.isOldCustomer || customer.customerId?.startsWith('OLD-CUST-') ? 'Old Customers' : 'Customers'} Directory</span>
      </Link>

      {/* Customer Profile Header */}
      <div className="bg-white rounded-3xl p-6 md:p-8 border border-slate-200 shadow-sm space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="flex items-center space-x-3">
            <div className={`w-12 h-12 rounded-2xl ${customer.isOldCustomer || customer.customerId?.startsWith('OLD-CUST-') ? 'bg-gradient-to-tr from-indigo-600 to-purple-800' : 'bg-gradient-to-tr from-sky-600 to-blue-800'} text-white flex items-center justify-center font-bold text-lg shadow-md`}>
              {customer.fullName.charAt(0)}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className={`text-xs font-mono font-bold px-2 py-0.5 rounded border ${customer.isOldCustomer || customer.customerId?.startsWith('OLD-CUST-') ? 'text-indigo-700 bg-indigo-50 border-indigo-200' : 'text-sky-600 bg-sky-50 border-sky-200'}`}>
                  {customer.customerId}
                </span>
                <h2 className="text-xl font-black text-slate-900 tracking-tight">{customer.fullName}</h2>
                {customer.isOldCustomer || customer.customerId?.startsWith('OLD-CUST-') ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 bg-indigo-100 text-indigo-800 rounded-full border border-indigo-200">
                    Old Customer
                  </span>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 bg-sky-100 text-sky-800 rounded-full border border-sky-200">
                    Quotation Customer
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">{customer.customerType} • Lead: {customer.leadSource}</p>
            </div>
          </div>

          {/* Opt-In Badge & Switch */}
          <div className="flex items-center gap-3">
            <div className="text-right">
              <span className="text-[11px] text-slate-400 block font-medium">WhatsApp Updates</span>
              <strong className={customer.whatsappOptIn ? 'text-emerald-700 text-xs' : 'text-rose-700 text-xs'}>
                {customer.whatsappOptIn ? 'Opt-In Active' : 'Opt-In Disabled'}
              </strong>
            </div>
            <button
              onClick={handleToggleOptIn}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                customer.whatsappOptIn
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
              }`}
            >
              {customer.whatsappOptIn ? 'Disable' : 'Enable Opt-In'}
            </button>
            {!isLogisticsRole && (
              <>
                <button
                  type="button"
                  onClick={() => setIsEditOpen(true)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                  title="Edit customer information"
                >
                  <Edit2 className="w-3.5 h-3.5 text-amber-700" />
                  <span>Edit Customer</span>
                </button>
                <button
                  onClick={handleDeleteCustomer}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 flex items-center gap-1 transition-colors cursor-pointer"
                  title={`Delete customer ${customer.customerId} and automatically adjust sequence (e.g. CUST-003 becomes CUST-002)`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Customer</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Contact Info Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
            <span className="text-slate-400 block text-[11px] flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-slate-400" /> Phone Numbers
            </span>
            <div className="font-bold text-slate-800">{customer.phoneNumber}</div>
            <div className="text-[11px] text-slate-500">WhatsApp: {customer.whatsappNumber}</div>
          </div>

          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
            <span className="text-slate-400 block text-[11px] flex items-center gap-1">
              <Mail className="w-3.5 h-3.5 text-slate-400" /> Email & Representative
            </span>
            <div className="font-bold text-slate-800 truncate">{customer.email || 'None registered'}</div>
            <div className="text-[11px] text-slate-500">
              Assigned BDM: <span className="font-semibold text-slate-800">{customer.bdmId?.name || (typeof customer.bdmId === 'string' && bdms.find(b => b._id === customer.bdmId)?.name) || customer.assignedEmployee || 'Unassigned'}</span>
              {(customer.bdmPhone || customer.bdmId?.phone) && (
                <span className="block text-[10px] text-emerald-700 font-mono font-bold mt-0.5">
                  WA: +{String(customer.bdmPhone || customer.bdmId?.phone).replace(/\D/g, '')}
                </span>
              )}
            </div>
          </div>

          {/* Assigned TL (Team Lead) */}
          <div className="p-3.5 bg-gradient-to-br from-cyan-50/70 to-slate-50 rounded-2xl border border-cyan-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-cyan-900 block text-[11px] font-bold flex items-center gap-1">
                <Users className="w-3.5 h-3.5 text-cyan-600" /> Assigned TL
              </span>
              {normalizeTlValue(customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl) ? (
                <span className="px-2 py-0.5 bg-cyan-600 text-white text-[10px] font-bold rounded-full shadow-2xs">
                  Assigned
                </span>
              ) : (
                <span className="px-2 py-0.5 bg-slate-200 text-slate-600 text-[10px] font-medium rounded-full">
                  Unassigned
                </span>
              )}
            </div>

            <div className="text-xs">
              <div className="font-black text-slate-900 flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-cyan-600 shrink-0" />
                <span className="text-sm text-cyan-950 font-black">
                  {normalizeTlValue(customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl) || 'Not Assigned'}
                </span>
              </div>
              <p className="text-[10px] text-slate-500 mt-0.5">
                {normalizeTlValue(customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl)
                  ? `Only visible to ${normalizeTlValue(customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl)}`
                  : 'Customer visible to all team members'}
              </p>
            </div>

            <div className="pt-1 border-t border-cyan-100">
              <label className="text-[10px] text-slate-500 font-semibold block mb-1">
                Assign Customer to TL:
              </label>
              <select
                value={normalizeTlValue(customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl)}
                onChange={(e) => handleAssignTl(e.target.value)}
                disabled={assigningTl}
                className="w-full py-1.5 px-2 bg-white border border-cyan-300 rounded-xl text-xs font-bold text-cyan-950 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer shadow-2xs disabled:opacity-50"
              >
                <option value="">-- Unassigned (None) --</option>
                <option value="Srinivasan (TL)">Srinivasan (TL)</option>
                <option value="Sundaram">Sundaram</option>
                <option value="Bala">Bala</option>
              </select>
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
            <span className="text-slate-400 block text-[11px] flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-slate-400" /> Address & Location
            </span>
            {customer.googleMapsLink || customer.address?.startsWith('http') || customer.address?.includes('maps') ? (
              <div className="pt-0.5">
                <a
                  href={customer.googleMapsLink || customer.address}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-bold text-sky-600 hover:text-sky-800 hover:underline text-xs"
                >
                  <MapPin className="w-4 h-4 text-rose-500 shrink-0" />
                  <span>Open in Google Maps</span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                </a>
                <div className="text-[10px] text-slate-400 truncate max-w-full font-mono mt-0.5">
                  {customer.googleMapsLink || customer.address}
                </div>
              </div>
            ) : (
              <>
                <div className="font-bold text-slate-800">{customer.address}</div>
                <div className="text-[11px] text-slate-500">{customer.city}, {customer.state} {customer.pincode}</div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Documents Section */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <FileText className="w-4 h-4 text-sky-600" />
            <span>Customer Documents ({customer.documents?.length || 0})</span>
          </h3>
          
          <div className="relative">
            <input
              type="file"
              id="doc-upload"
              className="hidden"
              onChange={handleFileUpload}
              disabled={uploadingDoc}
            />
            <label
              htmlFor="doc-upload"
              className={`cursor-pointer px-3.5 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-700 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors border border-sky-200 ${uploadingDoc ? 'opacity-50 pointer-events-none' : ''}`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploadingDoc ? 'Uploading...' : 'Upload Doc'}</span>
            </label>
          </div>
        </div>

        {!customer.documents || customer.documents.length === 0 ? (
          <p className="text-xs text-slate-400">No documents uploaded.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {customer.documents.map((doc: any, idx: number) => (
              <div
                key={idx}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white hover:border-sky-300 hover:shadow-sm transition-all group"
              >
                <a
                  href={resolveUploadUrl(doc.url)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-3 overflow-hidden flex-1"
                >
                  <div className="w-10 h-10 rounded-lg bg-sky-100 text-sky-600 flex items-center justify-center shrink-0 group-hover:bg-sky-600 group-hover:text-white transition-colors">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div className="overflow-hidden">
                    <p className="text-xs font-bold text-slate-800 truncate group-hover:text-sky-700 transition-colors">{doc.name}</p>
                    <p className="text-[10px] text-slate-400">{new Date(doc.uploadedAt).toLocaleDateString()}</p>
                  </div>
                </a>
                <button
                  onClick={() => handleDeleteDocument(doc._id)}
                  className="ml-2 p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0"
                  title="Remove Document"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Next Work & Project Move Reminders for CRM */}
      {projects.filter((p: any) => p.projectStatus !== 'COMPLETED' && p.projectStatus !== 'CANCELLED').length > 0 && (
        <div className="bg-gradient-to-br from-amber-50/70 via-white to-orange-50/40 rounded-3xl p-6 border border-amber-200/80 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-amber-900 tracking-tight flex items-center gap-2">
              <Bell className="w-4 h-4 text-amber-600" />
              <span>Next Work & Project Move Reminders for CRM</span>
            </h3>
            <span className="text-[11px] font-bold text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-full border border-amber-200">
              {projects.filter((p: any) => p.projectStatus !== 'COMPLETED' && p.projectStatus !== 'CANCELLED').length} Active Next Moves
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {projects
              .filter((p: any) => p.projectStatus !== 'COMPLETED' && p.projectStatus !== 'CANCELLED')
              .map((p: any) => {
                const info = PROJECT_STAGE_NEXT_WORK[p.projectStatus] || {
                  currentLabel: formatProjectStatus(p.projectStatus),
                  nextWork: 'Advance Stage',
                  description: 'Progress to next milestone in project timeline.',
                };

                return (
                  <div key={p._id} className="bg-white p-4 rounded-2xl border border-amber-200 shadow-sm space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-[10px] font-mono font-bold text-sky-600 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">
                          {p.projectId}
                        </span>
                        <h4 className="text-xs font-black text-slate-900 mt-1">{p.projectName}</h4>
                      </div>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700">
                        Current: {info.currentLabel}
                      </span>
                    </div>

                    <div className="bg-amber-50/60 p-3 rounded-xl border border-amber-200/70 space-y-1">
                      <div className="text-xs font-black text-amber-900 flex items-center gap-1.5">
                        <ArrowRight className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>Next Work: {info.nextWork}</span>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        {info.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] text-slate-400">
                        {p.nextUpdateAt ? `Next Update: ${new Date(p.nextUpdateAt).toLocaleDateString('en-GB')}` : 'Action Due'}
                      </span>
                      <Link
                        href={`/projects/${p._id}`}
                        className="px-3 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-xs transition-all"
                      >
                        <span>Move Timeline</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Projects List */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
        <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <Building2 className="w-4 h-4 text-sky-600" />
          <span>Elevator Projects ({projects.length})</span>
        </h3>

        {projects.length === 0 ? (
          <p className="text-xs text-slate-400">No projects associated with this customer.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {projects.map((p: any) => {
              const isExpanded = expandedProjectId === p._id;

              return (
                <div
                  key={p._id}
                  className={`p-4 rounded-2xl border border-slate-200 bg-slate-50/70 hover:bg-white hover:border-sky-300 transition-all shadow-sm space-y-3 ${
                    isExpanded ? 'col-span-full ring-2 ring-amber-400 bg-white' : ''
                  }`}
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[11px] font-mono font-bold text-slate-400">{p.projectId}</span>
                      <h4 className="text-sm font-extrabold text-slate-900">{p.projectName}</h4>
                      <span className="text-xs text-slate-500">{p.liftModel} ({p.liftType})</span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                      {formatProjectStatus(p.projectStatus)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs bg-white p-2.5 rounded-xl border border-slate-200/80">
                    <span>Order: <strong>₹{p.orderValue?.toLocaleString('en-IN')}</strong></span>
                    <span className="text-emerald-700 font-semibold">
                      Paid: ₹{p.totalPaid?.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <ProjectPricingBreakdown project={p} variant="compact" />

                  <div className="flex items-center justify-between pt-1">
                    {currentUser?.role !== 'LOGISTICS' ? (
                      <button
                        type="button"
                        onClick={() => setExpandedProjectId(isExpanded ? null : p._id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all border ${
                          isExpanded
                            ? 'bg-amber-500 text-white border-amber-600 shadow-sm'
                            : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                        }`}
                      >
                        <span>⚡ 11-Stage Programme</span>
                        <span>{isExpanded ? '▲ Hide' : '▼ View Table'}</span>
                      </button>
                    ) : (
                      <div />
                    )}

                    <Link
                      href={`/projects/${p._id}`}
                      className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                    >
                      <span>View Project</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>

                  {currentUser?.role !== 'LOGISTICS' && isExpanded && (
                    <div className="pt-3 border-t border-slate-200">
                      <InstallationProgrammeTable
                        projectId={p._id}
                        projectName={p.projectName}
                        projectCode={p.projectId}
                        customerName={customer.fullName}
                        customerCity={customer.city}
                        currentUserRole={currentUser?.role}
                        onHandoverDateChanged={() => fetchCustomer(false)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* WhatsApp Messages for this customer (Hidden for Logistics) */}
      {!isLogisticsRole && (
        <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-4">
          <h3 className="text-sm font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-emerald-600" />
            <span>Customer WhatsApp History ({messages.length})</span>
          </h3>

          {messages.length === 0 ? (
            <p className="text-xs text-slate-400">No WhatsApp messages recorded.</p>
          ) : (
            <div className="space-y-2.5 max-h-[320px] overflow-y-auto">
              {messages.map((m: any) => (
                <div
                  key={m._id}
                  className={`p-3 rounded-xl text-xs space-y-1 border ${
                    m.direction === 'INCOMING' ? 'bg-sky-50/60 border-sky-200' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-slate-800">
                      {m.direction === 'INCOMING' ? `Customer: ${m.senderName}` : 'Alpha Elevators Update'}
                    </span>
                    <span className="text-[10px] text-slate-400">{new Date(m.createdAt).toLocaleString('en-GB')}</span>
                  </div>
                  <p className="whitespace-pre-line text-slate-700 text-[11px]">{m.messageContent}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {/* Edit Customer Modal */}
      {data?.customer && (
        <EditCustomerModal
          isOpen={isEditOpen}
          onClose={() => setIsEditOpen(false)}
          customer={{
            ...data.customer,
            assignedTl: normalizeTlValue(data.customer.assignedTl || projects?.find((p: any) => p.assignedTl)?.assignedTl),
          }}
          onCustomerUpdated={(updatedCust) => {
            if (updatedCust) {
              const nextTl = normalizeTlValue(updatedCust.assignedTl);
              setData((prev: any) =>
                prev
                  ? {
                      ...prev,
                      customer: {
                        ...prev.customer,
                        ...updatedCust,
                        assignedTl: nextTl || null,
                      },
                      projects: (prev.projects || []).map((p: any) => ({
                        ...p,
                        assignedTl: nextTl || null,
                      })),
                    }
                  : prev
              );
              if (
                getTlNameForUser(currentUser) &&
                !isCustomerAssignedToTlUser({ ...updatedCust, assignedTl: nextTl || null }, currentUser)
              ) {
                router.push(data.customer.isOldCustomer ? '/old-customers' : '/customers');
                return;
              }
            }
            fetchCustomer(false);
          }}
          bdms={bdms}
          currentUser={currentUser}
        />
      )}
    </div>
  );
}
